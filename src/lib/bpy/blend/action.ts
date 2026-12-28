// Actions with their slots and F-curves, and which of them something runs
import { Action, AMPLITUDE, BACK, defaultSettings, DRIVER_VARIABLES, DRIVERS, EASINGS, FMODIFIER_RNA, handlesOf, handleType, ID_KINDS, INTERPOLATIONS, KEY_HANDLES, kindOfLetters, Material, Mesh, NLA_BLENDS, nodesOf, PERIOD, stripEnd, World, type ActionSlot, type Animation, type Driver, type DriverTarget, type FCurve, type FModifier, type ID, type Key, type Keyed, type NlaStrip } from './core';
import type { Fields, Rec } from './rec';
import { getProps, rnaPlaces, setProps } from './tables';
import type { BlendWriter } from './writer';

const kindNumber = (code: string): number => code.charCodeAt(0) | (code.charCodeAt(1) << 8);
const slotName = (s: ActionSlot): string => s.kind + s.name;
/** The way the curves run on is worked out by Blender's rule for all of them */
const CURVE_FLAGS = 3;
/** How a curve's values are whole */
const WHOLE = { INT: 2048, STEP: 6144 };
const [STRIP_OF_ACTION, OWN_INFLUENCE, OWN_TIME] = [2, 32, 64];
/** What the settings of each modifier are in */
const MODIFIERS = { CYCLES: 'FMod_Cycles', NOISE: 'FMod_Noise', GENERATOR: 'FMod_Generator', FNGENERATOR: 'FMod_FunctionGenerator', LIMITS: 'FMod_Limits', STEPPED: 'FMod_Stepped', ENVELOPE: 'FMod_Envelope', SMOOTH: 'FMod_Smooth' };
const isKnown = (type: string): type is keyof typeof MODIFIERS => type in MODIFIERS;

export function writeAction(w: BlendWriter, a: Action, id: Fields): Rec {
  const bags = a.slots.filter((s) => s.curves).map((s) => {
    const curves = (s.curves ?? []).map((c) => curveAt(w, c));
    return w.data('ActionChannelBag', { slot_handle: s.handle, fcurve_array_num: curves.length, fcurve_array: w.pointers(curves) });
  });
  const strips = a.strip ? [w.data('ActionStrip', { frame_start: -Infinity, frame_end: Infinity })] : [];
  const layers = a.layer === null ? [] : [w.data('ActionLayer', { name: a.layer, strip_array: w.pointers(strips), strip_array_num: strips.length })];
  const data = a.strip ? [w.data('ActionStripKeyframeData', { channelbag_array: w.pointers(bags), channelbag_array_num: bags.length })] : [];
  const slots = a.slots.map((s) => w.data('ActionSlot', { name: slotName(s), handle: s.handle, idtype: kindNumber(s.kind) }));
  return w.one('bAction', {
    id, layer_array: w.pointers(layers), layer_array_num: layers.length, slot_array: w.pointers(slots), slot_array_num: slots.length, last_slot_handle: Math.max(0, ...a.slots.map((s) => s.handle)),
    strip_keyframe_data_array: w.pointers(data), strip_keyframe_data_array_num: data.length, idroot: a.slots[0] ? kindNumber(a.slots[0].kind) : 0
  });
}

