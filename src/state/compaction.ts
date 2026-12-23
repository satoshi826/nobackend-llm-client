// Context usage and compaction (summarizing the older part of a conversation). What the open one's screen shows of both: state/screen/context.ts
import { messageOf } from '../lib/parse';
import { signal } from '@preact/signals';
import type { Conversation, MessageRecord } from '../lib/db/schema';
import type { ModelInfo, ProviderConfig } from '../lib/providers/types';
import * as repo from '../lib/db/repo';
import { getPreset } from '../lib/providers/registry';
import { compactionDue, estimateRequest, planCompaction, summarize, summaryAsk, type CompactionPlan, type RequestEstimate } from '../lib/chat/compact';
import { runAssistant } from '../lib/chat/runner';
import { TranslatedError } from '../lib/i18n';
import { t as tc } from '../lib/chat/messages';
import { estimateTokens, inputBudget } from '../lib/chat/context';
import { toolTokens } from '../lib/tools/deferred';
import { moveChildren, pathToLeaf } from '../lib/chat/tree';
import { vaultTransport as transport } from '../lib/vault/client';
import { settings } from './settings';
import { authFor } from './keys';
import { accountInUse, modelOf, providerById } from './models';
import { messagesOf, pathTo, saveMessage, updateConversation } from './conversations';
import { showToast } from './toast';
import { beginRun, endRun } from './runs';
import { parseModelRef, providerOptionsFor, recordUsage } from './request-helpers';
import { t } from './messages';
import { contributedTools, systemPromptFor, type Instructions } from './tool-registry';
import { instructionsFor } from './instructions';
import { replyRequest } from './reply-request';
import { stillRunning } from './notices';

/** The conversations being compacted */
export const compacting = signal<ReadonlySet<string>>(new Set());
const setCompacting = (id: string, on: boolean) => (compacting.value = new Set([...compacting.peek()].filter((x) => x !== id).concat(on ? id : [])));

/** agentsMd: the part of the instructions that is the working folder's AGENTS.md */
type ContextUsage = RequestEstimate & { agentsMd: number; limit: number | null; ratio: number | null; budget: number | null };

/** The estimate of what a path sends, the model's context length, the share of it used, and the input budget */
export function usageOf(path: MessageRecord[], instructions: Instructions, model: ModelInfo | undefined): ContextUsage {
  const budget = inputBudget(model?.contextLength, model?.maxOutputTokens);
  const e = estimateRequest(path, systemPromptFor(instructions), budget);
  const limit = model?.contextLength ?? null;
  return { ...e, agentsMd: instructions.folder ? estimateTokens(instructions.folder) : 0, limit, ratio: limit ? e.total / limit : null, budget };
}

/**
 * The model that writes summaries: the one set in settings if it can be used, else the conversation's own; own: it is
 * the conversation's model, which is asked after the conversation as the chat sends it (ownSummary)
 */
export function compactionModel(conv: Conversation): { providerId: string; modelId: string; own: boolean } {
  const ref = parseModelRef(settings.value.compactModel);
  const { providerId, modelId } = ref && modelOf(ref.providerId, ref.modelId) && accountInUse(ref.providerId) ? ref : conv;
  return { providerId, modelId, own: providerId === conv.providerId && modelId === conv.modelId };
}

export const textOf = (m: MessageRecord) => m.parts.map((p) => (p.type === 'text' ? p.text : '')).join('');

/**
 * The summary written by the conversation's own model, asked after the conversation (path) as the chat sends it
 * (summaryAsk): its request starts with the chat's last one, which the provider's prompt cache serves. The tools go
 * as the chat sends them; none runs
 */
async function ownSummary(conv: Conversation, cfg: ProviderConfig, modelId: string, plan: CompactionPlan, path: MessageRecord[], signal: AbortSignal): Promise<string> {
  const ask = summaryAsk(plan, path);
  const draft: MessageRecord = { id: repo.newId(), conversationId: conv.id, parentId: ask.id, role: 'assistant', parts: [], createdAt: Date.now(), status: 'streaming', meta: { providerId: cfg.id, model: modelId } };
  const out = await runAssistant({
    ...(await replyRequest(conv, cfg, modelId, [...path, ask], draft.id)),
    transport,
    draft,
    maxSteps: 1,
    permissionFor: () => 'deny',
    signal,
    onUpdate: () => {},
    persist: async () => {}
  });
  recordUsage({ id: repo.newId(), conversationId: conv.id, providerId: cfg.id, model: modelId, kind: 'summary', usage: out.meta?.usage, costUsd: out.meta?.costUsd, temporary: conv.temporary });
  if (out.status === 'error' || out.status === 'aborted') throw new Error(out.error?.message ?? tc('summary.empty'));
  if (out.meta?.finishReason === 'length') throw new TranslatedError(() => tc('side.cut'));
  const summary = textOf(out).trim();
  if (!summary) throw new Error(tc('summary.empty'));
  return summary;
}

