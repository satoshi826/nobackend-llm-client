import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { awakeClock, type Clock } from './clock.js';

// The clock of the time limits, with the time of day run on past its timers for a suspension: in a suspended app no
// timer comes until it goes on.
let clock: Clock;
let later: number[];
beforeEach(() => {
  vi.useFakeTimers();
  later = [];
  clock = awakeClock(undefined, (ms) => later.push(ms));
});
afterEach(() => {
  clock.stop();
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});
const suspend = (ms: number) => vi.setSystemTime(Date.now() + ms);
const sum = () => later.reduce((n, ms) => n + ms, 0);

it('ends a wait at its time, and not one that was cancelled', () => {
  const ended = vi.fn();
  const cancelled = vi.fn();
  clock.after(1300, ended);
  clock.after(1300, cancelled)();
  vi.advanceTimersByTime(1299);
  expect(ended).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(ended).toHaveBeenCalledOnce();
  expect(clock.now()).toBe(1300);
  vi.advanceTimersByTime(5000);
  expect(ended).toHaveBeenCalledOnce();
  expect(cancelled).not.toHaveBeenCalled();
  expect(later).toEqual([]);
});

it('leaves out the time the app was suspended, tells of it, and still ends what waits', () => {
  const ended = vi.fn();
  clock.after(10_000, ended);
  vi.advanceTimersByTime(4000);
  suspend(60_000);
  // Before a tick came, too
  expect(clock.now()).toBe(5000);
  vi.advanceTimersByTime(4900);
  expect(ended).not.toHaveBeenCalled();
  expect(sum()).toBeGreaterThan(59_000);
  vi.advanceTimersByTime(1100);
  expect(ended).toHaveBeenCalledOnce();
});

it('stops its waits while held, by as many as held it, and goes on telling the time since its start', () => {
  const ended = vi.fn();
  clock.after(1000, ended);
  vi.advanceTimersByTime(250);
  clock.hold();
  clock.hold();
  vi.advanceTimersByTime(3000);
  clock.release();
  vi.advanceTimersByTime(3000);
  clock.release();
  expect(ended).not.toHaveBeenCalled();
  expect(clock.now()).toBe(6250);
  expect(sum()).toBe(6000);
  vi.advanceTimersByTime(700);
  expect(ended).not.toHaveBeenCalled();
  vi.advanceTimersByTime(500);
  expect(ended).toHaveBeenCalledOnce();
});

it('counts in full the time a busy page kept ticks made elsewhere waiting, and not a suspension among them', () => {
  let tick = (_t: number) => {};
  const at = Date.now();
  const own = awakeClock((t) => ((tick = t), () => {}));
  suspend(70_000);
  for (let t = 500; t <= 5000; t += 500) tick(at + t);
  tick(at + 65_500);
  for (let t = 66_000; t <= 70_000; t += 500) tick(at + t);
  expect(own.now()).toBe(5000 + 1000 + 4500);
  own.stop();
});