function curveAt(w: BlendWriter, c: FCurve): bigint {
  const at = w.address();
  return w.data([writeCurve(w, c, at)], [], at);
}
const LOOKS_AT_PLACES = new Set(['TRANSFORMS', 'ROTATION_DIFF', 'LOC_DIFF']);
function writeDriver(w: BlendWriter, d: Driver): bigint {
  const r = w.one('ChannelDriver', {
    expression: d.expression,
    variables: w.list(d.variables.map((v) => {
      const rec = w.one('DriverVar', { num_targets: v.targets.length, flag: 0 });
      setProps([rec], rnaPlaces('DriverVariable'), [['name', v.name], ['type', v.type]]);
      for (let i = 0; i < 8; i++) {
        const t = v.targets[i];
        const at = rec.inner('targets', i);
        // Without this Blender works the driver out before the objects it looks at
        at.set({ flag: t && LOOKS_AT_PLACES.has(v.type) ? 3 : 0, idtype: t ? kindNumber(ID_KINDS[t.kind] ?? 'OB') : 0 });
        if (!t) continue;
        const nodes = t.kind === 'NODETREE' && (t.id instanceof Material || t.id instanceof World) ? nodesOf(t.id) : undefined;
        at.set({ id: !t.id || !w.saves(t.id) ? 0n : t.kind === 'KEY' && t.id instanceof Mesh ? w.keysOf(t.id) : w.of(nodes ?? t.id), rna_path: w.raw(t.path), context_property: t.context === 'ACTIVE_SCENE' ? 0 : 1 });
        setProps([at], rnaPlaces('DriverTarget'), [['transform_type', t.transform], ['transform_space', t.space], ['rotation_mode', t.rotation], ['bone_target', t.bone], ['use_fallback_value', t.falls], ['fallback_value', t.fallback]]);
      }
      return rec;
    }))
  });
  setProps([r], rnaPlaces('Driver'), [['type', d.type], ['use_self', d.self]]);
  return w.data([r]);
}
function writeCurve(w: BlendWriter, c: FCurve, curve: bigint): Rec {
  const handles = handlesOf(c);
  const keys = w.make('BezTriple', c.keys.map(({ frame, value }, i): Fields => {
    const { left: [lx, ly], right: [rx, ry] } = handles[i] ?? { left: [0, 0], right: [0, 0] };
    return { vec: [frame + lx, value + ly, 0, frame, value, 0, frame + rx, value + ry, 0], back: BACK, amplitude: AMPLITUDE, period: PERIOD, auto_handle_type: 1 };
  }));
  keys.forEach((r, i) => {
    const k = c.keys[i];
    if (k) setProps([r], rnaPlaces('Keyframe'), [['interpolation', k.interpolation], ['handle_left_type', handleType(k, 'left')], ['handle_right_type', handleType(k, 'right')], ...(['easing', 'back', 'amplitude', 'period'] as const).flatMap((f): [string, unknown][] => (k[f] === undefined ? [] : [[f, k[f]]]))]);
  });
  const r = w.one('FCurve', { bezt: w.data(keys), totvert: keys.length, flag: CURVE_FLAGS | (c.whole ? WHOLE[c.whole] : 0), rna_path: w.raw(c.path), array_index: c.index, ...(c.driver && { driver: writeDriver(w, c.driver) }), modifiers: w.list((c.modifiers ?? []).map((m) => writeModifier(w, m, curve))) });
  setProps([r], rnaPlaces('FCurve'), [['extrapolation', c.extrapolation ?? 'CONSTANT'], ['mute', c.mute === true], ['auto_smoothing', c.smoothing ?? 'CONT_ACCEL']]);
  return r;
}
function writeModifier(w: BlendWriter, m: FModifier, curve: bigint): Rec {
  const type = isKnown(m.type) ? m.type : 'CYCLES';
  const data = w.one(MODIFIERS[type]);
  setProps([data], rnaPlaces(type), m.settings);
  const c = m.settings.get('coefficients');
  if (Array.isArray(c)) data.set({ coefficients: w.raw(Float32Array.from(c, Number)), arraysize: c.length });
  if (m.points) data.set({ data: w.data('FCM_EnvelopeData', m.points.map((p) => ({ min: p.min, max: p.max, time: p.frame }))), totvert: m.points.length });
  const r = w.one('FModifier', { name: m.name, curve, data: w.data([data]), blendin: m.blendIn, blendout: m.blendOut });
  setProps([r], rnaPlaces('FModifier'), [['type', type], ['mute', m.mute], ['use_restricted_range', m.ranged], ['frame_start', m.start], ['frame_end', m.end], ['use_influence', m.partly], ['influence', m.influence]]);
  return r;
}

/** What something runs: an action by one of its slots, over its NLA tracks. of: Blender's two letters for it */
export function writeAnimation(w: BlendWriter, a: Animation | null, of: string): bigint {
  if (!a) return 0n;
  const named = (action: Action | null, slot: number) => action?.slots.find((s) => s.handle === slot);
  const strip = (s: NlaStrip): Rec => {
    const r = w.one('NlaStrip', { act: w.of(s.action), action_slot_handle: s.slot, name: s.name, start: s.start, end: stripEnd(s), actstart: s.from, actend: s.to, flag: STRIP_OF_ACTION | (s.influence?.used ? OWN_INFLUENCE : 0) | (s.time?.used ? OWN_TIME : 0),
      influence: s.influence?.value ?? 0, strip_time: s.time?.value ?? 0, blendin: s.blendIn ?? 0, blendout: s.blendOut ?? 0 });
    const keyed = [s.influence?.curve, s.time?.curve].filter((c) => c !== undefined);
    const at = keyed.map(() => w.address());
    r.set({ fcurves: w.list(keyed.map((c, i) => writeCurve(w, c, at[i] ?? 0n)), at) });
    const slot = named(s.action, s.slot);
    if (slot) r.set({ action_slot_name: slotName(slot) });
    setProps([r], rnaPlaces('NlaStrip'), [['extrapolation', s.extrapolation], ['mute', s.mute], ['repeat', s.repeat], ['scale', s.scale], ['blend_type', s.blend ?? 'REPLACE'], ['use_auto_blend', s.autoBlend === true], ['use_reverse', s.reverse === true]]);
    return r;
  };
  const slot = named(a.action, a.slot);
  const at = (a.drivers ?? []).map(() => w.address());
  const r = w.one('AnimData', {
    action: w.of(a.action), slot_handle: a.slot, slot_name: slot ? slotName(slot) : a.last && of + a.last,
    nla_tracks: w.list((a.tracks ?? []).map((t, index) => {
      const r = w.one('NlaTrack', { name: t.name, index, strips: w.list(t.strips.map(strip)) });
      setProps([r], rnaPlaces('NlaTrack'), [['mute', t.mute], ['is_solo', t.solo], ['lock', t.lock]]);
      return r;
    })),
    drivers: w.list((a.drivers ?? []).map((c, i) => writeCurve(w, c, at[i] ?? 0n)), at)
  });
  setProps([r], rnaPlaces('AnimData'), [['use_nla', a.aside !== true], ['action_blend_type', a.over?.blend ?? 'REPLACE'], ['action_influence', a.over?.influence ?? 1], ['action_extrapolation', a.over?.extrapolation ?? 'HOLD']]);
  return w.data([r]);
}

