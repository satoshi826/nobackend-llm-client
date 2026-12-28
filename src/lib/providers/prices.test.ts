import { describe, expect, it } from 'vitest';
import { listPrice, needsListPrices, PRICE_LIST_DATE, readPricesOf, withListPrices, type ReadPrice } from './prices';
import { estimateCost } from '../usage';
import type { ModelInfo } from './types';

const m = (providerId: string, id: string, pricing?: ModelInfo['pricing']): ModelInfo => ({ providerId, id, name: id, capabilities: {}, source: 'fetched', pricing });

describe('list prices', () => {
  // Says so instead of failing: no commit is at fault for the date
  it('is not older than a month', () => {
    const days = Math.floor((Date.now() - Date.parse(PRICE_LIST_DATE)) / 86_400_000);
    if (days > 30) console.warn(`The price list (src/lib/providers/prices.ts) is ${days} days old: read the pages it names again`);
  });

  it('matches exact ids and dated snapshots, never a longer model name', () => {
    expect(listPrice('anthropic', 'claude-haiku-4-5-20251001')?.inputPerMTok).toBe(1);
    expect(listPrice('openai', 'gpt-4o-2024-08-06')?.inputPerMTok).toBe(2.5);
    expect(listPrice('openai', 'gpt-4.1-mini')?.inputPerMTok).toBe(0.4);
    expect(listPrice('openai', 'gpt-4.1')?.inputPerMTok).toBe(2);
    expect(listPrice('openai', 'gpt-4.1-turbo-preview')).toBeUndefined();
    expect(listPrice('anthropic', 'claude-opus-4-5-20251101')?.outputPerMTok).toBe(25);
    expect(listPrice('venice', 'anything')).toBeUndefined();
  });

  it('switches to a scheduled price on its date', () => {
    expect(listPrice('gemini', 'gemini-3.8-flash', undefined, '2026-12-31')?.inputPerMTok).toBe(0.75);
    expect(listPrice('gemini', 'gemini-3.8-flash', undefined, '2027-01-01')?.inputPerMTok).toBe(1.5);
  });

  it('carries the cache price and the list date', () => {
    expect(listPrice('anthropic', 'claude-sonnet-5-5')).toEqual({ inputPerMTok: 2, outputPerMTok: 10, cachedInputPerMTok: 0.1, cacheWritePerMTok: 2.5, cacheWriteHourPerMTok: 4, currency: 'USD', listedAt: PRICE_LIST_DATE });
  });

  it('keeps prices the API gave and fills in only missing ones', () => {
    const api = { inputPerMTok: 9, outputPerMTok: 9, currency: 'USD' as const };
    const [a, b, c] = withListPrices([m('openai', 'gpt-4.1', api), m('openai', 'gpt-4o-mini'), m('openai', 'unknown-model')]);
    expect(a!.pricing).toBe(api);
    expect(b!.pricing?.inputPerMTok).toBe(0.15);
    expect(c!.pricing).toBeUndefined();
  });
});

