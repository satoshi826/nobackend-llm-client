// Run by every test file before its tests (vite.config.ts, test.setupFiles).
// Preact runs effects, and the cleanups of components taken off the page, after the next paint: on a timer in a test.
// What is still waiting when a file's tests end is run before its environment (a jsdom window) is torn down, so none
// of it runs later without a window, however and whenever a test took its components off.
import { options } from 'preact';
import { afterAll } from 'vitest';

const waiting = new Set<() => void>();
const run = (f: () => void) => waiting.delete(f) && f();

options.requestAnimationFrame = (f) => {
  waiting.add(f);
  setTimeout(() => run(f));
};

afterAll(() => waiting.forEach(run));
