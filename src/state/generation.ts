// Sending, and generating answers: tool approval, compaction, balance monitoring.
// Feature-specific behavior (tools, system prompt notes, built-in search, image requests) comes from tool-registry.ts.

import { isRecord, messageOf } from '../lib/parse';
import type { Conversation, Draft, MessageRecord } from '../lib/db/schema';
import * as repo from '../lib/db/repo';
import { continuable, runAssistant } from '../lib/chat/runner';
import { hiddenSince } from '../lib/hidden';
import { vaultTransport as transport } from '../lib/vault/client';
import { settings } from './settings';
import { authFor } from './keys';
import { setChatOptions } from './chat-options';
import { accountInUse, modelOf, noteToolsRefused, providerById, rereadLocal } from './models';
import { conversations, endWriting, pathTo, saveConversation, saveMessage, showMessage, touchConversation, updateConversation } from './conversations';
import { showToast } from './toast';
import type { ProviderConfig, Usage } from '../lib/providers/types';
import { permissionOf, withNotes } from './tool-registry';
import { replyRequest } from './reply-request';
import { beginRun, endRun, onRunEnd, stopGeneration } from './runs';
import { observeProviderBalance } from './balance';
import { recordingTransport } from './sent-requests';
import { recordUsage } from './request-helpers';
import { waitForApproval } from './approvals';
import { attend } from './attention';
import { cancelSuggestions, suggestReplies } from './suggestions';
import { compactIfDue } from './compaction';
import { extrasOf, namesIn, sendable } from './drafts';
import { messageSent } from './scene-notes';
import { sentAs, setTurn, turnOf, waitingIn, waitingPatch } from './waiting';
import { dueNotices, withNotices } from './notices';
import { t } from './messages';
import { saveReplyImage } from './media';
import { laterDataLoaded } from './lifecycle';

// ---- Sending and generation ----
/** Whether the connection can be used now; if not (removed, turned off, or locked), a toast says so, with the settings where it is put right */
export function ensureKey(providerId: string): boolean {
  if (accountInUse(providerId)) return true;
  showToast(t('gen.notInUse', { name: providerById(providerId)?.name ?? providerId }), 'error', { settings: 'connections' });
  return false;
}

const find = (convId: string): Conversation | undefined => conversations.peek().find((c) => c.id === convId);

/**
 * Send a message in a conversation, open or not, or in a new chat, and start the reply; what waits there goes with it.
 * While something else runs there, it waits (state/waiting.ts) and goes at the next pause. true: it is saved,
 * and its answer is still to come (whenIdle waits for it). false: it stays with the caller (nothing to send, no key or
 * model, or a new chat that could not be saved or is being saved)
 */
export async function sendMessage(chat: Conversation, d: Draft): Promise<boolean> {
  cancelSuggestions(chat.id);
  const saved = find(chat.id);
  const { providerId, modelId } = saved ?? chat;
  const message = sendable(d);
  if (!message && !saved?.waiting?.length) return false;
  if (!ensureKey(providerId)) return false;
  if (!modelId) {
    showToast(t('gen.chooseModel'), 'error');
    return false;
  }
  // Claimed before anything is saved: of two sends of a new chat only one makes it
  const run = beginRun(chat.id);
  if (!saved) {
    if (!run) return false;
    try {
      await saveConversation(chat, d.text.trim() || namesIn(d));
    } catch (e) {
      endRun(chat.id);
      notSaved(e);
      return false;
    }
  }
  if (message) sentAs(d, Date.now());
  // Kept with the conversation until it is one of its messages. Not waited for: its turn is settled first
  const kept = message ? updateConversation(waitingPatch([...waitingIn(chat.id), d]), chat.id).catch(notSaved) : undefined;
  if (run) await sendWaiting(chat.id, run);
  else if (!turnOf(chat.id)) setTurn(chat.id, 'next');
  await kept;
  return true;
}

/** Stop what runs in a conversation, and send what waits there at once */
export function stopAndSend(convId: string) {
  setTurn(convId, 'now');
  stopGeneration(convId);
}

// What waits goes on by itself once the run it waited for has ended, unless that was stopped or failed: the user then
// sees it, and sends it or not
onRunEnd((convId, cut) => {
  const turn = turnOf(convId);
  if (!turn) return;
  const run = (turn === 'now' || !cut) && accountInUse(find(convId)?.providerId ?? '') ? beginRun(convId) : null;
  if (run) void sendWaiting(convId, run);
  else setTurn(convId, undefined);
});

/** Send what waits in a conversation, in its run: each as a message of its own, answered together */
async function sendWaiting(convId: string, run: AbortController): Promise<void> {
  setTurn(convId, 'sending');
  cancelSuggestions(convId);
  let last: string | undefined;
  try {
    const conv = find(convId);
    if (conv) {
      // Auto-compaction: the older part is summarized first when the input about to be sent is due for it, by the
      // context length the model is loaded with now
      await rereadLocal(conv.providerId);
      await compactIfDue(conv, waitingIn(convId).map((d) => d.text).join('\n'), run);
    }
    // Stopped meanwhile: they wait for the user again
    if (!run.signal.aborted) {
      messageSent(convId);
      last = await saveWaiting(convId);
    }
  } catch (e) {
    notSaved(e);
  }
  // Another may have been sent as these were saved
  setTurn(convId, last && waitingIn(convId).length ? 'next' : undefined);
  if (last) void generateReply(convId, last, run);
  else endRun(convId);
}

