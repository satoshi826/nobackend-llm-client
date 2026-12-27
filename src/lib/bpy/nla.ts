// The NLA tracks of something animated: strips that each run an action, in tracks one above the other
import { sampler } from './fcurve';
import { mulQuat, normalizeQuat, type Quat } from './math';
import { BpyError, numbered, type Action, type ActionSlot, type Animated, type Animation, type NlaStrip, type NlaTrack } from './scene';

export const EXTRAPOLATIONS = ['NOTHING', 'HOLD', 'HOLD_FORWARD'] as const;

export const tracksOf = (o: Animated): NlaTrack[] => o.animation?.tracks ?? [];
export const stripEnd = (s: NlaStrip): number => s.start + (s.to - s.from) * s.scale * s.repeat;
export const slotOfStrip = (s: NlaStrip): ActionSlot | undefined => s.action?.slots.find((x) => x.handle === s.slot);

/** The tracks that play: the one that plays alone, else those that are not muted */
export function playing({ tracks = [], aside }: Animation): { alone: boolean; tracks: NlaTrack[] } {
  if (aside) return { alone: false, tracks: [] };
  const solo = tracks.filter((t) => t.solo);
  return { alone: solo.length > 0, tracks: solo.length ? solo : tracks.filter((t) => !t.mute) };
}

/** The frame of the action a strip shows at a frame of the scene */
function inAction({ start, from, to, scale, repeat, reverse, time }: NlaStrip, frame: number): number {
  if (time?.used) return time.curve ? sampler(time.curve)(frame) : 0;
  const length = to - from;
  const into = Math.max(0, (frame - start) / scale);
  const at = into >= length * repeat ? (length * repeat) % length || length : into % length;
  return reverse ? to - at : from + at;
}
/** How much of a strip there is at a frame */
function shareOf(s: NlaStrip, frame: number): number {
  // Where it is keyed, coming in and going out do not count
  if (s.influence?.used) return s.influence.curve ? sampler(s.influence.curve)(frame) : 0;
  const [into, left] = [frame - s.start, stripEnd(s) - frame];
  if (s.blendIn && into <= s.blendIn) return Math.max(0, into / s.blendIn);
  if (s.blendOut && left <= s.blendOut) return Math.max(0, left / s.blendOut);
  return 1;
}
/** The strip of a track that gives the values at a frame, and the frame of its action; none where a track gives nothing */
export function stripAt(track: NlaTrack, frame: number): { strip: NlaStrip; frame: number; share: number } | undefined {
  const strips = track.strips.filter((s) => !s.mute).sort((a, b) => a.start - b.start);
  const before = strips.findLast((s) => s.start <= frame);
  const strip = before ?? strips[0];
  const shows = before ? frame <= stripEnd(before) || before.extrapolation !== 'NOTHING' : strip?.extrapolation === 'HOLD';
  return strip && shows ? { strip, frame: inAction(strip, frame), share: shareOf(strip, frame) } : undefined;
}

/** What a property is without anything that moves it */
export const stillOf = (prop: string, index: number): number => (prop === 'scale' || (prop === 'rotation_quaternion' && index === 0) || (prop === 'rotation_axis_angle' && index === 2) ? 1 : 0);

/** Puts what a strip or the action gives of a property over what is under it: of the numbers it has, by its way of blending, in part */
export function over(prop: string, under: number[], own: (number | undefined)[], how: NonNullable<NlaStrip['blend']>, share: number): number[] {
  if (how === 'COMBINE' && prop === 'rotation_quaternion') {
    const [w = 1, x = 0, y = 0, z = 0] = own.map((v, i) => v ?? stillOf(prop, i));
    return mulQuat(normalizeQuat(quat(under)), turnedIn(normalizeQuat([w, x, y, z]), share));
  }
  return under.map((was, i) => {
    const v = own[i];
    const still = stillOf(prop, i);
    if (v === undefined) return was;
    switch (how) {
      case 'ADD': return was + v * share;
      case 'SUBTRACT': return was - v * share;
      case 'MULTIPLY': return was + (was * v - was) * share;
      case 'COMBINE': return prop === 'scale' ? was * Math.abs(v) ** share : was + (v - still) * share;
      case 'REPLACE': return was + (v - was) * share;
    }
  });
}
const quat = ([w = 1, x = 0, y = 0, z = 0]: number[]): Quat => [w, x, y, z];
/** A part of a turn */
function turnedIn([w, x, y, z]: Quat, share: number): Quat {
  const half = Math.acos(Math.min(1, Math.max(-1, w)));
  const by = half ? Math.sin(half * share) / Math.sin(half) : 0;
  return [Math.cos(half * share), x * by, y * by, z * by];
}

/** A track above all others, or above the one given */
export function newTrack(o: Animated, above?: NlaTrack): NlaTrack {
  o.animation ??= { action: null, slot: 0 };
  const tracks = (o.animation.tracks ??= []);
  const track: NlaTrack = { name: numbered('NlaTrack', (n) => tracks.some((t) => t.name === n)), mute: false, solo: false, lock: false, strips: [] };
  tracks.splice(above ? tracks.indexOf(above) + 1 : tracks.length, 0, track);
  return track;
}

/** Puts an action in a track, from its first key to its last */
export function newStrip(o: Animated, track: NlaTrack, name: string, start: number, action: Action, slot: ActionSlot | undefined): NlaStrip {
  const frames = action.slots.flatMap((s) => (s.curves ?? []).flatMap((c) => c.keys.map((k) => k.frame)));
  const from = frames.length ? Math.min(...frames) : 0;
  const last = frames.length ? Math.max(...frames) : 0;
  const to = last > from ? last : from + 1;
  const names = tracksOf(o).flatMap((t) => t.strips.map((s) => s.name));
  const strip: NlaStrip = { name: numbered(name, (n) => names.includes(n)), action, slot: slot?.handle ?? 0, start, from, to, scale: 1, repeat: 1, extrapolation: 'HOLD', mute: false };
  if (track.strips.some((s) => s.start < stripEnd(strip) && stripEnd(s) > start)) throw new BpyError('RuntimeError', 'Error: Unable to add strip (the track does not have any space to accommodate this new strip)');
  track.strips.push(strip);
  track.strips.sort((a, b) => a.start - b.start);
  return strip;
}