type Ids = (r: Rec | undefined) => ID | null;
// Reading ----------------------------------------------------------------------------------------------------------

export function readAction(r: Rec, a: Action): void {
  const [layer] = r.each('layer_array');
  a.layer = layer?.text('name') ?? null;
  a.strip = (layer?.num('strip_array_num') ?? 0) > 0;
  const bags = r.each('strip_keyframe_data_array').flatMap((d) => d.each('channelbag_array'));
  a.slots = r.each('slot_array').map((s) => {
    const name = s.text('name');
    const bag = bags.find((b) => b.num('slot_handle') === s.num('handle'));
    return { handle: s.num('handle'), name: name.slice(2), kind: name.slice(0, 2), curves: bag?.each('fcurve_array').map(readCurve) ?? null };
  });
}
function readCurve(r: Rec): FCurve {
  const modifiers = r.list('modifiers').flatMap((m) => readModifier(m) ?? []);
  const p = getProps([r], rnaPlaces('FCurve'));
  const whole = (['STEP', 'INT'] as const).find((x) => (r.num('flag') & WHOLE[x]) === WHOLE[x]);
  return {
    path: r.line('rna_path'), index: r.num('array_index'), keys: r.many('bezt').map(readKey), ...(modifiers.length && { modifiers }),
    ...(p.get('extrapolation') === 'LINEAR' && { extrapolation: 'LINEAR' }), ...(whole && { whole }), ...(p.get('mute') === true && { mute: true }), ...(p.get('auto_smoothing') === 'NONE' && { smoothing: 'NONE' })
  };
}
/** The ID a target names: the keys of a mesh are the mesh's here, the nodes of a material the material's */
const whose = (r: Rec | undefined, idOf: Ids): ID | null => idOf(r) ?? (r?.has('owner_id') ? idOf(r.id('owner_id')) : r?.has('from') ? idOf(r.id('from')) : null);
function readDriver(r: Rec, idOf: Ids): Driver {
  const p = getProps([r], rnaPlaces('Driver'));
  return {
    type: DRIVERS.find((x) => x === p.get('type')) ?? 'SCRIPTED', expression: r.text('expression'), self: p.get('use_self') === true,
    variables: r.list('variables').map((v) => ({
      name: v.text('name'), type: DRIVER_VARIABLES.find((x) => x === getProps([v], rnaPlaces('DriverVariable')).get('type')) ?? 'SINGLE_PROP',
      targets: Array.from({ length: v.num('num_targets') }, (_, i): DriverTarget => {
        const t = v.inner('targets', i);
        const q = getProps([t], rnaPlaces('DriverTarget'));
        return {
          id: whose(t.idOrNodes('id'), idOf), kind: kindOfLetters(String.fromCharCode(t.num('idtype') & 255, t.num('idtype') >> 8)) ?? 'OBJECT', path: t.line('rna_path'), bone: t.text('pchan_name'),
          transform: String(q.get('transform_type')), space: String(q.get('transform_space')), rotation: String(q.get('rotation_mode')), context: t.num('context_property') ? 'ACTIVE_VIEW_LAYER' : 'ACTIVE_SCENE', fallback: t.num('fallback_value'), falls: q.get('use_fallback_value') === true
        };
      })
    }))
  };
}
function readKey(k: Rec): Key {
  const p = getProps([k], rnaPlaces('Keyframe'));
  const [lx = 0, ly = 0, , frame = 0, value = 0, , rx = 0, ry = 0] = k.nums('vec');
  const interpolation = INTERPOLATIONS.find((x) => x === p.get('interpolation')) ?? 'BEZIER';
  const [left, right] = ['handle_left_type', 'handle_right_type'].map((h) => KEY_HANDLES.find((x) => x === p.get(h)));
  const easing = EASINGS.find((x) => x === p.get('easing'));
  const own = { back: BACK, amplitude: AMPLITUDE, period: PERIOD };
  const set = Object.fromEntries((['back', 'amplitude', 'period'] as const).flatMap((f) => (p.has(f) && p.get(f) !== Math.fround(own[f]) ? [[f, Number(p.get(f))]] : [])));
  return {
    frame, value, interpolation, ...(left && left !== 'AUTO_CLAMPED' && { left }), ...(right && right !== 'AUTO_CLAMPED' && { right }), ...(easing && easing !== 'AUTO' && { easing }), ...set,
    at: { left: [lx - frame, ly - value], right: [rx - frame, ry - value] }
  };
}
function readModifier(m: Rec): FModifier | undefined {
  const p = getProps([m], rnaPlaces('FModifier'));
  const type = String(p.get('type'));
  const data = m.to('data');
  if (!isKnown(type) || !data) return undefined;
  const settings = new Map([...defaultSettings(FMODIFIER_RNA[type]), ...getProps([data], rnaPlaces(type))]);
  if (type === 'GENERATOR') settings.set('coefficients', [...new Float32Array(data.raw('coefficients').slice().buffer)]);
  return {
    type, name: m.text('name'), mute: p.get('mute') === true, ranged: p.get('use_restricted_range') === true, start: m.num('sfra'), end: m.num('efra'), blendIn: m.num('blendin'), blendOut: m.num('blendout'),
    partly: p.get('use_influence') === true, influence: m.num('influence'), settings, ...(type === 'ENVELOPE' && { points: data.many('data').map((x) => ({ frame: x.num('time'), min: x.num('min'), max: x.num('max') })) })
  };
}

