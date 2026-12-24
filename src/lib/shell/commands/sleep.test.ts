import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMANDS, makeShell, MemoryFs, sleepCommand } from '..';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** A line run with the clock run on until it ends: what it said, and the ms it took */
async function sh(line: string, o: Parameters<typeof sleepCommand>[0] = {}, stop = new AbortController()) {
  const shell = makeShell({ commands: [...COMMANDS, sleepCommand(o)], missing: () => undefined, limits: { stdout: 8000, stderr: 2000, buffer: 1 << 20 } });
  const from = Date.now();
  const r = shell.run(line, { fs: new MemoryFs({ '/w/a': '' }), cwd: '/w', env: {}, signal: stop.signal }).then((r) => ({ ...r, ms: Date.now() - from }));
  await vi.runAllTimersAsync();
  const { stdout, stderr, code, ms } = await r;
  return { out: new TextDecoder().decode(stdout), err: new TextDecoder().decode(stderr), code, ms };
}

describe('sleep', () => {
  it('waits for its times added up: seconds, fractions, and the suffixes s, m, h and d', async () => {
    for (const [times, seconds] of [['2', 2], ['.25', 0.25], ['1.5s 1m', 61.5], ['1h 0.5d', 46800], ['1e1', 10], ['0', 0]] as const) expect(await sh(`sleep ${times} && echo on`), times).toEqual({ out: 'on\n', err: '', code: 0, ms: seconds * 1000 });
  });

  it('refuses what is not a time, waiting for none of the others', async () => {
    expect(await sh('sleep 5 x 3w')).toEqual({ out: '', err: "sleep: invalid time interval 'x'\nsleep: invalid time interval '3w'\nTry 'sleep --help' for more information.\n", code: 1, ms: 0 });
    expect((await sh('sleep')).err).toMatch(/^sleep: missing operand\n/);
    expect((await sh('sleep -1')).err).toMatch(/^sleep: invalid option -- '1'\n/);
  });

  it('is timed by the clock', async () => {
    expect((await sh('time { sleep 61.25; sleep 1; }')).err).toBe('\nreal\t1m2.250s\nuser\t-\nsys\t-\n');
    expect((await sh("TIMEFORMAT='%R %1R %1lR %9lR'; time sleep 62.25; time -p sleep 62.25")).err).toBe('62.250 62.2 1m2.2s 1m2.250s\nreal 62.25\nuser -\nsys -\n');
  });

  it('refuses at once a wait longer than the line may still run, and ends when the line is stopped', async () => {
    const ends = () => ({ ends: Date.now() + 10_000 });
    expect(await sh('sleep 4; sleep 7; echo on', ends())).toEqual({ out: 'on\n', err: 'sleep: 7 s is longer than the line may still run (6.0 s)\n', code: 0, ms: 4000 });
    expect((await sh('sleep infinity', ends())).code).toBe(1);
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 1500);
    expect(await sh('echo a; sleep 60; echo b', {}, stop)).toEqual({ out: 'a\n', err: '', code: 143, ms: 1500 });
  });
});
