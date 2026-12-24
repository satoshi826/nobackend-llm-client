import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { conversationCosts, loadConversationCost, parseModelRef, providerOptionsFor, recordUsage } from './request-helpers';
import { models } from './models';
import { DEFAULT_SETTINGS, settings } from './settings';
import * as repo from '../lib/db/repo';
import { db } from '../lib/db/schema';
import { PRESETS } from '../lib/providers/registry';

beforeEach(async () => {
  settings.value = DEFAULT_SETTINGS;
  models.value = [];
  conversationCosts.value = {};
  await db().usage.clear();
});

const flush = () => new Promise((r) => setTimeout(r, 20));

describe('parseModelRef', () => {
  it('splits "provider|model" at the first bar, and rejects refs without a provider', () => {
    expect(parseModelRef('venice|llama|v2')).toEqual({ providerId: 'venice', modelId: 'llama|v2' });
    expect(parseModelRef('venice|')).toEqual({ providerId: 'venice', modelId: '' });
    expect(parseModelRef('|m')).toBeNull();
    expect(parseModelRef('')).toBeNull();
  });
});

describe('providerOptionsFor', () => {
  it('puts the preset’s own options under its id, and gives nothing for unknown providers', () => {
    const opts = providerOptionsFor('venice', 'chat');
    expect(Object.keys(opts ?? {})).toEqual(['venice']);
    expect(opts!.venice).toEqual(PRESETS.venice!.requestOptions!({ purpose: 'chat', webSearch: 'off', settings: Object.fromEntries((PRESETS.venice!.settings ?? []).map((s) => [s.key, s.default])) }));
    expect(providerOptionsFor('nope', 'chat')).toBeUndefined();
  });
});

describe('recordUsage', () => {
  it('writes the usage log and adds to the conversation’s total, estimating from the model’s price', async () => {
    models.value = [{ providerId: 'venice', id: 'm', name: 'm', capabilities: {}, source: 'fetched', pricing: { inputPerMTok: 1, outputPerMTok: 2, currency: 'USD' } }];
    recordUsage({ id: 'u1', conversationId: 'c', providerId: 'venice', model: 'm', kind: 'chat', usage: { inputTokens: 1_000_000, outputTokens: 500_000 } });
    await vi.waitFor(async () => expect(await repo.listUsage(null)).toHaveLength(1));
    const [row] = await repo.listUsage(null);
    expect(row).toMatchObject({ id: 'u1', conversationId: 'c', costUsd: 2, costEstimated: true });
    expect(conversationCosts.value.c).toMatchObject({ usd: 2 });
  });

  it('counts a temporary chat in memory only', async () => {
    recordUsage({ id: 'u2', conversationId: 't', providerId: 'venice', model: 'm', kind: 'chat', usage: { inputTokens: 5 }, costUsd: 0.1, temporary: true });
    await flush();
    expect(await repo.listUsage(null)).toEqual([]);
    expect(conversationCosts.value.t).toMatchObject({ usd: 0.1 });
  });

  it('adds known costs, counts unknown ones and marks estimates', () => {
    recordUsage({ id: 'u4', conversationId: 'c1', providerId: 'p', model: 'm', kind: 'image', costUsd: 0.01, temporary: true });
    recordUsage({ id: 'u5', conversationId: 'c1', providerId: 'p', model: 'm', kind: 'image', costUsd: 0.02, costEstimated: true, temporary: true });
    // An image with an unknown price is still recorded (it counts as "unknown" in the total)
    recordUsage({ id: 'u6', conversationId: 'c1', providerId: 'p', model: 'm', kind: 'image', temporary: true });
    expect(conversationCosts.value.c1).toEqual({ usd: 0.03, unknown: 1, estimated: true });
  });

  it('records nothing for a request that reported neither tokens nor a cost', async () => {
    recordUsage({ id: 'u3', conversationId: 'c', providerId: 'venice', model: 'm', kind: 'suggest', usage: {} });
    await flush();
    expect(await repo.listUsage(null)).toEqual([]);
    expect(conversationCosts.value.c).toBeUndefined();
  });
});

describe('loadConversationCost', () => {
  it('reads a stored conversation back from the usage log', async () => {
    await repo.addUsage({ id: 'a', at: 1, providerId: 'p', model: 'm', kind: 'chat', inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, reasoningTokens: 0, costUsd: 0.5, conversationId: 'c3' });
    await repo.addUsage({ id: 'b', at: 2, providerId: 'p', model: 'm', kind: 'chat', inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, reasoningTokens: 0, costUsd: 0.25, conversationId: 'other' });
    await loadConversationCost('c3');
    expect(conversationCosts.value.c3).toEqual({ usd: 0.5, unknown: 0, estimated: false });
  });
});
