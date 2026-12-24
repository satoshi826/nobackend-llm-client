import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fake } from '../src/test-fakes';
import type { CommandContext, Sink } from '../src/lib/shell/types';
import { PACKAGES_MS, runInPython, START_MS, type PythonHost } from './python-command';
import type { PyRun } from './python-run';

/** A line running python3 in a worker that only says what `says` has it say, each after its ms; what it said in the end, once it has */
function line(says: [ms: number, message: unknown][]) {
  let err = '';
  const host = fake<PythonHost>({
    pyodide: async () => fake({}),
    start(_files, port) {
      for (const [ms, m] of says) setTimeout(() => {
        port.postMessage(m);
      }, ms);
      return { stop: () => port.close(), failed: new Promise(() => {}) };
    },
    hold: async () => undefined,
    release() {},
    printed() {}
  });
  const out = fake<Sink>({ write: async (s: string | Uint8Array) => void (err += String(s)) });
  const ctx = fake<CommandContext>({ argv: ['python3'], signal: new AbortController().signal, stdout: out, stderr: out });
  const ended = runInPython(ctx, host, fake<PyRun>({}));
  return { ended, said: () => err };
}
/** Time goes by, messages going across the ports */
async function pass(ms: number) {
  for (let at = 0; at < ms; at += 500) {
    await vi.advanceTimersByTimeAsync(500);
    await new Promise((r) => setImmediate(r));
  }
}

describe('how long Python may take to start and to load packages', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] }));
  afterEach(() => void vi.useRealTimers());

  it('does not count the time the browser had the app suspended', async () => {
    const failed = { failed: 'python3: as the worker says' };
    const r = line([[2000, { started: true }], [2500, { packages: ['numpy'] }], [6000, failed]]);
    await pass(1000);
    vi.setSystemTime(Date.now() + START_MS + 5000);
    await pass(2000);
    vi.setSystemTime(Date.now() + PACKAGES_MS + 5000);
    await pass(4000);
    await r.ended;
    expect(r.said()).toContain('as the worker says');
  });

  it('ends one that hangs, at each', async () => {
    const start = line([]);
    await pass(START_MS + 500);
    await start.ended;
    expect(start.said()).toContain('Python did not start within 60 s');
    const packages = line([[500, { started: true }], [1000, { packages: ['numpy'] }]]);
    await pass(START_MS);
    expect(packages.said()).toBe('');
    await pass(PACKAGES_MS - START_MS + 2000);
    await packages.ended;
    expect(packages.said()).toContain("Pyodide's packages (numpy) did not load within 90 s");
  });
});
