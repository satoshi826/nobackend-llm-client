// The NLA tracks of something animated: strips that each run an action, in tracks one above the other
import { BpyError, numbered, type Action, type ActionSlot, type Animated, type Animation, type NlaStrip, type NlaTrack } from './scene';

export const EXTRAPOLATIONS = ['NOTHING', 'HOLD', 'HOLD_FORWARD'] as const;

export const tracksOf = (o: Animated): NlaTrack[] => o.animation?.tracks ?? [];
export const stripEnd = (s: NlaStrip): number => s.start + (s.to - s.from) * s.scale * s.repeat;
export const slotOfStrip = (s: NlaStrip): ActionSlot | undefined => s.action?.slots.find((x) => x.handle === s.slot);

/** The tracks that play: the one that plays alone, else those that are not muted */
export function playing({ tracks = [] }: Animation): { alone: boolean; tracks: NlaTrack[] } {
  const solo = tracks.filter((t) => t.solo);
  return { alone: solo.length > 0, tracks: solo.length ? solo : tracks.filter((t) => !t.mute) };
}

/** The frame of the action a strip shows at a frame of the scene */
function inAction({ start, from, to, scale, repeat }: NlaStrip, frame: number): number {
  const length = to - from;
  const into = Math.max(0, (frame - start) / scale);
  return from + (into >= length * repeat ? (length * repeat) % length || length : into % length);
}
/** The strip of a track that gives the values at a frame, and the frame of its action; none where a track gives nothing */
export function stripAt(track: NlaTrack, frame: number): { strip: NlaStrip; frame: number } | undefined {
  const strips = track.strips.filter((s) => !s.mute).sort((a, b) => a.start - b.start);
  const before = strips.findLast((s) => s.start <= frame);
  const strip = before ?? strips[0];
  const shows = before ? frame <= stripEnd(before) || before.extrapolation !== 'NOTHING' : strip?.extrapolation === 'HOLD';
  return strip && shows ? { strip, frame: inAction(strip, frame) } : undefined;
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
