import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { beginRun, endRun, onRunEnd, runs, stopAll, stopGeneration, whenIdle } from './runs';

afterEach(() => {
  for (const id of runs.value.keys()) endRun(id);
});

describe('runs per conversation', () => {
  it('marks a conversation as running while a run is going', () => {
    beginRun('a');
    beginRun('b');
    expect([...runs.value.keys()].sort()).toEqual(['a', 'b']);
    endRun('a');
    expect(runs.value.has('b')).toBe(true);
    expect(runs.value.has('a')).toBe(false);
  });

  it('is claimed at once: a second start of a conversation gets none until the first ends', () => {
    const first = beginRun('a');
    expect(first).not.toBeNull();
    expect(beginRun('a')).toBeNull();
    expect(runs.value.get('a')).toBe(first);
    endRun('a');
    expect(beginRun('a')).not.toBeNull();
  });

  it("stops a conversation's run, or all of them", () => {
    const a = beginRun('a');
    const b = beginRun('b');
    const c = beginRun('c');
    stopGeneration('a');
    expect([a?.signal.aborted, b?.signal.aborted, c?.signal.aborted]).toEqual([true, false, false]);
    stopGeneration('b');
    expect(b?.signal.aborted).toBe(true);
    expect(c?.signal.aborted).toBe(false);
    stopAll();
    expect(c?.signal.aborted).toBe(true);
  });

  it('goes from one run to the next with no moment between, and says whether the first was cut short', () => {
    const seen: [string, boolean][] = [];
    onRunEnd((id, cut) => {
      seen.push([id, cut]);
      if (seen.length === 1) beginRun(id);
    });
    const busy: boolean[] = [];
    beginRun('a');
    const watch = runs.subscribe((r) => void busy.push(r.has('a')));
    endRun('a');
    stopGeneration('a');
    endRun('a');
    beginRun('b');
    endRun('b', { status: 'error' });
    watch();
    onRunEnd(undefined);
    expect(busy).toEqual([true, true, false, false, false]);
    expect(seen).toEqual([['a', false], ['a', true], ['b', true]]);
  });

  it('is waited for to the end of the last of them: what goes on as one ends is waited for too', async () => {
    const order: string[] = [];
    onRunEnd((id) => void (order.push('ended') === 1 && beginRun(id)));
    beginRun('a');
    const idle = whenIdle('a').then(() => order.push('idle'));
    endRun('a');
    await Promise.resolve();
    endRun('a');
    await idle;
    onRunEnd(undefined);
    expect(order).toEqual(['ended', 'ended', 'idle']);
    await whenIdle('never ran');
  });
});
