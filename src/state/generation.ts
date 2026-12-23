// Sending, generating / regenerating / editing / stopping answers, tool approval, compaction, balance monitoring.
// Feature-specific behavior (tools, system prompt notes, built-in search, image requests) comes from tool-registry.ts.

import { isRecord, messageOf } from '../lib/parse';
import { effect } from '@preact/signals';
import type { Attachment, Conversation, MessageRecord } from '../lib/db/schema';
import * as repo from '../lib/db/repo';
import { continuable, runAssistant } from '../lib/chat/runner';
import { hiddenSince } from '../lib/hidden';
import { childrenOf, deepestLatestLeaf } from '../lib/chat/tree';
import { vaultTransport as transport } from '../lib/vault/client';
import { settings, saveSettings } from './settings';
import { authFor } from './keys';
import { setChatOptions } from './chat-options';
import { accountInUse, modelOf, noteToolsRefused, providerById, rereadLocal } from './models';
import { conversations, currentConv, currentId, endWriting, messages, pathTo, persistDraft, saveMessage, showMessage, shownPath, touchConversation, updateConversation, whenMessagesLoaded } from './conversations';
import { heldEdit, messageToSee, openSettings, showToast } from './ui';
import type { ProviderConfig, Usage } from '../lib/providers/types';
import { permissionOf, requestHandlerFor, withNotes } from './tool-registry';
import { replyRequest } from './reply-request';
import { beginRun, endRun } from './runs';
import { observeProviderBalance } from './balance';
import { recordingTransport } from './sent-requests';
import { recordUsage } from './request-helpers';
import { waitForApproval } from './approvals';
import { attend } from './attention';
import { cancelSuggestions, suggestReplies } from './suggestions';
import { needsSetup } from './setup';
import { compactIfDue } from './compaction';
import { dueNotices, withNotices } from './notices';
import { t } from './messages';
import { saveReplyImage } from './media';
import { laterDataLoaded } from './lifecycle';

// ---- Sending and generation ----
/** If the connection cannot be used now (removed, turned off, or locked), open settings and return false */
export function ensureKey(providerId: string): boolean {
  if (accountInUse(providerId)) return true;
  openSettings('connections');
  showToast(t('gen.notInUse', { name: providerById(providerId)?.name ?? providerId }), 'error');
  return false;
}

/** Extra content features add to the user message (attached files, picked skills, ...) */
export type SendExtras = Partial<Pick<MessageRecord, 'attachments' | 'skills' | 'pointed'>>;

/** Send a message in a conversation, open or not, or in a new chat, and start the reply. false: it was not sent (nothing to send, no key or model, or it could not be saved) */
export async function sendMessage(chat: Conversation, text: string, extras: SendExtras = {}): Promise<boolean> {
  cancelSuggestions(chat.id);
  const skills = extras.skills ?? [];
  const files: Attachment[] = extras.attachments ?? [];
  if (!text.trim() && !skills.length && !files.length) return false;
  const saved = conversations.peek().find((c) => c.id === chat.id);
  const cur = saved ?? chat;
  if (!ensureKey(cur.providerId)) return false;
  if (!cur.modelId) {
    showToast(t('gen.chooseModel'), 'error');
    return false;
  }
  // Auto-compaction: the older part is summarized first when the input about to be sent is due for it
  if (saved) {
    // Due by the context length the model is loaded with now
    await rereadLocal(saved.providerId);
    await compactIfDue(saved, text);
    // Deleted meanwhile
    if (!conversations.value.some((c) => c.id === cur.id)) return false;
  }
  // Claimed before anything is saved: another send of this chat started meanwhile gives this one back
  const run = beginRun(cur.id);
  if (!run) return false;
  let conv: Conversation;
  let user: MessageRecord;
  try {
    conv = await persistDraft(text.trim() ? text : [...skills.map((s) => s.name), ...files.map((f) => f.name)].join(', '), cur);
    user = {
      id: repo.newId(),
      conversationId: conv.id,
      parentId: conv.currentLeafId,
      role: 'user',
      parts: [{ type: 'text', text }],
      createdAt: Date.now(),
      status: 'done',
      ...(skills.length ? { skills } : {}),
      ...(files.length ? { attachments: files } : {}),
      ...(extras.pointed ? { pointed: extras.pointed } : {})
    };
    await saveMessage(user);
  } catch (e) {
    endRun(cur.id);
    notSaved(e);
    return false;
  }
  void generateReply(conv.id, user.id, run);
  return true;
}

/** The browser refused to store more (Dexie passes the browser's error on, or wraps it) */
const storageFull = (e: unknown): boolean => isRecord(e) && (e.name === 'QuotaExceededError' || (isRecord(e.inner) && e.inner.name === 'QuotaExceededError'));

/** Say that a message could not be saved */
export const notSaved = (e: unknown) => showToast(storageFull(e) ? t('gen.storageFull') : t('gen.notSaved', { message: messageOf(e) }), 'error');

