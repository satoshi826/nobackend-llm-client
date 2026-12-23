import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readPricesOf } from './prices';
import { fetchPrices } from './read-prices.on-use';

const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
beforeEach(() => {
  fetch.mockReset();
  vi.stubGlobal('fetch', fetch);
});
afterEach(() => vi.unstubAllGlobals());

const read = async () => readPricesOf({ date: '2027-02-03', prices: await fetchPrices() });

const answer = (openai: unknown, others: Record<string, unknown> = {}) => fetch.mockResolvedValue(Response.json({ openai: { id: 'openai', models: openai }, ...others }));

describe('reading models.dev', () => {
  it('asks for the one list, with nothing of the user', async () => {
    answer({ a: { cost: { input: 1, output: 2 } } });
    await fetchPrices();
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://models.dev/api.json');
    expect(init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
    expect(init.headers).toBeUndefined();
    expect(init.method).toBeUndefined();
  });

  it('takes the prices of the five providers and nothing else', async () => {
    answer(
      { 'gpt-x': { id: 'gpt-x', name: 'GPT X', cost: { input: 2, output: 10, cache_read: 0.2, cache_write: 2.5, tiers: [{ input: 4 }] } }, 'no-price': { id: 'no-price' } },
      { google: { models: { 'gemini-x': { cost: { input: 1, output: 5 } } } }, venice: { models: { v: { cost: { input: 1, output: 1 } } } } }
    );
    expect(await read()).toEqual({
      date: '2027-02-03',
      prices: { anthropic: {}, openai: { 'gpt-x': { input: 2, output: 10, cached: 0.2, write: 2.5 } }, gemini: { 'gemini-x': { input: 1, output: 5 } }, deepseek: {}, groq: {} }
    });
  });

  it('drops an odd value: a model without a sound price, and a cache price that is not one', async () => {
    answer({
      negative: { cost: { input: -1, output: 2 } },
      absurd: { cost: { input: 1, output: 1e9 } },
      text: { cost: { input: '1', output: 2 } },
      half: { cost: { input: 1 } },
      list: { cost: [1, 2] },
      nothing: null,
      free: { cost: { input: 0, output: 0 } },
      cache: { cost: { input: 1, output: 2, cache_read: -0.1, cache_write: null } }
    });
    expect((await read())?.prices.openai).toEqual({ free: { input: 0, output: 0 }, cache: { input: 1, output: 2 } });
  });

  it('fails when it cannot be read, and is no list when it holds none of these prices', async () => {
    fetch.mockResolvedValueOnce(new Response('down', { status: 503 }));
    await expect(fetchPrices()).rejects.toThrow('503');
    fetch.mockResolvedValueOnce(new Response('<html>'));
    await expect(fetchPrices()).rejects.toThrow();
    fetch.mockResolvedValueOnce(Response.json({ data: [] }));
    expect(await read()).toBeUndefined();
    fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(fetchPrices()).rejects.toThrow('Failed to fetch');
  });
});