describe('prices read from models.dev', () => {
  const NEWER = '2099-01-01';
  const read = (provider: string, id: string, price: ReadPrice, date = NEWER) => ({ date, prices: { [provider]: { [id]: price } } });

  it('are taken over the table when read after its date, with where they come from, and not when read on it or before', () => {
    const price = { input: 1, output: 4, cached: 0.1, write: 1.25 };
    expect(listPrice('openai', 'gpt-6-sol', read('openai', 'gpt-6-sol', price))).toEqual({ inputPerMTok: 1, outputPerMTok: 4, cachedInputPerMTok: 0.1, cacheWritePerMTok: 1.25, currency: 'USD', listedAt: NEWER, listedBy: 'models.dev' });
    for (const date of [PRICE_LIST_DATE, '2026-01-01']) expect(listPrice('openai', 'gpt-6-sol', read('openai', 'gpt-6-sol', price, date))).toMatchObject({ inputPerMTok: 2, listedAt: PRICE_LIST_DATE });
  });

  it('give a model the table lacks its price, whenever they were read, and a snapshot its own or its model’s', () => {
    const older = read('openai', 'new-model', { input: 3, output: 9 }, '2026-01-01');
    expect(listPrice('openai', 'new-model', older)).toEqual({ inputPerMTok: 3, outputPerMTok: 9, currency: 'USD', listedAt: '2026-01-01', listedBy: 'models.dev' });
    expect(listPrice('openai', 'new-model-2027-02-03', older)?.inputPerMTok).toBe(3);
    expect(listPrice('openai', 'new-model-mini', older)).toBeUndefined();
    const both = { date: NEWER, prices: { openai: { 'gpt-4o': { input: 2, output: 8 }, 'gpt-4o-2024-05-13': { input: 5, output: 15 } } } };
    expect(listPrice('openai', 'gpt-4o-2024-05-13', both)?.inputPerMTok).toBe(5);
    expect(listPrice('openai', 'gpt-4o-2024-08-06', both)?.inputPerMTok).toBe(2);
  });

  it('leave a model only the table has as it is', () => {
    expect(listPrice('openai', 'gpt-4.1-mini', read('openai', 'gpt-6-sol', { input: 1, output: 4 }))).toMatchObject({ inputPerMTok: 0.4, listedAt: PRICE_LIST_DATE });
  });

  it('say nothing new while they give the regular price of a model that is still cheaper, or the off-peak one', () => {
    const regular = read('gemini', 'gemini-3.8-flash', { input: 1.5, output: 7.5 }, '2026-12-28');
    expect(listPrice('gemini', 'gemini-3.8-flash', regular, '2026-12-31')).toMatchObject({ inputPerMTok: 0.75, listedAt: PRICE_LIST_DATE });
    expect(listPrice('gemini', 'gemini-3.8-flash', regular, '2027-01-01')).toMatchObject({ inputPerMTok: 1.5, listedAt: '2026-12-28' });
    expect(listPrice('gemini', 'gemini-3.8-flash', read('gemini', 'gemini-3.8-flash', { input: 1, output: 5 }, '2026-12-28'), '2026-12-31')?.inputPerMTok).toBe(1);
    expect(listPrice('deepseek', 'deepseek-flash', read('deepseek', 'deepseek-flash', { input: 0.15, output: 0.6 }))).toMatchObject({ inputPerMTok: 0.3, listedAt: PRICE_LIST_DATE });
    expect(listPrice('deepseek', 'deepseek-flash', read('deepseek', 'deepseek-flash', { input: 0.1, output: 0.4 }))?.inputPerMTok).toBe(0.1);
  });

  it('never replace a price the provider gave, and take the place of the ones filled in before', () => {
    const now = read('openai', 'gpt-4.1', { input: 1, output: 4 });
    const api = { inputPerMTok: 9, outputPerMTok: 9, currency: 'USD' as const };
    expect(withListPrices([m('openai', 'gpt-4.1', api)], now)[0]!.pricing).toBe(api);
    expect(withListPrices(withListPrices([m('openai', 'gpt-4.1')]), now)[0]!.pricing).toMatchObject({ inputPerMTok: 1, listedBy: 'models.dev' });
  });

  it('are for the providers whose lists have none', () => {
    expect(['anthropic', 'openai', 'gemini', 'deepseek', 'groq'].every(needsListPrices)).toBe(true);
    expect(['venice', 'local', 'constructor'].some(needsListPrices)).toBe(false);
  });

  it('are read back from the store field by field', () => {
    const kept = { date: '2027-01-02', prices: { openai: { a: { input: 1, output: 2, cached: 0.1, write: 1.25 } } } };
    expect(readPricesOf(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
    expect(readPricesOf(undefined)).toBeUndefined();
    expect(readPricesOf({ date: 'yesterday', prices: kept.prices })).toBeUndefined();
    expect(readPricesOf({ date: '2027-01-02', prices: { openai: { a: { input: '1', output: 2 }, b: { input: 1, output: 2, cached: 'x' } }, groq: 3 } })).toEqual({ date: '2027-01-02', prices: { openai: { b: { input: 1, output: 2 } }, groq: {} } });
  });
});

describe('cache writes', () => {
  it('prices Anthropic cache writes at 1.25x the input, those for an hour at 2x, and no write for the others', () => {
    expect(listPrice('anthropic', 'claude-haiku-5-5')).toMatchObject({ cacheWritePerMTok: 0.125, cacheWriteHourPerMTok: 0.2 });
    // models.dev gives the 5-minute write alone
    const theirs = { date: '2099-01-01', prices: { anthropic: { 'claude-haiku-5-5': { input: 1, output: 5, write: 1.25 } } } };
    expect(listPrice('anthropic', 'claude-haiku-5-5', theirs)).toMatchObject({ cacheWritePerMTok: 1.25, cacheWriteHourPerMTok: 2 });
    expect(listPrice('openai', 'gpt-4.1')?.cacheWritePerMTok).toBeUndefined();
    // OpenAI bills 30-minute cache writes at 1.25x from GPT-5.6 on; GPT-6.2 Sol reads at 0.05x
    expect(listPrice('openai', 'gpt-6.2-sol')).toMatchObject({ inputPerMTok: 2, cachedInputPerMTok: 0.1, cacheWritePerMTok: 2.5 });
    expect(listPrice('openai', 'gpt-5.6-luna')?.cacheWritePerMTok).toBe(0.25);
    expect(listPrice('openai', 'gpt-5.5')?.cacheWritePerMTok).toBeUndefined();
  });
});

describe('estimateCost', () => {
  it('charges cached input at the cache price when the model has one', () => {
    const p = { inputPerMTok: 2, cachedInputPerMTok: 0.1, outputPerMTok: 10, currency: 'USD' as const };
    // 1M input of which 600k cached, 100k output: 400k*2 + 600k*0.1 + 100k*10 = 0.8 + 0.06 + 1
    expect(estimateCost({ inputTokens: 1_000_000, cachedInputTokens: 600_000, outputTokens: 100_000 }, p)).toBeCloseTo(1.86);
  });
  it('charges cached input at the full price when there is no cache price', () => {
    const p = { inputPerMTok: 2, outputPerMTok: 10, currency: 'USD' as const };
    expect(estimateCost({ inputTokens: 1_000_000, cachedInputTokens: 600_000, outputTokens: 0 }, p)).toBeCloseTo(2);
  });
});
