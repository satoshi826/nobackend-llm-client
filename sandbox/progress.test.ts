import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { progress } from './progress';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('what a line printed, told while it runs', () => {
  it('is the last five lines, once for all that came in half a second, and not again while they stay the same', () => {
    const told: string[] = [];
    const p = progress((s) => told.push(s));
    for (let i = 0; i < 1000; i++) p.code(`frame ${i}\n`);
    expect(told).toEqual([]);
    vi.advanceTimersByTime(500);
    expect(told).toEqual(['frame 995\nframe 996\nframe 997\nframe 998\nframe 999']);
    p.code('\n');
    vi.advanceTimersByTime(5000);
    expect(told).toHaveLength(1);
    p.code('x'.repeat(100_000));
    vi.advanceTimersByTime(500);
    expect(told[1]).toBe('x'.repeat(2000));
  });

  it('shows what code printed once, before it ends and after, and what it printed into a pipe until the line prints', () => {
    const told: string[] = [];
    const p = progress((s) => told.push(s));
    p.line('start\n');
    p.code('step 1\nstep 2\n');
    vi.advanceTimersByTime(500);
    p.line('step 1\nstep 2\n');
    vi.advanceTimersByTime(500);
    expect(told).toEqual(['start\nstep 1\nstep 2']);
    p.code('piped\n');
    p.line('1 line\n');
    vi.advanceTimersByTime(500);
    expect(told[1]).toBe('start\nstep 1\nstep 2\n1 line');
  });

  it('leaves of a progress bar what a terminal shows', () => {
    const told: string[] = [];
    const p = progress((s) => told.push(s));
    p.code('Loading\n 10%\r 20%\r 30%\r');
    vi.advanceTimersByTime(500);
    expect(told).toEqual(['Loading\n 30%']);
  });
});