const blendOf = (v: unknown) => NLA_BLENDS.find((x) => x === v) ?? 'REPLACE';
const extrapolationOf = (v: unknown): NlaStrip['extrapolation'] => (['NOTHING', 'HOLD_FORWARD'] as const).find((x) => x === v) ?? 'HOLD';
export function readAnimation(r: Rec | undefined, idOf: Ids): Animation | null {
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
        const curves = s.list('fcurves').map(readCurve);
        const blend = blendOf(q.get('blend_type'));
        const [blendIn, blendOut] = [s.num('blendin'), s.num('blendout')];
        const keyed = (path: string, flag: number): Keyed | undefined => {
          const curve = curves.find((c) => c.path === path);
          const now = { value: s.num(path), used: (s.num('flag') & flag) !== 0, ...(curve && { curve }) };
          return now.value || now.used || curve ? now : undefined;
        };
        const [influence, time] = [keyed('influence', OWN_INFLUENCE), keyed('strip_time', OWN_TIME)];
        return {
          name: s.text('name'), action: actionOf('act', s), slot: s.num('action_slot_handle'), start: s.num('start'), from: s.num('actstart'), to: s.num('actend'), repeat: s.num('repeat'), scale: s.num('scale'),
          extrapolation: extrapolationOf(q.get('extrapolation')), mute: q.get('mute') === true, ...(blend !== 'REPLACE' && { blend }), ...(blendIn && { blendIn }), ...(blendOut && { blendOut }),
          ...(q.get('use_auto_blend') === true && { autoBlend: true }), ...(q.get('use_reverse') === true && { reverse: true }), ...(influence && { influence }), ...(time && { time })
        };
      })
    };
  });
  const drivers = r.list('drivers').map((c) => {
    const d = c.to('driver');
    return { ...readCurve(c), ...(d && { driver: readDriver(d, idOf) }) };
  });
  const last = r.text('slot_name').slice(2);
  const p = getProps([r], rnaPlaces('AnimData'));
  const over = { blend: blendOf(p.get('action_blend_type')), influence: r.num('act_influence'), extrapolation: extrapolationOf(p.get('action_extrapolation')) };
  const usual = over.blend === 'REPLACE' && over.influence === 1 && over.extrapolation === 'HOLD';
  return { action: actionOf('action', r), slot: r.num('slot_handle'), ...(last && { last }), ...(tracks.length && { tracks }), ...(drivers.length && { drivers }), ...(!usual && { over }), ...(p.get('use_nla') === false && { aside: true }) };
}
