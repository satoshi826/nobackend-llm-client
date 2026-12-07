// How the conversation's messages move as another conversation is chosen (docs/design-system.md §3.5 `switch`): on the
// press, what is shown goes out; what takes its place comes in as soon as it is there, cutting the out short. Nothing
// waits for the motion. A new chat, a first message saved, a new message, and a screen opened anew (a reload, back from
// the Files tab) do not move.
import { useRef } from 'preact/hooks';

/**
 * out: what is shown is another conversation's, the one chosen being read. in: what shows came after an out (the one
 * chosen, or the one shown chosen again). hidden: this screen opened while another conversation's messages were still
 * held: they are not shown at all. null: no motion
 */
export type SwitchMotion = 'out' | 'in' | 'hidden' | null;

export interface MotionState {
  motion: SwitchMotion;
  /** What is shown is not the open conversation's */
  stale: boolean;
  /** The conversation whose messages are shown */
  shown: string | null;
}

export const firstMotion = (stale: boolean, shown: string | null): MotionState => ({ motion: stale ? 'hidden' : null, stale, shown });

/** The motion after a change of what is open (stale) or shown */
export function nextMotion(prev: MotionState, stale: boolean, shown: string | null): MotionState {
  if (stale === prev.stale && shown === prev.shown) return prev;
  let motion: SwitchMotion;
  // Another chosen: what is shown goes, unless it was never shown
  if (stale) motion = prev.motion === 'hidden' ? 'hidden' : 'out';
  // What was chosen shows (or the one shown was chosen again): in, after an out
  else if (prev.stale) motion = prev.motion === 'out' ? 'in' : null;
  // Another shown at once (a new chat, a first message saved): no motion
  else motion = null;
  return { motion, stale, shown };
}

/** The motion of the chat's body, from what is open (stale) and shown, followed from when the screen was drawn */
export function useSwitchMotion(stale: boolean, shown: string | null): SwitchMotion {
  const state = useRef<MotionState | null>(null);
  state.current = state.current ? nextMotion(state.current, stale, shown) : firstMotion(stale, shown);
  return state.current.motion;
}
