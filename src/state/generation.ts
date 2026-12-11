// Sending, generating / regenerating / editing / stopping answers, tool approval, compaction, balance monitoring.
// Feature-specific behavior (tools, system prompt notes, built-in search, image requests) comes from tool-registry.ts.

import { isRecord, messageOf } from '../lib/parse';
import { effect } from '@preact/signals';
import type { Attachment, Conversation, MessageRecord } from '../lib/db/schema';
import * as repo from '../lib/db/repo';
import { getPreset } from '../lib/providers/registry';
import { continuable, runAssistant } from '../lib/chat/runner';
import { hiddenSince } from '../lib/hidden';
import { childrenOf, deepestLatestLeaf } from '../lib/chat/tree';
import { estimateTokens } from '../lib/chat/context';
import { compactionDue } from '../lib/chat/compact';
import { vaultTransport as transport } from '../lib/vault/client';
import { settings, saveSettings } from './settings';
import { authFor } from './keys';
import { accountInUse, modelOf, providerById } from './models';
import { conversations, currentConv, currentId, endWriting, messages, pathTo, persistDraft, saveMessage, showMessage, shownPath, touchConversation, updateConversation, whenMessagesLoaded } from './conversations';
import { heldEdit, openSettings, showToast } from './ui';
import { chatOptionsOf, sendsReasoningBack } from './chat-options';
import type { ChatParams, ModelInfo, ProviderConfig, Usage } from '../lib/providers/types';
import { contributedBuiltinWebSearch, contributedDynamicTools, contributedTools, permissionOf, requestHandlerFor, systemPromptFor, withNotes, type ToolProviderContext } from './tool-registry';
import { beginRun, endRun, runs } from './runs';
import { observeProviderBalance } from './balance';
import { recordingTransport } from './sent-requests';
import { providerOptionsFor, recordUsage } from './request-helpers';
import { waitForApproval } from './approvals';
import { attend } from './attention';
import { cancelSuggestions, suggestReplies } from './suggestions';
import { needsSetup } from './setup';
import { compactConversation, contextUsage } from './compaction';
import { t } from './messages';
import { saveReplyImage } from './media';
import { laterDataLoaded } from './lifecycle';
import { instructionsFor } from './instructions';

// ---- Sending and generation ----
/** If the connection cannot be used now (removed, turned off, or locked), open settings and return false */
function ensureKey(providerId: string): boolean {
  if (accountInUse(providerId)) return true;
  openSettings('connections');
  showToast(t('gen.notInUse', { name: providerById(providerId)?.name ?? providerId }), 'error');
  return false;
}

/** Extra content features add to the user message (attached files, picked skills, ...) */
export type SendExtras = Partial<Pick<MessageRecord, 'attachments' | 'skills'>>;

/** Send a message and start the reply. false: it was not sent (nothing to send, no key or model, or it could not be saved) */
export async function sendMessage(text: string, extras: SendExtras = {}): Promise<boolean> {
  cancelSuggestions();
  const skills = extras.skills ?? [];
  const files: Attachment[] = extras.attachments ?? [];
  if (!text.trim() && !skills.length && !files.length) return false;
  // Whether compaction is due is worked out from every message
  await whenMessagesLoaded();
  const cur = currentConv.value;
  if (!ensureKey(cur.providerId)) return false;
  if (!cur.modelId) {
    showToast(t('gen.chooseModel'), 'error');
    return false;
  }
  // Auto-compaction: the older part is summarized first when the input about to be sent is due for it
  if (currentId.value && settings.value.autoCompact) {
    const u = contextUsage.value;
    if (compactionDue(u.total + estimateTokens(text), u.limit, u.budget, settings.value.compactThreshold)) await compactConversation(true);
  }
  let conv: Conversation;
  let user: MessageRecord;
  try {
    conv = await persistDraft(text.trim() ? text : [...skills.map((s) => s.name), ...files.map((f) => f.name)].join(', '));
    user = {
      id: repo.newId(),
      conversationId: conv.id,
      parentId: currentConv.value.currentLeafId,
      role: 'user',
      parts: [{ type: 'text', text }],
      createdAt: Date.now(),
      status: 'done',
      ...(skills.length ? { skills } : {}),
      ...(files.length ? { attachments: files } : {})
    };
    await saveMessage(user);
  } catch (e) {
    showToast(storageFull(e) ? t('gen.storageFull') : t('gen.notSaved', { message: messageOf(e) }), 'error');
    return false;
  }
  void generateReply(conv.id, user.id);
  return true;
}

/** The browser refused to store more (Dexie passes the browser's error on, or wraps it) */
const storageFull = (e: unknown): boolean => isRecord(e) && (e.name === 'QuotaExceededError' || (isRecord(e.inner) && e.inner.name === 'QuotaExceededError'));

/**
 * The request's parameters: the temperature from settings, and this chat's answer length and reasoning effort; an
 * effort chosen for another model goes only if this one takes it (else the model's own default); with the model's
 * list not here, as chosen
 */
