// Actions with their slots and F-curves, and which of them something runs
import { Action, at, CYCLE_MODES, slopes, stripEnd, type ActionSlot, type Animation, type Cycles, type FCurve, type ID, type Interpolation, type Key, type NlaStrip } from './core';
import type { Fields, Rec } from './rec';
import { getProps, rnaPlaces, setProps } from './tables';
import type { BlendWriter } from './writer';

/** What a slot is for, as two letters: an object, the shape keys of a mesh or a curve */
const FOR = { object: 'OB', shapes: 'KE', curve: 'CU' };
const codeOf = ({ shapes, curve }: ActionSlot): string => (shapes ? FOR.shapes : curve ? FOR.curve : FOR.object);
const kindNumber = (code: string): number => code.charCodeAt(0) | (code.charCodeAt(1) << 8);
const slotName = (s: ActionSlot): string => codeOf(s) + s.name;
/** The way the curves run on is worked out by Blender's rule for all of them */
const CURVE_FLAGS = 3;
const STRIP_OF_ACTION = 2;

export function writeAction(w: BlendWriter, a: Action, id: Fields): Rec {
  const bags = a.slots.filter((s) => s.curves).map((s) => {
    const curves = (s.curves ?? []).map((c) => {
      const at = w.address();
      return w.data([writeCurve(w, c, at)], [], at);
    });
    return w.data('ActionChannelBag', { slot_handle: s.handle, fcurve_array_num: curves.length, fcurve_array: w.pointers(curves) });
  });
  const strips = a.strip ? [w.data('ActionStrip', { frame_start: -Infinity, frame_end: Infinity })] : [];
  const layers = a.layer === null ? [] : [w.data('ActionLayer', { name: a.layer, strip_array: w.pointers(strips), strip_array_num: strips.length })];
  const data = a.strip ? [w.data('ActionStripKeyframeData', { channelbag_array: w.pointers(bags), channelbag_array_num: bags.length })] : [];
  const slots = a.slots.map((s) => w.data('ActionSlot', { name: slotName(s), handle: s.handle, idtype: kindNumber(codeOf(s)) }));
  return w.one('bAction', {
    id, layer_array: w.pointers(layers), layer_array_num: layers.length, slot_array: w.pointers(slots), slot_array_num: slots.length, last_slot_handle: Math.max(0, ...a.slots.map((s) => s.handle)),
    strip_keyframe_data_array: w.pointers(data), strip_keyframe_data_array_num: data.length, idroot: a.slots[0] ? kindNumber(codeOf(a.slots[0])) : 0
  });
}
const loops = (c: Cycles | undefined): boolean => !!c && !c.timesBefore && !c.timesAfter && [c.before, c.after].every((x) => x.startsWith('REPEAT'));

function writeCurve(w: BlendWriter, c: FCurve, curve: bigint): Rec {
  const loop = loops(c.cycles);
  const slope = slopes(c.keys, loop);
  // From each key to the next: a handle takes up a third of that, at an end as much as on the other side, or as at the other end of a loop; those of a key alone are
  // a frame long
  const gaps = c.keys.slice(1).map((k, i) => k.frame - (c.keys[i]?.frame ?? 0));
  const gap = (i: number, other: number) => (gaps[i] ?? (loop ? gaps.at(i < 0 ? -1 : 0) : gaps[other]) ?? 3) / 3;
  const keys = w.make('BezTriple', c.keys.map(({ frame, value }, i): Fields => {
    const [before, after, s] = [gap(i - 1, i), gap(i, i - 1), at(slope, i)];
    return { vec: [frame - before, value - before * s, 0, frame, value, 0, frame + after, value + after * s, 0], back: 1.70158, amplitude: 0.8, period: 4.1, auto_handle_type: 1 };
  }));
  keys.forEach((r, i) => setProps([r], rnaPlaces('Keyframe'), [['interpolation', c.keys[i]?.interpolation], ...['handle_left_type', 'handle_right_type'].map((k): [string, unknown] => [k, c.keys[i]?.free ? 'AUTO' : 'AUTO_CLAMPED'])]));
  const cycles = c.cycles && cyclesOf(w, c.cycles, curve);
  return w.one('FCurve', { bezt: w.data(keys), totvert: keys.length, flag: CURVE_FLAGS, rna_path: w.raw(c.path), array_index: c.index, ...(cycles && { modifiers: cycles }) });
}
function cyclesOf(w: BlendWriter, c: Cycles, curve: bigint): Fields {
  const r = w.one('FMod_Cycles');
  setProps([r], rnaPlaces('Cycles'), [['mode_before', c.before], ['mode_after', c.after], ['cycles_before', c.timesBefore], ['cycles_after', c.timesAfter]]);
  return w.listed('FModifier', [{ name: 'Cycles', curve, data: w.data([r]) }]);
}

