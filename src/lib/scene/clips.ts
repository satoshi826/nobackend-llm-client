// Which of a scene's clips are shown: one, or all of them as one. A file has a clip for each thing that moves where
// Blender wrote it, and what moves there together is to be seen together. Small, for what shows a clip without
// animation.ts
import type { AnimationState, Clip, Shown, TrackTarget } from './model';

export const isObjectTarget = (t: TrackTarget): t is Extract<TrackTarget, { object: string }> => 'object' in t;

/** A name for a target, the same for the same target: tracks and keys are found by it */
export function targetKey(t: TrackTarget): string {
  if (isObjectTarget(t)) return `${t.object}:${t.path}`;
  if ('material' in t) return `${t.material}:${t.path}`;
  return 'camera' in t ? `camera:${t.camera}` : `sun:${t.sun}`;
}

/** Whether clips can be shown as one: there are several, and none moves what another does. `moved`: what each moves, by names */
export function playTogether(moved: readonly (readonly string[])[]): boolean {
  const each = moved.map((names) => new Set(names));
  return moved.length > 1 && new Set(moved.flat()).size === each.reduce((n, names) => n + names.size, 0);
}

export const areTogether = (clips: readonly Clip[]): boolean => playTogether(clips.map((c) => [...c.tracks.map((t) => targetKey(t.target)), ...c.others.map((o) => `${o.of}/${o.path}`)]));

/** What is shown before anything is chosen: all where they can be, else the first */
export const firstShown = (clips: readonly Clip[]): Shown => (areTogether(clips) ? 'all' : 0);

/** The clips of a model added to a scene: they play with the scene's own, unless one of several was chosen there */
export function withMore(a: AnimationState, more: readonly Clip[]): AnimationState {
  const clips = [...a.clips, ...more];
  return { ...a, clips, active: a.active === 'all' || a.clips.length < 2 ? firstShown(clips) : a.active };
}

const together = new WeakMap<readonly Clip[], Clip>();

/** The clip shown and edited: all as one last as long as the longest, the others standing at their ends */
export function activeClip({ clips, active }: AnimationState): Clip | undefined {
  if (active !== 'all') return clips[active];
  const one = together.get(clips) ?? { name: '', length: Math.max(0, ...clips.map((c) => c.length)), tracks: clips.flatMap((c) => c.tracks), others: clips.flatMap((c) => c.others) };
  together.set(clips, one);
  return one;
}