function replyParams(conv: Conversation, model: ModelInfo | undefined): ChatParams | undefined {
  const o = chatOptionsOf(conv);
  const effort = o.reasoningEffort && (!model || model.capabilities.reasoningEffort?.includes(o.reasoningEffort)) ? o.reasoningEffort : undefined;
  const p: ChatParams = {
    ...(settings.value.temperature != null ? { temperature: settings.value.temperature } : {}),
    ...(o.maxTokens ? { maxTokens: o.maxTokens } : {}),
    ...(effort ? { reasoningEffort: effort } : {})
  };
  return Object.keys(p).length ? p : undefined;
}

/** Generate an assistant answer as a child of parentUserId (also used for regeneration) */
async function generateReply(convId: string, parentUserId: string) {
  cancelSuggestions();
  const conv = conversations.value.find((c) => c.id === convId);
  const cfg = conv ? providerById(conv.providerId) : undefined;
  if (!conv || !cfg || runs.value.has(convId)) return;
  // The question goes with the notes of now (the files, the skills): taken again when it is answered again
  await laterDataLoaded();
  await saveMessage(withNotes({ conv, messageId: '', model: modelOf(cfg.id, conv.modelId), history: await pathTo(convId, parentUserId) }));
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
  await runReply(conv, cfg, conv.modelId, draft, draft.id);
}

/**
 * Go on with an answer that stopped at the limit of tool steps, or was cut off while the app was in the background:
 * more steps on the same message, with its model
 */
export async function continueReply(assistantId: string) {
  const m = messages.value.find((x) => x.id === assistantId);
  const conv = conversations.value.find((c) => c.id === m?.conversationId);
  const { providerId, model: modelId } = m?.meta ?? {};
  const goesOn = m && continuable(m);
  if (!goesOn || !conv || !providerId || !modelId || runs.value.has(conv.id) || !ensureKey(providerId)) return;
  const cfg = providerById(providerId);
  if (!cfg) return;
  cancelSuggestions();
  // Suggestions for where it stopped go; its usage is logged apart from what was logged then
  const { suggestions: _old, ...draft } = goesOn;
  await runReply(conv, cfg, modelId, draft, repo.newId());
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

/** Run a reply's steps (an empty draft, or one that goes on); its usage goes to the log as usageId */
async function runReply(conv: Conversation, cfg: ProviderConfig, modelId: string, draft: MessageRecord, usageId: string) {
  // What the tools and the messages sent are made from (the files, say) may still be loading after the first screen
  await laterDataLoaded();
  const before = draft.meta;
  const history = await pathTo(conv.id, draft.parentId);
  const ctrl = beginRun(conv.id);
  const started = Date.now();
  const model = modelOf(cfg.id, modelId);
  // Tools, system prompt notes and built-in search come from the features through the tool registry
  const toolCtx: ToolProviderContext = { conv, messageId: draft.id, model, history };
  const tools = contributedTools(toolCtx);
  const systemPrompt = systemPromptFor(toolCtx, await instructionsFor(conv));
  // The provider's own web search, when the web feature chose that route
  const nativeSearch = contributedBuiltinWebSearch(toolCtx);
  const providerOptions = providerOptionsFor(cfg.id, 'chat', nativeSearch);
  let final: MessageRecord | undefined;
  try {
    final = await runAssistant({
      provider: cfg,
      preset: getPreset(cfg.id),
      auth: authFor(cfg.id),
      transport: settings.value.developerMode ? recordingTransport(transport, draft.id) : transport,
      model: modelId,
      history,
      systemPrompt,
      params: replyParams(conv, model),
      providerOptions,
      webSearch: nativeSearch === 'off' ? undefined : nativeSearch,
      imageOutput: !!model?.capabilities.imageOutput,
      media: { vision: !!model?.capabilities.vision, pdf: !!getPreset(cfg.id).pdfInput },
      saveImage: (data, mimeType) => saveReplyImage(conv, draft.id, data, mimeType),
      contextLength: model?.contextLength,
      maxOutputTokens: model?.maxOutputTokens,
      resendReasoning: sendsReasoningBack(conv, cfg.id, modelId),
      cacheKey: conv.id,
      maxSteps: settings.value.maxToolSteps,
      tools,
      dynamicTools: (turn) => contributedDynamicTools(toolCtx, turn),
      toolContext: { transport, authFor },
      permissionFor: permissionOf,
      requestApproval: (req) => {
        attend(conv.id, 'approval');
        return waitForApproval(req);
      },
      draft,
      signal: ctrl.signal,
      wasHidden: () => hiddenSince(started),
      onEvent: (ev) => {
        if (ev.type === 'account' && ev.balanceUsd !== undefined) observeProviderBalance(cfg.id, ev.balanceUsd);
      },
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
  } finally {
    // Ended already unless the run failed
    endWriting(draft.id);
    endRun(conv.id, final);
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
  // Its notes are taken when it is answered
  const { notes: _notes, ...copied } = orig;
  const user: MessageRecord = {
    ...copied,
    id: repo.newId(),
    parts: [{ type: 'text', text: newText }],
    createdAt: Date.now(),
    ...handler?.edit?.(orig, newText)
  };
  await saveMessage(user);
  await updateConversation({ currentLeafId: user.id });
  if (handler) return handler.run(conv.id, user.id);
  await generateReply(conv.id, user.id);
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

/** Change the conversation's model (also becomes the default for new chats) */
export async function chooseModel(providerId: string, modelId: string) {
  await updateConversation({ providerId, modelId });
  await saveSettings({ lastProviderId: providerId, lastModelId: modelId });
}