/** What something runs: an action by one of its slots, over its NLA tracks. of: an object, the shape keys of a mesh, or a curve */
export function writeAnimation(w: BlendWriter, a: Animation | null, of: keyof typeof FOR): bigint {
  if (!a) return 0n;
  const named = (action: Action | null, slot: number) => action?.slots.find((s) => s.handle === slot);
  const strip = (s: NlaStrip): Rec => {
    const r = w.one('NlaStrip', { act: w.of(s.action), action_slot_handle: s.slot, name: s.name, start: s.start, end: stripEnd(s), actstart: s.from, actend: s.to, flag: STRIP_OF_ACTION });
    const slot = named(s.action, s.slot);
    if (slot) r.set({ action_slot_name: slotName(slot) });
    setProps([r], rnaPlaces('NlaStrip'), [['extrapolation', s.extrapolation], ['mute', s.mute], ['repeat', s.repeat], ['scale', s.scale]]);
    return r;
  };
  const slot = named(a.action, a.slot);
  return w.data('AnimData', {
    action: w.of(a.action), slot_handle: a.slot, slot_name: slot ? slotName(slot) : a.last && FOR[of] + a.last,
    nla_tracks: w.list((a.tracks ?? []).map((t, index) => {
      const r = w.one('NlaTrack', { name: t.name, index, strips: w.list(t.strips.map(strip)) });
      setProps([r], rnaPlaces('NlaTrack'), [['mute', t.mute], ['is_solo', t.solo], ['lock', t.lock]]);
      return r;
    }))
  });
}

// Reading ----------------------------------------------------------------------------------------------------------

export function readAction(r: Rec, a: Action): void {
  const [layer] = r.each('layer_array');
  a.layer = layer?.text('name') ?? null;
  a.strip = (layer?.num('strip_array_num') ?? 0) > 0;
  const bags = r.each('strip_keyframe_data_array').flatMap((d) => d.each('channelbag_array'));
  a.slots = r.each('slot_array').map((s) => {
    const name = s.text('name');
    const bag = bags.find((b) => b.num('slot_handle') === s.num('handle'));
    return { handle: s.num('handle'), name: name.slice(2), ...(name.startsWith(FOR.shapes) && { shapes: true }), ...(name.startsWith(FOR.curve) && { curve: true }), curves: bag?.each('fcurve_array').map(readCurve) ?? null };
  });
}
function readCurve(r: Rec): FCurve {
  const keys = r.many('bezt').map((k): Key => {
    const p = getProps([k], rnaPlaces('Keyframe'));
    const interpolation: Interpolation = p.get('interpolation') === 'CONSTANT' ? 'CONSTANT' : p.get('interpolation') === 'LINEAR' ? 'LINEAR' : 'BEZIER';
    return { frame: k.num('vec', 3), value: k.num('vec', 4), interpolation, ...(p.get('handle_left_type') === 'AUTO' && { free: true }) };
  });
  const cycles = r.list('modifiers').map((m) => m.to('data')).find((d) => d?.struct.name === 'FMod_Cycles');
  const c = cycles && getProps([cycles], rnaPlaces('Cycles'));
  const mode = (k: string) => CYCLE_MODES.find((x) => x === c?.get(k)) ?? 'NONE';
  return { path: r.line('rna_path'), index: r.num('array_index'), keys, ...(c && { cycles: { before: mode('mode_before'), after: mode('mode_after'), timesBefore: Number(c.get('cycles_before')), timesAfter: Number(c.get('cycles_after')) } }) };
}

export function readAnimation(r: Rec | undefined, idOf: (r: Rec | undefined) => ID | null): Animation | null {
  if (!r) return null;
  const actionOf = (field: string, x: Rec) => {
    const a = idOf(x.id(field));
    return a instanceof Action ? a : null;
  };
  const tracks = r.list('nla_tracks').map((t) => {
    const p = getProps([t], rnaPlaces('NlaTrack'));
    return {
      name: t.text('name'), mute: p.get('mute') === true, solo: p.get('is_solo') === true, lock: p.get('lock') === true,
      strips: t.list('strips').map((s): NlaStrip => {
        const q = getProps([s], rnaPlaces('NlaStrip'));
        return {
          name: s.text('name'), action: actionOf('act', s), slot: s.num('action_slot_handle'), start: s.num('start'), from: s.num('actstart'), to: s.num('actend'), repeat: s.num('repeat'), scale: s.num('scale'),
          extrapolation: (['NOTHING', 'HOLD_FORWARD'] as const).find((x) => x === q.get('extrapolation')) ?? 'HOLD', mute: q.get('mute') === true
        };
      })
    };
  });
  const last = r.text('slot_name').slice(2);
  return { action: actionOf('action', r), slot: r.num('slot_handle'), ...(last && { last }), ...(tracks.length && { tracks }) };
}
