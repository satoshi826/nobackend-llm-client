// Run by every test file before its tests (vite.config.ts, test.setupFiles).
// No test reaches the network: a request to any host but this machine fails, so a test that forgets to stand in for
// a provider fails at once instead of passing or failing with what the provider serves today. A test that replaces
// fetch with its own stand-in is not affected.
// Preact runs effects, and the cleanups of components taken off the page, after the next paint: on a timer in a test.
// What is still waiting when a file's tests end is run before its environment (a jsdom window) is torn down, so none
// of it runs later without a window, however and whenever a test took its components off.
import { options } from 'preact';
import { afterAll } from 'vitest';

const realFetch = globalThis.fetch;
const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);
globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost');
  if (!LOCAL.has(url.hostname)) return Promise.reject(new TypeError(`Tests do not reach the network: ${url.href}`));
  return realFetch(input, init);
};

const waiting = new Set<() => void>();
const run = (f: () => void) => waiting.delete(f) && f();

options.requestAnimationFrame = (f) => {
  waiting.add(f);
  setTimeout(() => run(f));
};

afterAll(() => waiting.forEach(run));