/** Save what waits in a conversation as its user's messages, one after the other; the last one's id (none when nothing is left to send) */
async function saveWaiting(convId: string): Promise<string | undefined> {
  // As it is now: deleted meanwhile, or a message taken back or added
  const conv = find(convId);
  const taken = waitingIn(convId);
  if (!conv || !taken.length) return undefined;
  let last: string | undefined;
  for (const d of taken) {
    const extras = await extrasOf(d, conv);
    // Only a file that was deleted since
    if (!d.text.trim() && !extras.skills && !extras.attachments) continue;
    const user: MessageRecord = {
      id: sentAs(d).id,
      conversationId: convId,
      parentId: last ?? conv.currentLeafId,
      role: 'user',
      parts: [{ type: 'text', text: d.text }],
      createdAt: Date.now(),
      status: 'done',
      ...extras
    };
    await saveMessage(user);
    last = user.id;
  }
  // In one write, so that a message is either waiting or in the conversation
  await updateConversation({ ...waitingPatch(waitingIn(convId).filter((d) => !taken.includes(d))), ...(last ? { currentLeafId: last } : {}) }, convId);
  return last;
}

/** The browser refused to store more (Dexie passes the browser's error on, or wraps it) */
const storageFull = (e: unknown): boolean => isRecord(e) && (e.name === 'QuotaExceededError' || (isRecord(e.inner) && e.inner.name === 'QuotaExceededError'));

/** Say that a message could not be saved */
export const notSaved = (e: unknown) => showToast(storageFull(e) ? t('gen.storageFull') : t('gen.notSaved', { message: messageOf(e) }), 'error');

/** Generate an assistant answer as a child of parentUserId (also used for regeneration), in the conversation's run (none: another answer is being made). The answer as it ended */
export async function generateReply(convId: string, parentUserId: string, run = beginRun(convId)): Promise<MessageRecord | undefined> {
  if (!run) return undefined;
  cancelSuggestions(convId);
  let final: MessageRecord | undefined;
  try {
    final = await newReply(convId, parentUserId, run);
  } finally {
    endRun(convId, final);
  }
  return final;
}

async function newReply(convId: string, parentUserId: string, run: AbortController): Promise<MessageRecord | undefined> {
  const conv = conversations.value.find((c) => c.id === convId);
  const cfg = conv ? providerById(conv.providerId) : undefined;
  if (!conv || !cfg) return;
  // The question goes with the notes of now (the files, the skills): taken again when it is answered again
  await laterDataLoaded();
  const history = await pathTo(convId, parentUserId);
  const asked = await withNotices(withNotes({ conv, messageId: '', model: modelOf(cfg.id, conv.modelId), history }), history);
  await saveMessage(asked);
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
  return runReply(conv, cfg, conv.modelId, [...history.slice(0, -1), asked], draft, draft.id, run);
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
    final = await runReply(conv, cfg, modelId, await pathTo(conv.id, draft.parentId), draft, repo.newId(), run);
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
    usage: now && {
      inputTokens: more('inputTokens'),
      outputTokens: more('outputTokens'),
      reasoningTokens: more('reasoningTokens'),
      cachedInputTokens: more('cachedInputTokens'),
      cacheWriteTokens: more('cacheWriteTokens'),
      cacheWriteHourTokens: more('cacheWriteHourTokens'),
      webSearches: more('webSearches')
    },
    costUsd: after?.costUsd === undefined ? undefined : after.costUsd - (before?.costUsd ?? 0)
  };
}

/** Run a reply's steps (an empty draft, or one that goes on) to history in the conversation's run; its usage goes to the log as usageId. The answer as it ended */
async function runReply(conv: Conversation, cfg: ProviderConfig, modelId: string, history: MessageRecord[], draft: MessageRecord, usageId: string, run: AbortController): Promise<MessageRecord> {
  // What the tools and the messages sent are made from (the files, say) may still be loading after the first screen, and
  // a server on the user's machine may have loaded the model with another context length since
  await Promise.all([laterDataLoaded(), rereadLocal(cfg.id)]);
  const before = draft.meta;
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
      followed: () => turnOf(conv.id) === 'next',
      onUpdate: showMessage,
      // Shown already by onUpdate
      persist: (m) => repo.putMessage(m)
    });
    recordUsage({ id: usageId, conversationId: conv.id, providerId: cfg.id, model: modelId, kind: 'chat', ...addedUsage(before, final.meta), temporary: conv.temporary });
    const failed = final.meta?.finishReason === 'background' ? t('gen.background') : final.error?.message;
    if (final.status === 'error' && failed) showToast(failed, 'error', { shownIn: conv.id });
    // The user wrote theirs already
    if (!turnOf(conv.id)) void suggestReplies(conv, final, history);
    return final;
  } finally {
    // Ended already unless the run failed
    endWriting(draft.id);
    // Such a server loads the model it answers with: how long a context it has is known only now
    void rereadLocal(cfg.id);
    touchConversation(conv.id);
  }
}
