// The open conversation's context as its screen shows it: the instructions, what the next request would take of the
// model's context, its compaction, and whether the model waits to go on after a task
import { computed, effect, signal } from '@preact/signals';
import { buildTranscript, planCompaction, summaryAsk, summaryInstruction } from '../../lib/chat/compact';
import { estimateTokens } from '../../lib/chat/context';
import { atPath, folderPath } from '../../lib/db/catalog';
import { AGENTS_MD } from '../../lib/model-path';
import { compactionModel, textOf, usageOf } from '../compaction';
import { nextNow } from '../go-on';
import { folderInstructions, userInstructions } from '../instructions';
import { laterDataLoaded } from '../lifecycle';
import { accountInUse, modelOf } from '../models';
import { filesVersion } from '../stored';
import type { Instructions } from '../tool-registry';
import { currentConv, currentPath, isStreaming } from './open';

// ---- Instructions ----
/** The open conversation's instructions, as its next reply would send them (the context meter counts them) */
export const currentInstructions = signal<Instructions>({ user: '', folder: '' });

const openId = computed(() => currentConv.value.id);
/**
 * The AGENTS.md at the top of the open conversation's working folder as the catalog lists it: another entry once it is
 * written, renamed or gone
 */
const agentsMdEntry = computed(() => {
  void filesVersion.value;
  const dir = folderPath(currentConv.value.workDirId);
  return dir ? atPath(dir + AGENTS_MD) : undefined;
});

// Read again when the conversation, the user's instructions or that AGENTS.md changes (not with every change of the
// conversation or of another file); a read overtaken by a later one is dropped
let reads = 0;
effect(() => {
  void openId.value;
  void agentsMdEntry.value;
  const user = userInstructions();
  const conv = currentConv.peek();
  const n = ++reads;
  void laterDataLoaded()
    .then(() => folderInstructions(conv))
    .catch(() => '')
    .then((folder) => {
      const now = currentInstructions.peek();
      if (n === reads && (now.user !== user || now.folder !== folder)) currentInstructions.value = { user, folder };
    });
});

// ---- Usage and compaction ----
/** The open conversation's model: the same while the conversation changes otherwise */
const currentModel = computed(() => modelOf(currentConv.value.providerId, currentConv.value.modelId));

/** The open conversation's, made from its instructions, model and path: another change of it estimates nothing again */
export const contextUsage = computed(() => usageOf(currentPath.value, currentInstructions.value, currentModel.value));

/** What compacting now would do: how many messages are summarized and kept, by which model, and what it sends. null when too short */
export const compactionPreview = computed(() => {
  const plan = planCompaction(currentPath.value);
  if (!plan) return null;
  const ref = compactionModel(currentConv.value);
  const model = modelOf(ref.providerId, ref.modelId);
  // The conversation's own model is sent the conversation, as the chat sends it, and the ask
  const tokens = ref.own
    ? contextUsage.value.total + estimateTokens(textOf(summaryAsk(plan, currentPath.value)))
    : estimateTokens(summaryInstruction()) + estimateTokens(buildTranscript(plan, null));
  const price = model?.pricing?.inputPerMTok;
  // The summarizing model can be called now (its connection is on and its key set)
  const ready = accountInUse(ref.providerId);
  return { count: plan.toSummarize.length, kept: plan.kept, model: model?.name ?? ref.modelId, tokens, inputUsd: price != null ? (tokens * price) / 1e6 : null, ready };
});

/** The compaction in effect (the last one on the current path) */
export const lastCompaction = computed(() => currentPath.value.findLast((m) => m.compaction)?.compaction ?? null);

/** Failed answers on the current path with a compaction above them made after they failed: sending them again uses the summary */
export const compactedSinceFailed = computed(() => {
  const out = new Set<string>();
  let compactedAt = -Infinity;
  for (const m of currentPath.value) {
    if (m.compaction) compactedAt = Math.max(compactedAt, m.createdAt);
    else if (m.status === 'error' && compactedAt > m.createdAt) out.add(m.id);
  }
  return out;
});

// ---- Going on after a task ----
/** The open conversation waits for the user to say whether the model goes on. costUsd: at least what it costs (its input), when the model's price is known */
export const askedToGoOn = computed((): { costUsd?: number } | null => {
  if (isStreaming.value || nextNow(currentPath.value) !== 'ask') return null;
  const price = currentModel.value?.pricing?.inputPerMTok;
  return { costUsd: price === undefined ? undefined : (contextUsage.value.total * price) / 1e6 };
});
