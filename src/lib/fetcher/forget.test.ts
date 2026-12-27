// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FETCH_HELLO } from './protocol';

const ORIGIN = 'https://fetch.example';
vi.mock('./config', async (original) => ({ ...(await original<typeof import('./config')>()), FETCH_ORIGIN: ORIGIN, FETCH_URL: `${ORIGIN}/` }));

/** The frame the app opened, once its page has loaded; what the app told it */
async function loaded() {
  const frame = await vi.waitFor(() => {
    const el = document.querySelector('iframe');
    if (!el?.contentWindow) throw new Error('No frame');
    return { el, page: el.contentWindow };
  });
  const hello = vi.spyOn(frame.page, 'postMessage').mockImplementation(() => {});
  frame.el.dispatchEvent(new Event('load'));
  expect(hello).toHaveBeenCalledWith(FETCH_HELLO, ORIGIN);
  return frame.page;
}
const say = (data: unknown, origin: string, source: Window) => dispatchEvent(new MessageEvent('message', { data, origin, source }));

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
afterEach(() => void vi.useRealTimers());

it('asks the fetch page to forget what it keeps, and takes the answer from it alone', async () => {
  const { forgetOnFetchPage } = await import('./forget');
  let done = false;
  const asked = forgetOnFetchPage().then(() => (done = true));
  const page = await loaded();
  say({ type: 'fetch-forgotten' }, 'https://other.example', page);
  say({ type: 'fetch-forgotten' }, ORIGIN, window);
  say({ type: 'fetch-close' }, ORIGIN, page);
  await Promise.resolve();
  expect(done).toBe(false);
  say({ type: 'fetch-forgotten' }, ORIGIN, page);
  await asked;
  expect(document.querySelector('iframe')).toBeNull();
});

it('fails after 3 seconds without an answer', async () => {
  const { forgetOnFetchPage } = await import('./forget');
  const asked = expect(forgetOnFetchPage()).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(3000);
  await asked;
  expect(document.querySelector('iframe')).toBeNull();
});