/** Generate an assistant answer as a child of parentUserId (also used for regeneration), in the conversation's run (none: another answer is being made) */
export async function generateReply(convId: string, parentUserId: string, run = beginRun(convId)) {
  if (!run) return;
  cancelSuggestions(convId);
  let final: MessageRecord | undefined;
  try {
    final = await newReply(convId, parentUserId, run);
  } finally {
    endRun(convId, final);
  }
}

async function newReply(convId: string, parentUserId: string, run: AbortController): Promise<MessageRecord | undefined> {
  const conv = conversations.value.find((c) => c.id === convId);
  const cfg = conv ? providerById(conv.providerId) : undefined;
  if (!conv || !cfg) return;
  // The question goes with the notes of now (the files, the skills): taken again when it is answered again
  await laterDataLoaded();
  const history = await pathTo(convId, parentUserId);
  await saveMessage(await withNotices(withNotes({ conv, messageId: '', model: modelOf(cfg.id, conv.modelId), history }), history));
  const draft: MessageRecord = {
    id: repo.newId(),
    conversationId: conv.id,
    parentId: parentUserId,
    role: 'assistant',
    parts: [],
    createdAt: Date.now(),
    status: 'streaming',
    meta: { providerId: cfg.id, model: conv.modelId }
  };
  // Write the (empty) reply before pointing the conversation at it, so closing the tab right now
  // cannot leave the conversation pointing at a message that does not exist
  await saveMessage(draft);
  await updateConversation({ currentLeafId: draft.id, updatedAt: Date.now() }, conv.id);
  return runReply(conv, cfg, conv.modelId, draft, draft.id, run);
}

/**
 * Go on with an answer that stopped at the limit of tool steps, or was cut off while the app was in the background:
 * more steps on the same message, with its model
 */
export async function continueReply(m: MessageRecord) {
  const conv = conversations.value.find((c) => c.id === m.conversationId);
  const { providerId, model: modelId } = m.meta ?? {};
  const goesOn = continuable(m);
  if (!goesOn || !conv || !providerId || !modelId || !ensureKey(providerId)) return;
  const cfg = providerById(providerId);
  const run = cfg && beginRun(conv.id);
  if (!run) return;
  cancelSuggestions(conv.id);
  // Suggestions for where it stopped go; its usage is logged apart from what was logged then
  const { suggestions: _old, ...draft } = goesOn;
  let final: MessageRecord | undefined;
  try {
    final = await runReply(conv, cfg, modelId, draft, repo.newId(), run);
  } finally {
    endRun(conv.id, final);
  }
}

/** What a run added to an answer's usage (an answer that goes on counts on from what it had) */
function addedUsage(before: MessageRecord['meta'], after: MessageRecord['meta']): { usage?: Usage; costUsd?: number } {
  const was = before?.usage ?? {};
  const now = after?.usage;
  const more = (k: Exclude<keyof Usage, 'priceFactor'>) => (now?.[k] ?? 0) - (was[k] ?? 0) || undefined;
  return {
    usage: now && { inputTokens: more('inputTokens'), outputTokens: more('outputTokens'), reasoningTokens: more('reasoningTokens'), cachedInputTokens: more('cachedInputTokens'), cacheWriteTokens: more('cacheWriteTokens'), webSearches: more('webSearches') },
    costUsd: after?.costUsd === undefined ? undefined : after.costUsd - (before?.costUsd ?? 0)
  };
}

/** Run a reply's steps (an empty draft, or one that goes on) in the conversation's run; its usage goes to the log as usageId. The answer as it ended */
async function runReply(conv: Conversation, cfg: ProviderConfig, modelId: string, draft: MessageRecord, usageId: string, run: AbortController): Promise<MessageRecord> {
  // What the tools and the messages sent are made from (the files, say) may still be loading after the first screen, and
  // a server on the user's machine may have loaded the model with another context length since
  await Promise.all([laterDataLoaded(), rereadLocal(cfg.id)]);
  const before = draft.meta;
  const history = await pathTo(conv.id, draft.parentId);
  const started = Date.now();
  const request = await replyRequest(conv, cfg, modelId, history, draft.id);
  try {
    const final = await runAssistant({
      ...request,
      transport: settings.value.developerMode ? recordingTransport(transport, draft.id) : transport,
      saveImage: (data, mimeType) => saveReplyImage(conv, draft.id, data, mimeType),
      maxSteps: settings.value.maxToolSteps,
      toolContext: { transport, authFor },
      permissionFor: permissionOf,
      requestApproval: (req) => {
        attend(conv.id, 'approval');
        return waitForApproval(req, draft);
      },
      draft,
      signal: run.signal,
      wasHidden: () => hiddenSince(started),
      onEvent: (ev) => {
        if (ev.type === 'tools-refused') {
          void noteToolsRefused(cfg.id, modelId);
          // Asked for in this chat: they are off again, and the chat's options say why
          void setChatOptions({ tools: false }, conv.id);
        }
        if (ev.type === 'account' && ev.balanceUsd !== undefined) observeProviderBalance(cfg.id, ev.balanceUsd);
      },
      notices: (turn) => dueNotices([...history, turn]),
      onUpdate: showMessage,
      // Shown already by onUpdate
      persist: (m) => repo.putMessage(m)
    });
    recordUsage({ id: usageId, conversationId: conv.id, providerId: cfg.id, model: modelId, kind: 'chat', ...addedUsage(before, final.meta), temporary: conv.temporary });
    // The answer shows the error; a conversation not on screen tells it in a toast
    if (final.status === 'error' && currentId.value !== conv.id) {
      if (final.meta?.finishReason === 'background') showToast(t('gen.background'), 'error');
      else if (final.error) showToast(final.error.message, 'error');
    }
    void suggestReplies(conv, final, history);
    return final;
  } finally {
    // Ended already unless the run failed
    endWriting(draft.id);
    // Such a server loads the model it answers with: how long a context it has is known only now
    void rereadLocal(cfg.id);
    touchConversation(conv.id);
  }
}

