import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation, MessageRecord } from '../../../lib/db/schema';
import type { Fetched } from '../../../lib/fetcher/protocol';
import { missError } from '../../../lib/fetcher/miss';

// The fetch page itself (it asks the user, or fetches at once on a site not asked about again for an address that
// came from the conversation): a stand-in that answers as the test says
const fetchFromWeb = vi.fn();
vi.mock('../../../state/fetch-page', () => ({ fetchFromWeb: (...a: unknown[]) => fetchFromWeb(...a) }));
const { codeFetch, javascriptTool } = await import('./workdir');

const conv = { id: 'c1' } as Conversation;
const history = [{ id: 'm1', conversationId: 'c1', parentId: null, createdAt: 1, status: 'done', role: 'user', parts: [{ type: 'text', text: 'Use the data at https://data.example/items.json' }] }] as MessageRecord[];
const got = (url: string): Fetched => ({ name: 'x', mime: 'application/json', data: new TextEncoder().encode('[1]').buffer as ArrayBuffer, url, via: 'direct' });
const signal = new AbortController().signal;

beforeEach(() => {
  fetchFromWeb.mockReset();
});

describe('the fetch of code a model runs', () => {
  it('sends an address from the conversation through the fetch page as code fetches it, with nothing to warn about', async () => {
    fetchFromWeb.mockImplementation(async (url: string) => got(url));
    const r = await codeFetch(conv, history)('https://data.example/items.json', signal);
    expect(r).toEqual({ url: 'https://data.example/items.json', mime: 'application/json', data: got('').data });
    expect(fetchFromWeb).toHaveBeenCalledWith('https://data.example/items.json', 'code', signal, undefined);
  });

  it('sends an address the model put together with what it put together marked, so the fetch page always asks', async () => {
    fetchFromWeb.mockImplementation(async (url: string) => got(url));
    await codeFetch(conv, history)('https://data.example/items.json?page=2', signal);
    const check = fetchFromWeb.mock.calls[0][3];
    expect(check.composed.length).toBeGreaterThan(0);
  });

  it('rejects with why when the user declines, and refuses an address that is not https before asking', async () => {
    fetchFromWeb.mockImplementation(async () => {
      throw missError({ miss: 'declined' });
    });
    const fetch = codeFetch(conv, history);
    const why = (url: string) => fetch(url, signal).then(() => null, (e: Error & { english?: string }) => e.english ?? e.message);
    expect(await why('https://data.example/items.json')).toBe('Declined by the user.');
    expect(await why('http://data.example/items.json')).toBe('Only https addresses can be fetched (with no user name or password): http://data.example/items.json');
    expect(fetchFromWeb).toHaveBeenCalledTimes(1);
  });

  it('asks about one address at a time: the next waits until the one before is answered', async () => {
    const answers: (() => void)[] = [];
    fetchFromWeb.mockImplementation((url: string) => new Promise((resolve) => answers.push(() => resolve(got(url)))));
    const fetch = codeFetch(conv, history);
    const a = fetch('https://data.example/a', signal);
    const b = fetch('https://data.example/b', signal);
    await vi.waitFor(() => expect(fetchFromWeb).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 10));
    expect(fetchFromWeb).toHaveBeenCalledTimes(1);
    answers[0]();
    expect((await a).url).toBe('https://data.example/a');
    await vi.waitFor(() => expect(fetchFromWeb).toHaveBeenCalledTimes(2));
    answers[1]();
    expect((await b).url).toBe('https://data.example/b');
  });

  it('is given to run_javascript only with network from code on', () => {
    const ctx = { conv, history, messageId: 'm2', model: undefined } as unknown as Parameters<typeof javascriptTool>[0];
    expect(javascriptTool(ctx, { network: false }).description).toContain('with no network');
    expect(javascriptTool(ctx, { network: true }).description).toContain('fetch(url) makes GET requests');
  });
});
