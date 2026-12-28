// @vitest-environment jsdom
// The fetch page: asked to forget what it keeps, as all data is deleted, only by the app around it, which it answers;
// and what it keeps and passes on of a fetch that needs no question
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FETCH_HELLO, FETCH_KEEPS, MAX_FETCH_BYTES, type FromFetcher } from '../src/lib/fetcher/protocol';
import { fakeStorage } from '../src/test-fakes';

const APP = 'https://app.example';
const told = vi.fn<(m: FromFetcher, origin: string, transfer: Transferable[]) => void>();
const parent = { postMessage: told };
const kept = () => Object.values(FETCH_KEEPS).map((k) => localStorage.getItem(k));

/** The page as the app's frame opens it, on an origin of its own */
async function open(what = 'view=clear') {
  vi.resetModules();
  history.replaceState(null, '', `#${what}&lang=en&app=${encodeURIComponent(APP)}`);
  document.body.innerHTML = '<div id="root"></div>';
  await import('./main');
}
const say = (origin: string, source: unknown) => {
  const e = new MessageEvent('message', { data: FETCH_HELLO, origin });
  Object.defineProperty(e, 'source', { value: source });
  dispatchEvent(e);
};
const answers = () => told.mock.calls.filter(([m]) => m.type === 'fetch-forgotten');

/** A site's answer, as the browser gives it */
const page = (body: BodyInit, type: string) => new Response(body, { headers: { 'Content-Type': type } });
/** The page asked to read an address, from a site that is not asked about; what it told the app at the end */
async function read(url: string, answer: (url: string) => Response) {
  vi.stubGlobal('fetch', vi.fn(async (u: URL | string) => answer(String(u))));
  await open(`mode=read&url=${encodeURIComponent(url)}`);
  say(APP, parent);
  return vi.waitFor(() => {
    const end = told.mock.calls.map(([m]) => m).find((m) => m.type === 'fetch-result' || m.type === 'fetch-failed');
    if (!end) throw new Error('Nothing told yet');
    return end;
  });
}

beforeEach(() => {
  vi.stubEnv('VITE_APP_ORIGIN', APP);
  vi.stubGlobal('localStorage', fakeStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} });
  vi.stubGlobal('parent', parent);
  for (const k of Object.values(FETCH_KEEPS)) localStorage.setItem(k, 'kept');
  told.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('forgets its key and sites, and tells the app once they are gone', async () => {
  await open();
  say(APP, parent);
  expect(kept()).toEqual([null, null]);
  expect(answers()).toEqual([[{ type: 'fetch-forgotten' }, APP, []]]);
});

it('forgets nothing for any other site, nor before the app has said who it is', async () => {
  await open();
  say('https://other.example', parent);
  say(APP, window);
  expect(kept()).toEqual(['kept', 'kept']);
  expect(answers()).toEqual([]);
});

it('does not say that they are gone where the browser refuses', async () => {
  await open();
  vi.spyOn(localStorage, 'removeItem').mockImplementation(() => {
    throw new DOMException('refused', 'SecurityError');
  });
  say(APP, parent);
  expect(answers()).toEqual([]);
});

it('keeps no site of its own accord, where the user chose every site', async () => {
  localStorage.setItem(FETCH_KEEPS.allowed, JSON.stringify({ read: ['*'], save: [], page: [] }));
  const got = await read('https://other.example/a.txt', () => page('text', 'text/plain'));
  expect(got).toMatchObject({ type: 'fetch-result', asked: false });
  expect(JSON.parse(localStorage.getItem(FETCH_KEEPS.allowed) ?? '')).toEqual({ read: ['*'], save: [], page: [] });
});

it('passes on no more than its limit from Jina Reader either', async () => {
  localStorage.setItem(FETCH_KEEPS.allowed, JSON.stringify({ read: ['*'], save: [], page: [] }));
  const large = JSON.stringify({ data: { content: 'x'.repeat(MAX_FETCH_BYTES + 1) } });
  const got = await read('https://other.example/', (u) => (u.startsWith('https://r.jina.ai/') ? page(large, 'application/json') : page('<p>short</p>', 'text/html')));
  expect(got).toMatchObject({ type: 'fetch-result', via: 'direct' });
});