export async function regenerate(assistantId: string) {
  const m = messages.value.find((x) => x.id === assistantId);
  const conv = currentConv.value;
  if (!m?.parentId || !currentId.value) return;
  // Requests a feature answers itself (e.g. images) go back to that feature
  const handler = requestHandlerFor(messages.value.find((x) => x.id === m.parentId));
  if (handler) return handler.run(currentId.value, m.parentId);
  if (needsSetup() || !ensureKey(conv.providerId)) return;
  await generateReply(currentId.value, m.parentId);
}

/** Regenerate with another model: switch the conversation's model, then add an answer to the same question as a new version */
export async function regenerateWith(assistantId: string, providerId: string, modelId: string) {
  if (!ensureKey(providerId)) return;
  await updateConversation({ providerId, modelId });
  await saveSettings({ lastProviderId: providerId, lastModelId: modelId });
  await regenerate(assistantId);
}

/** Edit a user message: create a new message as a sibling and generate an answer */
export async function editUserMessage(userId: string, newText: string) {
  const conv = currentConv.value;
  const orig = messages.value.find((x) => x.id === userId);
  const handler = requestHandlerFor(orig);
  if (!currentId.value || !orig || !newText.trim()) return;
  // Not sendable now (no key, say: the first-run screen takes the conversation's place): the edit is kept to open again
  if (handler ? !handler.ready(orig) : needsSetup() || !ensureKey(conv.providerId)) {
    heldEdit.value = { messageId: userId, text: newText };
    return;
  }
  // Claimed before the edit is saved, so none is left without an answer; a feature's request claims its own
  const run = handler ? undefined : beginRun(conv.id);
  if (run === null) return;
  // Its notes are taken when it is answered
  const { notes: _notes, ...copied } = orig;
  const user: MessageRecord = {
    ...copied,
    id: repo.newId(),
    parts: [{ type: 'text', text: newText }],
    createdAt: Date.now(),
    ...handler?.edit?.(orig, newText)
  };
  try {
    await saveMessage(user);
    await updateConversation({ currentLeafId: user.id });
  } catch (e) {
    if (run) endRun(conv.id);
    throw e;
  }
  if (handler) return handler.run(conv.id, user.id);
  await generateReply(conv.id, user.id, run);
}

/** Under each message shown in this tab, the child shown under it last: switching back to a version goes where it was */
const shownUnder = new Map<string, string>();
effect(() => {
  for (const m of shownPath.value) if (m.parentId) shownUnder.set(m.parentId, m.id);
});

/** Switch between sibling nodes (< 1/3 >): to the answers last seen under the target, else its latest */
export async function switchSibling(msgId: string, dir: -1 | 1) {
  await whenMessagesLoaded();
  const all = messages.value;
  const m = all.find((x) => x.id === msgId);
  if (!m) return;
  const sibs = childrenOf(all, m.parentId);
  const target = sibs[sibs.findIndex((s) => s.id === msgId) + dir];
  if (target) await updateConversation({ currentLeafId: deepestLatestLeaf(all, target.id, shownUnder) });
}

/** Bring a message of the open conversation into view, from another version when it is not in the one shown */
export async function seeMessage(id: string) {
  await whenMessagesLoaded();
  if (!shownPath.value.some((m) => m.id === id)) await updateConversation({ currentLeafId: deepestLatestLeaf(messages.value, id, shownUnder) });
  messageToSee.value = id;
}

/** Change the conversation's model (also becomes the default for new chats) */
export async function chooseModel(providerId: string, modelId: string) {
  await updateConversation({ providerId, modelId });
  await saveSettings({ lastProviderId: providerId, lastModelId: modelId });
}
