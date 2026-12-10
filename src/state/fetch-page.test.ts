import { assert, describe, expect, it } from 'vitest';
import type { Fetched } from '../lib/fetcher/protocol';
import { fetchFromWeb, fetchRequest } from './fetch-page';
import { t as tm } from '../lib/fetcher/messages';
import { TranslatedError } from '../lib/i18n';

describe('fetching through the fetch page', () => {
  it('shows one request at a time and resolves with what the page returns', async () => {
    const p = fetchFromWeb('https://a.example/x', 'read');
    expect(fetchRequest.value).toMatchObject({ url: 'https://a.example/x', mode: 'read' });
    const got: Fetched = { name: 'x', mime: 'text/html', data: new ArrayBuffer(1), url: 'https://a.example/x', via: 'direct' };
    fetchRequest.value!.done(got);
    expect(await p).toBe(got);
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
    fetchRequest.value!.done({ miss: 'failed', failure: { kind: 'status', host: 'a.example', status: 404 } });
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
    const p = fetchFromWeb('https://a.example/x', 'save', ctrl.signal);
    expect(fetchRequest.value).not.toBeNull();
    ctrl.abort();
    await expect(p).rejects.toThrow(tm('miss.stopped'));
    expect(fetchRequest.value).toBeNull();
    await expect(fetchFromWeb('https://a.example/y', 'read', ctrl.signal)).rejects.toThrow(tm('miss.stopped'));
    expect(fetchRequest.value).toBeNull();
  });
});
