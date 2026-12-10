// How the chat's body moves as conversations are chosen: out on the press, in when what was chosen shows, and no motion
// for what changes at once or what a screen opened anew shows
import { describe, expect, it } from 'vitest';
import { firstMotion, nextMotion, type MotionState } from './switch-motion';

/** Steps of [stale, shown] from a screen first drawn with the first; the motion after each */
function run(...steps: [stale: boolean, shown: string | null][]) {
  const [first, ...rest] = steps;
  let state: MotionState = firstMotion(...first!);
  const out = [state.motion];
  for (const [stale, shown] of rest) {
    state = nextMotion(state, stale, shown);
    out.push(state.motion);
  }
  return out;
}

describe('switch motion', () => {
  it('goes out on the press and in when the chosen conversation shows', () => {
    expect(run([false, 'a'], [true, 'a'], [false, 'b'])).toEqual([null, 'out', 'in']);
  });

  it('goes out from a new chat too', () => {
    expect(run([false, null], [true, null], [false, 'b'])).toEqual([null, 'out', 'in']);
  });

  it('comes back in when the one shown is chosen again before the other is read', () => {
    expect(run([false, 'a'], [true, 'a'], [false, 'a'])).toEqual([null, 'out', 'in']);
  });

  it('stays out while one choice follows another, and comes in once', () => {
    // a shown, b chosen, then c: what is shown is still a's
    expect(run([false, 'a'], [true, 'a'], [true, 'a'], [false, 'c'])).toEqual([null, 'out', 'out', 'in']);
  });

  it('keeps in while the same conversation goes on (a new message does not move it again)', () => {
    expect(run([false, 'a'], [true, 'a'], [false, 'b'], [false, 'b'])).toEqual([null, 'out', 'in', 'in']);
  });

  it('goes out again from in', () => {
    expect(run([false, 'a'], [true, 'a'], [false, 'b'], [true, 'b'], [false, 'c'])).toEqual([null, 'out', 'in', 'out', 'in']);
  });

  it('does not move for what changes at once: a new chat, a first message saved', () => {
    expect(run([false, 'a'], [false, null])).toEqual([null, null]);
    expect(run([false, null], [false, 'new'])).toEqual([null, null]);
    // After a switch: the new chat that follows does not come in
    expect(run([false, 'a'], [true, 'a'], [false, 'b'], [false, null])).toEqual([null, 'out', 'in', null]);
  });

  it('does not move what a screen opened anew shows (a reload, back from the Files tab)', () => {
    expect(run([false, 'a'])).toEqual([null]);
  });

  it('hides what a screen opened while another is read would show, and brings the chosen one without motion', () => {
    expect(run([true, 'a'], [false, 'b'])).toEqual(['hidden', null]);
    expect(run([true, 'a'], [true, 'a'], [false, 'c'])).toEqual(['hidden', 'hidden', null]);
  });
});
