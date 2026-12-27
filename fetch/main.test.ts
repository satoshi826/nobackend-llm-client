// @vitest-environment jsdom
// The fetch page asked to forget what it keeps, as all data is deleted: only by the app around it, which it answers
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FETCH_HELLO, FETCH_KEEPS, type FromFetcher } from '../src/lib/fetcher/protocol';
import { fakeStorage } from '../src/test-fakes';

const APP = 'https://app.example';
const told = vi.fn<(m: FromFetcher, origin: string, transfer: Transferable[]) => void>();
const parent = { postMessage: told };
const kept = () => Object.values(FETCH_KEEPS).map((k) => localStorage.getItem(k));

/** The page as the app's frame opens it, on an origin of its own */
async function open() {
  vi.resetModules();
  history.replaceState(null, '', `#view=clear&lang=en&app=${encodeURIComponent(APP)}`);
  document.body.innerHTML = '<div id="root"></div>';
  await import('./main');
}
const say = (origin: string, source: unknown) => {
  const e = new MessageEvent('message', { data: FETCH_HELLO, origin });
  Object.defineProperty(e, 'source', { value: source });
  dispatchEvent(e);
};
const answers = () => told.mock.calls.filter(([m]) => m.type === 'fetch-forgotten');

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
