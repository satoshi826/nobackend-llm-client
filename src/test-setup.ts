// Run by every test file before its tests (vite.config.ts, test.setupFiles).
// No test reaches the network: a request to any host but this machine fails, so a test that forgets to stand in for
// a provider fails at once instead of passing or failing with what the provider serves today. A test that replaces
// fetch with its own stand-in is not affected.
// No test reads a file of the repository by its path: `npm run test:changed` chooses the test files by what they import,
// so a file is read with an import (?raw, or import.meta.glob for a folder). Not held to it: node_modules and
// package.json, whose change runs every test (vite.config.ts), and tmp/.
// vi.waitFor waits WAIT_MS where a test does not say, not Vitest's second, which a busy machine takes for what is quick.
// Preact runs effects, and the cleanups of components taken off the page, after the next paint: on a timer in a test.
// What is still waiting when a file's tests end is run before its environment (a jsdom window) is torn down, so none
// of it runs later without a window, however and whenever a test took its components off.
import fs from 'node:fs';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { options } from 'preact';
import { afterAll, vi } from 'vitest';

const realFetch = globalThis.fetch;
const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);
globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost');
  if (!LOCAL.has(url.hostname)) return Promise.reject(new TypeError(`Tests do not reach the network: ${url.href}`));
  return realFetch(input, init);
};

const FREE = /^(\.\.|\/|node_modules\/|tmp\/|package\.json$)/;
/** f, refusing a path of the repository's asked for by its code (not by a package, as Vitest reads sources for its reports) */
const guarded = <F extends (path: string, ...rest: never[]) => unknown>(f: F): F =>
  new Proxy(f, {
    apply(target, self, args: Parameters<F>) {
      const path: unknown = args[0];
      const file = typeof path === 'string' ? path : path instanceof URL ? fileURLToPath(path) : undefined;
      const caller = new Error().stack?.split('\n')[2] ?? '';
      if (file !== undefined && !FREE.test(relative(process.cwd(), resolve(file))) && !caller.includes('/node_modules/') && !caller.includes('node:'))
        throw new Error(`A test reads ${file} by its path: import it (?raw, import.meta.glob), so that npm run test:changed sees that it is used`);
      return Reflect.apply(target, self, args);
    }
  });
for (const [of, names] of [[fs, ['readFileSync', 'readdirSync', 'createReadStream', 'openSync']], [promises, ['readFile', 'readdir', 'open']]] as const)
  for (const name of names) Reflect.set(of, name, guarded(Reflect.get(of, name)));
syncBuiltinESMExports();

const WAIT_MS = 20_000;
const { waitFor } = vi;
vi.waitFor = (f, o) => waitFor(f, typeof o === 'number' ? o : { timeout: WAIT_MS, ...o });

const waiting = new Set<() => void>();
const run = (f: () => void) => waiting.delete(f) && f();

options.requestAnimationFrame = (f) => {
  waiting.add(f);
  setTimeout(() => run(f));
};

afterAll(() => waiting.forEach(run));
