// The Service Worker's fetch handler, run on its own: what it answers, and what it leaves to the browser
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import source from './sw.js?raw';

type Handler = (e: { request: Request | Record<string, unknown>; respondWith(r: unknown): void }) => void;

/** The handler for requests of the worker of an app at https://app.example/ */
function fetchHandler(): Handler {
  const handlers: Record<string, Handler> = {};
  const self = {
    registration: { scope: 'https://app.example/' },
    location: new URL('https://app.example/sw.js'),
    __PAGES__: ['/', '/vault/'],
    addEventListener: (type: string, h: Handler) => (handlers[type] = h)
  };
  const caches = { open: async () => ({ put: async () => {} }), match: async () => undefined };
  runInNewContext(source, { self, caches, URL, Response, fetch: async () => new Response('') });
  return handlers.fetch!;
}

it('answers for the app’s own pages and files only: not for another origin, a request that sends, one that asks not to be stored, or the fetch page and the sandbox', () => {
  const handler = fetchHandler();
  const taken = (url: string, o: Record<string, unknown> = {}) => {
    const respondWith = vi.fn((r: Promise<unknown>) => void Promise.resolve(r).catch(() => {}));
    handler({ request: { url, method: 'GET', mode: 'cors', cache: 'default', ...o }, respondWith });
    return respondWith.mock.calls.length > 0;
  };
  const page = { mode: 'navigate' };
  expect([taken('https://app.example/', page), taken('https://app.example/vault/?view=keys', page), taken('https://app.example/assets/a-1.js')]).toEqual([true, true, true]);
  expect(taken('https://api.venice.ai/api/v1/models')).toBe(false);
  expect(taken('https://api.venice.ai/assets/a-1.js')).toBe(false);
  expect(taken('https://app.example/assets/a-1.js', { method: 'POST' })).toBe(false);
  expect(taken('https://app.example/assets/a-1.js', { cache: 'no-store' })).toBe(false);
  expect(taken('https://app.example/fetch/', page)).toBe(false);
  expect(taken('https://app.example/sandbox/', page)).toBe(false);
});
