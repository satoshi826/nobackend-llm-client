import { afterEach, expect, it, vi } from 'vitest';
import { AGAIN_MS, loadTwice } from './load-twice';

afterEach(() => vi.useRealTimers());

it('asks again after a moment for what did not come, once', async () => {
  vi.useFakeTimers();
  const load = vi.fn(() => Promise.resolve('part')).mockRejectedValueOnce(new Error('cut'));
  const got = loadTwice(load);
  await vi.advanceTimersByTimeAsync(AGAIN_MS - 1);
  expect(load).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(await got).toBe('part');

  const never = vi.fn(() => Promise.reject(new Error('offline')));
  const failed = expect(loadTwice(never)).rejects.toThrow('offline');
  await vi.advanceTimersByTimeAsync(AGAIN_MS);
  await failed;
  expect(never).toHaveBeenCalledTimes(2);
});
