import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { followLine, runningLines } from './running-lines';

beforeEach(() => vi.useFakeTimers({ now: 1000 }));
afterEach(() => vi.useRealTimers());

it('shows a line only once it has run for three seconds, and then what it printed last until another line runs', () => {
  const short = followLine('short');
  short.printed('a');
  vi.advanceTimersByTime(2900);
  short.end();
  vi.advanceTimersByTime(5000);
  expect(runningLines.value).toEqual({});

  const since = Date.now();
  const long = followLine('long');
  long.printed('a');
  expect(runningLines.value).toEqual({});
  vi.advanceTimersByTime(3000);
  expect(runningLines.value).toEqual({ long: { since, printed: 'a' } });
  const other = followLine('other');
  long.printed('b');
  vi.advanceTimersByTime(3000);
  long.end();
  expect(runningLines.value).toEqual({ long: { since, printed: 'b' }, other: { since: since + 3000, printed: '' } });
  // The same call's next line (its plan's was one) begins anew
  const again = followLine('long');
  expect(Object.keys(runningLines.value)).toEqual(['other']);
  again.end();
  other.end();
});
