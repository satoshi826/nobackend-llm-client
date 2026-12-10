// Shared by reply generation, compaction and reply suggestions
import { signal } from '@preact/signals';
import type { Usage } from '../lib/providers/types';
import * as repo from '../lib/db/repo';
import { getPreset, PRESETS } from '../lib/providers/registry';
import { makeUsageRecord, type UsageRecord } from '../lib/usage';
import { providerSettingsOf } from './settings';
import { modelOf, providerById } from './models';

/** A connection's own settings (its preset's ProviderSetting values), which every request made with it follows */
export const connectionSettingsOf = (id: string): Record<string, boolean> => providerSettingsOf(id, PRESETS[id]?.settings);

/** Provider-specific request options (decided by the preset) */
export function providerOptionsFor(providerId: string, purpose: 'chat' | 'summary', webSearch: 'off' | 'auto' | 'on' = 'off') {
  const cfg = providerById(providerId);
  if (!cfg) return undefined;
  const preset = getPreset(cfg.id);
  const opts = preset.requestOptions?.({ purpose, webSearch, settings: connectionSettingsOf(cfg.id) });
  return opts ? { [preset.id]: opts } : undefined;
}

export interface ConversationCost {
  /** Sum of the known costs (reported or estimated) in USD */
  usd: number;
  /** Requests whose cost is unknown (no price for the model) */
  unknown: number;
  /** Some of usd is an estimate */
  estimated: boolean;
}

/** Estimated total cost of each conversation (shown in the chat header): stored conversations are read back from the usage log */
export const conversationCosts = signal<Record<string, ConversationCost>>({});
const costsLoaded = new Set<string>();

function addCost(c: ConversationCost | undefined, r: Pick<UsageRecord, 'costUsd' | 'costEstimated'>): ConversationCost {
  const base = c ?? { usd: 0, unknown: 0, estimated: false };
  return r.costUsd === undefined ? { ...base, unknown: base.unknown + 1 } : { usd: base.usd + r.costUsd, unknown: base.unknown, estimated: base.estimated || !!r.costEstimated };
}

/** Read a stored conversation's total from the usage log (once) */
export async function loadConversationCost(conversationId: string) {
  if (!conversationId || costsLoaded.has(conversationId)) return;
  costsLoaded.add(conversationId);
  let total: ConversationCost | undefined;
  for (const r of await repo.usageForConversation(conversationId)) total = addCost(total, r);
  // Requests recorded while loading were already added to the signal; the log has them too, so the log wins
  if (total) conversationCosts.value = { ...conversationCosts.value, [conversationId]: total };
}

/**
 * Record usage. It also counts toward the conversation's total (header); temporary chats are counted
 * in memory only and never written to the log. Gives its cost in USD (reported or estimated), when known
 */
export function recordUsage(o: {
  id: string;
  conversationId?: string;
  providerId: string;
  model: string;
  kind: 'chat' | 'summary' | 'suggest' | 'image' | 'video';
  usage?: Usage;
  costUsd?: number;
  costEstimated?: boolean;
  temporary?: boolean;
}): number | undefined {
  const r = makeUsageRecord({ ...o, at: Date.now() }, modelOf(o.providerId, o.model)?.pricing);
  if (!r) return undefined;
  const cid = o.conversationId;
  if (cid) conversationCosts.value = { ...conversationCosts.value, [cid]: addCost(conversationCosts.value[cid], r) };
  if (!o.temporary) void repo.addUsage(r).catch(() => {});
  return r.costUsd;
}

export function parseModelRef(ref: string): { providerId: string; modelId: string } | null {
  const i = ref.indexOf('|');
  return i > 0 ? { providerId: ref.slice(0, i), modelId: ref.slice(i + 1) } : null;
}
