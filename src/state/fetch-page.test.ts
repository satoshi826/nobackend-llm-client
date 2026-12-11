import 'fake-indexeddb/auto';
import { afterEach, assert, describe, expect, it, vi } from 'vitest';
import type { Fetched } from '../lib/fetcher/protocol';
import { fetchForPage, fetchFromWeb, fetchRequest, pageFetcherAnswer, pageFetcherReady } from './fetch-page';
import { t as tm } from '../lib/fetcher/messages';
import { TranslatedError } from '../lib/i18n';
import * as repo from '../lib/db/repo';

const file: Fetched = { name: 'x', mime: 'text/html', data: new ArrayBuffer(3), url: 'https://a.example/y', via: 'direct' };
/** The log once it holds n entries */
const logged = async (n: number) => {
  return vi.waitFor(async () => {
    const log = await repo.listFetchLog();
    expect(log).toHaveLength(n);
    return log;
  });
};

afterEach(async () => {
  vi.restoreAllMocks();
  await repo.clearFetchLog();
});

describe('fetching through the fetch page', () => {
  it('shows one request at a time and resolves with what the page returns', async () => {
    const p = fetchFromWeb('https://a.example/x', 'read');
    expect(fetchRequest.value).toMatchObject({ url: 'https://a.example/x', mode: 'read' });
    fetchRequest.value!.done({ ...file, asked: true });
    expect(await p).toMatchObject(file);
    expect(fetchRequest.value).toBeNull();
  });

  it('cancels a request that is still open when a new one starts', async () => {
    const first = fetchFromWeb('https://a.example/1', 'read');
    const second = fetchFromWeb('https://a.example/2', 'save');
    await expect(first).rejects.toThrow(tm('miss.declined'));
    expect(fetchRequest.value?.url).toBe('https://a.example/2');
    fetchRequest.value!.done({ miss: 'declined' });
    await expect(second).rejects.toThrow(tm('miss.declined'));
  });

  it('tells a failure apart from a refusal, for the card in the UI language and for the model in English', async () => {
    const p = fetchFromWeb('https://a.example/x', 'save');
    fetchRequest.value!.done({ miss: 'failed', asked: true, failure: { kind: 'status', host: 'a.example', status: 404 } });
    const e = await p.catch((x: unknown) => x);
    assert(e instanceof TranslatedError);
    expect(e.message).toBe(tm('miss.status', { host: 'a.example', status: '404' }));
    expect(e.english).toBe('HTTP 404 from a.example.');
    const q = fetchFromWeb('https://a.example/y', 'save');
    fetchRequest.value!.done({ miss: 'declined' });
    const declined = await q.catch((x: unknown) => x);
    assert(declined instanceof TranslatedError);
    expect(declined.english).toBe('Declined by the user.');
  });

  it('closes the page and says it stopped when the reply is stopped', async () => {
    const ctrl = new AbortController();
    const p = fetchFromWeb('https://a.example/x', 'save', { signal: ctrl.signal });
    expect(fetchRequest.value).not.toBeNull();
    ctrl.abort();
    await expect(p).rejects.toThrow(tm('miss.stopped'));
    expect(fetchRequest.value).toBeNull();
    await expect(fetchFromWeb('https://a.example/y', 'read', { signal: ctrl.signal })).rejects.toThrow(tm('miss.stopped'));
    expect(fetchRequest.value).toBeNull();
  });
});

describe('the log of fetches', () => {
  it('logs each answer of the fetch page with its conversation, newest first', async () => {
    vi.spyOn(Date, 'now').mockReturnValueOnce(1000).mockReturnValueOnce(2000);
    const p = fetchFromWeb('https://a.example/x', 'read', { conversationId: 'c1' });
    fetchRequest.value!.done({ ...file, asked: false });
    await p;
    const q = fetchFromWeb('https://a.example/z', 'save');
    fetchRequest.value!.done({ miss: 'failed', asked: true, failure: { kind: 'status', host: 'a.example', status: 404 } });
    await q.catch(() => {});
    const log = await logged(2);
    expect(log.map((e) => [e.url, e.kind, e.conversationId, e.outcome])).toEqual([
      ['https://a.example/z', 'save', undefined, { kind: 'failed', asked: true, reason: tm('miss.status', { host: 'a.example', status: '404' }) }],
      ['https://a.example/x', 'read', 'c1', { kind: 'fetched', asked: false, finalUrl: 'https://a.example/y', bytes: 3 }]
    ]);
  });

  it('logs the requests of pages and code in the sandbox, as the fetch page answers them', async () => {
    const sent: string[] = [];
    pageFetcherReady((m) => m.type === 'page-get' && sent.push(m.id));
    const ok = fetchForPage('https://a.example/x', undefined, 'c1');
    const no = fetchForPage('https://b.example/', undefined, 'c1');
    const [a = '', b = ''] = sent;
    pageFetcherAnswer({ type: 'page-result', id: a, asked: true, ...file });
    pageFetcherAnswer({ type: 'page-declined', id: b });
    expect(await ok).toEqual(file);
    expect(await no).toEqual({ error: tm('miss.declined') });
    const log = await logged(2);
    expect(log.map((e) => [e.url, e.kind, e.outcome.kind])).toEqual(
      expect.arrayContaining([
        ['https://a.example/x', 'page', 'fetched'],
        ['https://b.example/', 'page', 'declined']
      ])
    );
  });
});