/** Compact a conversation before `text` is sent in it, once what would be sent is due for it, in the run that sends it */
export async function compactIfDue(conv: Conversation, text: string, run: AbortController): Promise<void> {
  if (!settings.value.autoCompact || !conv.currentLeafId) return;
  const path = await pathTo(conv.id, conv.currentLeafId);
  const model = modelOf(conv.providerId, conv.modelId);
  const u = usageOf(path, await instructionsFor(conv), model);
  const tools = toolTokens(contributedTools({ conv, messageId: '', model, history: path }));
  if (compactionDue(u.total + tools + estimateTokens(text), u.limit, u.budget, settings.value.compactThreshold)) await compactConversation(conv, run);
}

/**
 * Summarize the older part and put a compaction node above the last question (the original history is kept), so
 * regenerating its answer or editing it keeps the summary. sending: the run of what is about to be sent, which needs it
 * (none: the user asked for it, and it is a run of its own). Returns true if compacted
 */
export async function compactConversation(conv: Conversation, sending?: AbortController): Promise<boolean> {
  const auto = !!sending;
  const all = await messagesOf(conv.id);
  const path = pathToLeaf(all, conv.currentLeafId);
  const plan = planCompaction(path);
  if (!plan) {
    if (!auto) showToast(t('compact.tooShort'));
    return false;
  }
  const ref = compactionModel(conv);
  const cfg = providerById(ref.providerId);
  if (!cfg) return false;
  const nodeId = repo.newId();
  // The run keeps the conversation's tree as it is
  const below = moveChildren([...all.values()], plan.parentId, nodeId);
  const ctrl = sending ?? beginRun(conv.id);
  if (!ctrl) return false;
  setCompacting(conv.id, true);
  try {
    const summary = ref.own
      ? await ownSummary(conv, cfg, ref.modelId, plan, path, ctrl.signal)
      : await summarize(plan, {
          provider: cfg,
          preset: getPreset(cfg.id),
          auth: authFor(cfg.id),
          transport,
          model: ref.modelId,
          contextLength: modelOf(ref.providerId, ref.modelId)?.contextLength,
          efforts: modelOf(ref.providerId, ref.modelId)?.capabilities.reasoningEffort,
          providerOptions: providerOptionsFor(cfg.id, 'summary'),
          onUsage: (usage, costUsd) => recordUsage({ id: repo.newId(), conversationId: conv.id, providerId: cfg.id, model: ref.modelId, kind: 'summary', usage, costUsd, temporary: conv.temporary }),
          signal: ctrl.signal
        });
    const node: MessageRecord = {
      id: nodeId,
      conversationId: conv.id,
      parentId: plan.parentId,
      role: 'system',
      parts: [{ type: 'text', text: summary }],
      createdAt: Date.now(),
      status: 'done',
      meta: { providerId: cfg.id, model: ref.modelId },
      compaction: { summary, coversUntilId: plan.coversUntilId, count: plan.toSummarize.length, model: ref.modelId, auto },
      notes: stillRunning(path.slice(0, path.findIndex((m) => m.id === plan.coversUntilId) + 1))
    };
    // Stopped, or deleted with its conversation, as the summary came
    ctrl.signal.throwIfAborted();
    // The node before what goes under it: stopped in between, the tree stays whole (the node is a leaf off the path)
    await saveMessage(node);
    // As they are now: a task's card may have changed since (the task ended)
    for (const m of below) await saveMessage({ ...((await repo.getMessage(m.id)) ?? m), parentId: m.parentId });
    await updateConversation({ updatedAt: Date.now() }, conv.id);
    return true;
  } catch (e) {
    if (!ctrl.signal.aborted) showToast(t('compact.failed', { message: messageOf(e) }), 'error');
    return false;
  } finally {
    setCompacting(conv.id, false);
    if (!sending) endRun(conv.id);
  }
}
