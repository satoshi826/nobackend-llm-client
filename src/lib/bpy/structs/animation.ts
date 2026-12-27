// Actions and what is in them: slots, F-curves, keys; and the preferences for new keys
import { assignAction, bagOf, curvesOf, ensureCurves, keyedPath, lettersOf, newSlot, slotOf, suits } from '../animation';
import type { Session } from '../api';
import { AMPLITUDE, BACK, PERIOD } from '../easing';
import { frameRange, handlesOf, handleType, insertKey, sampler, settle } from '../fcurve';
import { FMODIFIER_RNA, FMODIFIERS, newModifier } from '../fmodifiers';
import { at, f32 } from '../math';
import { EXTRAPOLATIONS, newStrip, newTrack, slotOfStrip, stripEnd, tracksOf } from '../nla';
import { Action, BpyError, EASINGS, INTERPOLATIONS, KEY_HANDLES, Mesh, NLA_BLENDS, numbered, Obj, unsupported, type ActionSlot, type Animated, type Animation, type EnvelopePoint, type FCurve, type FModifier, type Key, type NlaStrip, type NlaTrack, type Side } from '../scene';
import { argument, ASSIGN, bool, enumOf, floats, int, mathValue, num, pointer, pyType, refOf, str } from '../values';
import { settingProp } from './modifier';
import { placeOf, whereIs } from './reach';
import { always, choice, datablock, fixed, flag, float, objects, onlyAs, text, type List, type Method, type Place, type Prop, type Props, type Struct } from './struct';

/** A setting of an F-curve or a key, whose change shows at the next update */
export const animated = <T>(prop: Prop<T>): Prop<T> => ({
  ...prop,
  set: (o, v, p) => {
    prop.set?.(o, v, p);
    p.s.blend.stale = true;
  }
});
/** What to key: the numbers of the property a data path names on something, or on a bone or shape key of it (within) */
const keyArgs = (p: Place, o: Animated, a: unknown[], kw: Record<string, unknown>, fn: string, within?: string) => {
  if (a.length > 1) throw new BpyError('TypeError', `${fn}() takes at most 1 positional argument (${a.length} given)`);
  const path = a[0] ?? kw.data_path;
  if (path === undefined) throw new BpyError('TypeError', `${fn}() missing required argument 'data_path' (pos 1)`);
  if (Array.isArray(kw.options) && kw.options.length) throw unsupported(`${fn} options`, 'Leave options out.');
  const keyed = keyedPath(o, str(path, 'data_path'), kw.index === undefined ? -1 : int(kw.index, 'index'), fn, within);
  const { frameCurrent, subframe } = p.s.blend.scene;
  const { frame = null } = kw;
  if (frame !== null && typeof frame !== 'number') throw new BpyError('TypeError', `must be real number, not ${pyType(frame)}`);
  return { ...keyed, frame: frame ?? frameCurrent + subframe };
};
const insertKeys = (p: Place, o: Animated, a: unknown[], kw: Record<string, unknown>, within?: string): boolean => {
  const { path, values, items, frame, whole } = keyArgs(p, o, a, kw, 'bpy_struct.keyframe_insert()', within);
  const curves = ensureCurves(p.s.blend, o);
  for (const index of items) {
    let curve = curves.find((c) => c.path === path && c.index === index);
    if (!curve) curves.push((curve = { path, index, keys: [], ...(whole && { whole }) }));
    insertKey(curve, frame, at(values, index));
  }
  return true;
};
const deleteKeys = (p: Place, o: Animated, a: unknown[], kw: Record<string, unknown>, within?: string): boolean => {
  const { path, items, frame } = keyArgs(p, o, a, kw, 'bpy_struct.keyframe_delete()', within);
  const slot = slotOf(o);
  let found = false;
  for (const c of curvesOf(o)) if (c.path === path && items.includes(c.index)) {
    const left = c.keys.filter((k) => Math.abs(k.frame - frame) >= 0.01);
    found ||= left.length < c.keys.length;
    c.keys = left;
  }
  if (slot?.curves) slot.curves = slot.curves.filter((c) => c.keys.length || c.path !== path);
  return found;
};

/** What any type has that an action may move */
export const ANYWHERE: Record<string, Method<unknown> | undefined> = {
  keyframe_insert: (o, a, kw, p) => {
    const at = placeOf(p.s.blend, p.ref, o, 'bpy_struct.keyframe_insert()');
    return insertKeys(p, at.o, a, kw, at.path);
  },
  keyframe_delete: (o, a, kw, p) => {
    const at = placeOf(p.s.blend, p.ref, o, 'bpy_struct.keyframe_delete()');
    return deleteKeys(p, at.o, a, kw, at.path);
  },
  path_from_id: (o, a, kw, p) => {
    const at = placeOf(p.s.blend, p.ref, o, 'bpy_struct.path_from_id()');
    const name = a[0] ?? kw.property;
    return at.path + (typeof name === 'string' ? `${at.path ? '.' : ''}${name}` : '');
  }
};

/** Blender's names for the kinds of IDs an action's slot may be for */
const SLOTS: Record<string, string> = { OBJECT: 'OB', KEY: 'KE', CURVE: 'CU', META: 'MB', LATTICE: 'LT', ARMATURE: 'AR', MATERIAL: 'MA', CAMERA: 'CA', LIGHT: 'LA', WORLD: 'WO', TEXTURE: 'TE', NODETREE: 'NT', SCENE: 'SC' };
const identifier = (x: ActionSlot): string => x.kind + x.name;
const slots = (p: Place, list: ActionSlot[], ops?: List['ops']): List => objects(list, (x) => p.s.ref(x, 'ActionSlot'), identifier, ops);
const slotArg = (v: unknown, action: Action | null | undefined): ActionSlot | undefined => action?.slots.find((x) => x === v);
/** The curve of a path and index among these, made when asked to */
const curveIn = (p: Place, curves: FCurve[], v: unknown, i: unknown, make: boolean): unknown => {
  const path = str(v, 'data_path');
  const index = i === undefined || i === null ? 0 : int(i, 'index');
  let c = curves.find((x) => x.path === path && x.index === index);
  if (!c && make) curves.push((c = { path, index, keys: [] }));
  return c ? p.s.ref(c, 'FCurve') : null;
};

/** The curve a key or a modifier is of */
const curveOf = (p: Place, holds: (c: FCurve) => boolean): FCurve | undefined => p.s.blend.actions.flatMap((a) => a.slots.flatMap((x) => x.curves ?? [])).find(holds);
const keysCurve = (p: Place, k: Key): FCurve | undefined => curveOf(p, (c) => c.keys.includes(k));
/** The kind of a key's handle on a side. One that is put somewhere starts where it was */
const handleKind = (side: Side): Prop<Key> => ({
  get: (o) => handleType(o, side),
  set: (o, v, p) => {
    const c = keysCurve(p, o);
    const type = enumOf(v, KEY_HANDLES, ASSIGN);
    const now = c && handlesOf(c)[c.keys.indexOf(o)];
    o[side] = type;
    delete o.at?.[side];
    if (now && (type === 'FREE' || type === 'ALIGNED')) o.at = { ...o.at, [side]: now[side] };
  }
});
const handlePlace = (side: Side): Prop<Key> => ({
  get: (o, p) => {
    const c = keysCurve(p, o);
    const [x, y] = o.at?.[side] ?? (c && handlesOf(c)[c.keys.indexOf(o)]?.[side]) ?? [0, 0];
    return p.bound('Vector', [f32(o.frame + x), f32(o.value + y)]);
  },
  set: (o, v) => {
    const [x = 0, y = 0] = floats(v, 2, ASSIGN);
    o.at = { ...o.at, [side]: [x - o.frame, y - o.value] };
  }
});
const eases = (key: 'back' | 'amplitude' | 'period', usual: number): Prop<Key> => ({ get: (o) => o[key] ?? f32(usual), set: (o, v, p) => (o[key] = f32(num(v, p.what))) });

/** Blender's class of a modifier's type */
const modifierClass = (type: string): string => `FModifier${type === 'FNGENERATOR' ? 'FunctionGenerator' : type.charAt(0) + type.slice(1).toLowerCase()}`;
/** The first frame and the last of something: the one pushes the other */
const between = (key: 'start' | 'end'): Prop<FModifier> => ({
  get: (o) => o[key],
  set: (o, v, p) => {
    o[key] = f32(num(v, p.what));
    if (o.start > o.end) o[key === 'start' ? 'end' : 'start'] = o[key];
  }
});
/** The numbers a Generator has: two for each factor, or one more than its order */
const fitted = (o: FModifier): void => {
  const c = o.settings.get('coefficients');
  const order = Number(o.settings.get('poly_order'));
  const n = o.settings.get('mode') === 'POLYNOMIAL' ? order + 1 : 2 * order;
  o.settings.set('coefficients', Array.from({ length: n }, (_, i) => (Array.isArray(c) ? Number(c[i] ?? 0) : 0)));
};
const modifierProps = (type: string): Props<FModifier> => ({
  name: {
    get: (o) => o.name,
    set: (o, v, p) => (o.name = numbered(str(v, p.what), (n) => curveOf(p, (c) => !!c.modifiers?.includes(o))?.modifiers?.some((x) => x !== o && x.name === n) === true))
  },
  type: always(type),
  mute: animated(flag('mute')),
  use_restricted_range: animated(flag('ranged')),
  frame_start: animated(between('start')),
  frame_end: animated(between('end')),
  blend_in: animated(float('blendIn')),
  blend_out: animated(float('blendOut')),
  use_influence: animated(flag('partly')),
  influence: animated(float('influence', 0, 1)),
  show_expanded: fixed(true, bool),
  active: fixed(true, bool),
  is_valid: always(true),
  ...Object.fromEntries(Object.entries(FMODIFIER_RNA[type] ?? {}).map(([k, rna]) => [k, animated(settingProp<FModifier>(k, rna, modifierClass(type)))])),
  // A Stepped one has frames of its own for these, and Blender sets both
  ...(type === 'STEPPED' && Object.fromEntries((['start', 'end'] as const).map((key) => [`frame_${key}`, animated<FModifier>({
    get: (o) => o.settings.get(`frame_${key}`),
    set: (o, v, p) => {
      o[key] = f32(num(v, p.what));
      o.settings.set(`frame_${key}`, o[key]);
    }
  })]))),
  ...(type === 'GENERATOR' && {
    ...Object.fromEntries((['poly_order', 'mode'] as const).flatMap((k) => {
      const rna = FMODIFIER_RNA.GENERATOR?.[k];
      const prop = rna && settingProp<FModifier>(k, rna, 'FModifierGenerator');
      return prop ? [[k, animated({ ...prop, set: (o: FModifier, v: unknown, p: Place) => {
        prop.set?.(o, v, p);
        fitted(o);
      } })]] : [];
    })),
    coefficients: animated({
      get: (o, p) => p.bound('Floats', [o.settings.get('coefficients')].flat().map(Number)),
      set: (o, v) => void o.settings.set('coefficients', floats(v, [o.settings.get('coefficients')].flat().length, ASSIGN))
    })
  })
});
/** The points of an Envelope */
const controlPoints = (o: FModifier, p: Place): List => {
  const points = (o.points ??= []);
  return objects(points, (x) => p.s.ref(x, 'FModifierEnvelopeControlPoint'), undefined, {
    add: (a) => {
      const point: EnvelopePoint = { frame: f32(num(a[0], 'frame')), min: -1, max: 1 };
      const there = points.findIndex((x) => x.frame >= point.frame);
      points.splice(there < 0 ? points.length : there, 0, point);
      p.s.blend.stale = true;
      return p.s.ref(point, 'FModifierEnvelopeControlPoint');
    },
    remove: (a) => {
      o.points = points.filter((x) => x !== a[0]);
      p.s.blend.stale = true;
    }
  });
};

const ownerOf = (p: Place, track: NlaTrack): Animated => {
  const owner = p.s.blend.animated.find((o) => tracksOf(o).includes(track));
  if (!owner) throw new BpyError('ReferenceError', 'StructRNA of type NlaTrack has been removed');
  return owner;
};
/** Where a strip begins or ends, which only says: in Blender setting one cuts or stretches it by what the other is */
const placedAt = (name: string, frame: (o: NlaStrip) => number): Prop<NlaStrip> => ({
  get: frame,
  set: (o, v, p) => {
    if (num(v, p.what) !== frame(o)) throw unsupported(`Setting strip.${name}`, 'Move the strip with strip.frame_start_ui, or make it where it should be: track.strips.new(name, start, action). It is as long as action_frame_start, action_frame_end, scale and repeat make it.');
  }
});

/** How the action goes over the NLA tracks */
const overAll = <K extends keyof NonNullable<Animation['over']>>(key: K, usual: NonNullable<Animation['over']>[K], check: (v: unknown, p: Place) => NonNullable<Animation['over']>[K]): Prop<Animated> => ({
  get: (o) => o.animation?.over?.[key] ?? usual,
  set: (o, v, p) => (o.animation = { action: null, slot: 0, ...o.animation, over: { ...o.animation?.over, [key]: check(v, p) } })
});
const keyedValue = (key: 'influence' | 'time'): Prop<NlaStrip> => ({
  get: (o) => o[key]?.value ?? 0,
  set: (o, v, p) => (o[key] = { used: false, ...o[key], value: f32(key === 'influence' ? Math.min(1, Math.max(0, num(v, p.what))) : num(v, p.what)) })
});
/** Blender keys the influence at the strip's start as its keys come into use */
const keyedUse = (key: 'influence' | 'time'): Prop<NlaStrip> => ({
  get: (o) => o[key]?.used === true,
  set: (o, v, p) => {
    const now = (o[key] = { value: 0, ...o[key], used: bool(v, p.what) });
    if (!now.used || now.curve || key === 'time') return;
    now.curve = { path: 'influence', index: 0, keys: [] };
    insertKey(now.curve, o.start, now.value);
  }
});
/** How long a strip comes in or goes out: no longer than the other leaves it */
const blends = (key: 'blendIn' | 'blendOut'): Prop<NlaStrip> => ({
  get: (o) => o[key] ?? 0,
  set: (o, v, p) => (o[key] = f32(Math.max(0, Math.min(num(v, p.what), stripEnd(o) - o.start - (o[key === 'blendIn' ? 'blendOut' : 'blendIn'] ?? 0)))))
});

export const animationStructs = {
  AnimData: {
    props: {
      action: { get: (o, p) => p.s.id(o.animation?.action ?? null), set: (o, v, p) => assignAction(o, pointer(v, Action, 'Action', p.what)) },
      action_slot: {
        get: (o, p) => {
          const slot = slotOf(o);
          return slot ? p.s.ref(slot, 'ActionSlot') : null;
        },
        set: (o, v) => {
          const { action = null } = o.animation ?? {};
          const slot = slotArg(v, action);
          if (v !== null && !slot) throw new BpyError('TypeError', `${ASSIGN} AnimData.action_slot expected a slot of its action`);
          if (slot && !suits(slot, o)) throw new BpyError('RuntimeError', `Error: This slot (${identifier(slot)}) is not suitable for this data-block type (${lettersOf(o)})`);
          o.animation = { ...o.animation, action, slot: slot?.handle ?? 0, last: slot?.name ?? o.animation?.last };
        }
      },
      action_suitable_slots: { get: (o, p) => (o.animation?.action?.slots ?? []).filter((x) => suits(x, o)).map((x) => p.s.ref(x, 'ActionSlot')) },
      use_nla: animated({ get: (o) => o.animation?.aside !== true, set: (o, v, p) => (o.animation = { action: null, slot: 0, ...o.animation, aside: !bool(v, p.what) }) }),
      action_influence: animated(overAll('influence', 1, (v, p) => f32(Math.min(1, Math.max(0, num(v, p.what)))))),
      action_blend_type: animated(overAll('blend', 'REPLACE', (v) => enumOf(v, NLA_BLENDS, ASSIGN))),
      action_extrapolation: animated(overAll('extrapolation', 'HOLD', (v) => enumOf(v, EXTRAPOLATIONS, ASSIGN)))
    },
    lists: {
      nla_tracks: (o, p) =>
        objects(tracksOf(o), (t) => p.s.ref(t, 'NlaTrack'), (t) => t.name, {
          new: (a) => {
            const above = tracksOf(o).find((t) => t === a[0]);
            p.s.blend.stale = true;
            return p.s.ref(newTrack(o, above), 'NlaTrack');
          },
          remove: (a) => {
            const all = tracksOf(o);
            const i = all.findIndex((t) => t === a[0]);
            if (i < 0) throw new BpyError('RuntimeError', `Error: NlaTrack is not one of ${o.name}`);
            all.splice(i, 1);
            p.s.blend.stale = true;
          }
        })
    }
  } satisfies Struct<Animated>,

  NlaTrack: {
    props: {
      name: text('name'),
      mute: animated(flag('mute')),
      lock: flag('lock'),
      is_solo: animated({
        get: (o) => o.solo,
        set: (o, v, p) => {
          const solo = bool(v, p.what);
          for (const t of tracksOf(ownerOf(p, o))) t.solo = solo && t === o;
        }
      }),
      select: fixed(true, bool),
      active: always(false)
    },
    lists: {
      strips: (o, p) =>
        objects(o.strips, (x) => p.s.ref(x, 'NlaStrip'), (x) => x.name, {
          new: (a) => {
            const name = str(a[0], 'name');
            if (typeof a[1] !== 'number' || !Number.isInteger(a[1])) throw new BpyError('TypeError', `NlaStrips.new(): error with argument 2, "start" -  Function.start expected an int type, not ${pyType(a[1])}`);
            if (a[2] === undefined) throw new BpyError('TypeError', 'NlaStrips.new(): required parameter "action" not specified');
            const action = argument(a[2], Action, 'Action', 'NlaStrips.new()', 'action');
            const owner = ownerOf(p, o);
            const slots = action.slots.filter((x) => suits(x, owner));
            const own = slots.find((x) => x.name === (owner instanceof Mesh ? owner.keyName : owner.name)) ?? slots.find((_x, _i, [, second]) => !second);
            p.s.blend.stale = true;
            return p.s.ref(newStrip(owner, o, name, a[1], action, own), 'NlaStrip');
          },
          remove: (a) => {
            o.strips = o.strips.filter((x) => x !== a[0]);
            p.s.blend.stale = true;
          }
        })
    }
  } satisfies Struct<NlaTrack>,

  NlaStrip: {
    props: {
      name: text('name'),
      type: always('CLIP'),
      action: { get: (o, p) => p.s.id(o.action) },
      action_slot: {
        get: (o, p) => {
          const slot = slotOfStrip(o);
          return slot ? p.s.ref(slot, 'ActionSlot') : null;
        },
        set: (o, v) => {
          const slot = slotArg(v, o.action);
          if (!slot) throw new BpyError('TypeError', `${ASSIGN} NlaStrip.action_slot expected a slot of its action`);
          o.slot = slot.handle;
        }
      },
      frame_start: placedAt('frame_start', (o) => o.start),
      frame_end: placedAt('frame_end', stripEnd),
      frame_start_ui: animated(float('start')),
      action_frame_start: animated(float('from')),
      action_frame_end: animated(float('to')),
      scale: animated(float('scale', 0.0001, 1000)),
      repeat: animated(float('repeat', 0.1, 1000)),
      extrapolation: animated(choice('extrapolation', EXTRAPOLATIONS)),
      mute: animated(flag('mute')),
      select: fixed(true, bool),
      blend_type: animated({ get: (o) => o.blend ?? 'REPLACE', set: (o, v) => (o.blend = enumOf(v, NLA_BLENDS, ASSIGN)) }),
      influence: animated(keyedValue('influence')),
      use_animated_influence: animated(keyedUse('influence')),
      strip_time: animated(keyedValue('time')),
      use_animated_time: animated(keyedUse('time')),
      blend_in: animated(blends('blendIn')),
      blend_out: animated(blends('blendOut')),
      use_auto_blend: onlyAs('strip.use_auto_blend', false, 'Set blend_in and blend_out.'),
      use_reverse: animated({ get: (o) => o.reverse === true, set: (o, v, p) => (o.reverse = bool(v, p.what)) })
    },
    methods: {
      keyframe_insert: (o, a, kw, p) => {
        const path = str(a[0] ?? kw.data_path, 'data_path');
        const key = path === 'influence' ? 'influence' : path === 'strip_time' ? 'time' : undefined;
        if (!key) throw unsupported(`Keying ${path} of an NLA strip`, "Key its 'influence', after strip.use_animated_influence = True, or its 'strip_time', after strip.use_animated_time = True.");
        const keyed = o[key];
        if (!keyed?.used) throw new BpyError('RuntimeError', `Error: ${path} of an NLA strip is keyed where strip.use_animated_${key} is True`);
        const { frameCurrent, subframe } = p.s.blend.scene;
        insertKey((keyed.curve ??= { path, index: 0, keys: [] }), typeof kw.frame === 'number' ? kw.frame : frameCurrent + subframe, keyed.value);
        p.s.blend.stale = true;
        return true;
      }
    },
    lists: { fcurves: (o, p) => objects([o.influence?.curve, o.time?.curve].filter((c) => c !== undefined), (c) => p.s.ref(c, 'FCurve'), undefined, {}) }
  } satisfies Struct<NlaStrip>,

  Action: datablock<Action>((b, name) => b.newAction(name), {
    props: {
      frame_range: { get: (o, p) => p.bound('Vector', frameRange(o.slots.flatMap((x) => x.curves ?? []))) },
      curve_frame_range: { get: (o, p) => p.bound('Vector', frameRange(o.slots.flatMap((x) => x.curves ?? []))) },
      is_action_layered: always(true),
      is_action_legacy: always(false),
      is_empty: { get: (o) => !o.slots.length && o.layer === null }
    },
    methods: {
      fcurve_ensure_for_datablock: (o, a, kw, p) => {
        const of = a[0] ?? kw.datablock;
        const ref = refOf(p.raw);
        const obj = (ref && whereIs(p.s.blend, ref, of)?.o) ?? argument(of, Obj, 'ID', 'Action.fcurve_ensure_for_datablock()', 'datablock');
        if (obj.animation?.action !== o) throw new BpyError('RuntimeError', `Invalid Input Error: Assign action "${o.name}" to "${obj instanceof Mesh ? obj.keyName : obj.name}" before calling this function`);
        return curveIn(p, ensureCurves(p.s.blend, obj), a[1] ?? kw.data_path, kw.index, true);
      }
    },
    lists: {
      slots: (o, p) =>
        slots(p, o.slots, {
          new: (a) => {
            const kind = SLOTS[String(a[0])];
            if (!kind) throw unsupported(`An action's slot for ${String(a[0])}`, `Use one of: ${Object.keys(SLOTS).join(', ')}.`);
            return p.s.ref(newSlot(o, str(a[1], 'name'), kind), 'ActionSlot');
          },
          remove: (a) => {
            o.slots = o.slots.filter((x) => x !== a[0]);
            p.s.blend.stale = true;
          }
        }),
      layers: (o, p) => ({
        size: o.layer === null ? 0 : 1,
        item: () => p.s.ref(o, 'ActionLayer'),
        key: () => o.layer ?? '',
        ops: {
          new: (a) => {
            if (o.layer !== null) throw new BpyError('RuntimeError', 'Error: An Action may not have more than one layer');
            o.layer = str(a[0], 'name');
            return p.s.ref(o, 'ActionLayer');
          }
        }
      })
    }
  }),

  ActionLayer: {
    props: { name: { get: (o) => o.layer, set: (o, v, p) => (o.layer = str(v, p.what)) } },
    lists: {
      strips: (o, p) => ({
        size: o.strip ? 1 : 0,
        item: () => p.s.ref(o, 'ActionKeyframeStrip'),
        ops: {
          new: () => {
            if (o.strip) throw new BpyError('RuntimeError', 'Error: A layer may not have more than one strip');
            o.strip = true;
            return p.s.ref(o, 'ActionKeyframeStrip');
          }
        }
      })
    }
  } satisfies Struct<Action>,

  ActionKeyframeStrip: {
    props: { type: always('KEYFRAME') },
    methods: {
      channelbag: (o, a, kw, p) => {
        const slot = slotArg(a[0] ?? kw.slot, o);
        if (!slot) throw new BpyError('RuntimeError', 'Error: Cannot return channelbag when slot is None');
        if (a[1] === true || kw.ensure === true) bagOf(o, slot);
        return slot.curves && p.s.ref(slot, 'ActionChannelbag');
      }
    },
    lists: { channelbags: (o, p) => objects(o.slots.filter((x) => x.curves), (x) => p.s.ref(x, 'ActionChannelbag'), undefined, {}) }
  } satisfies Struct<Action>,

  ActionSlot: {
    props: {
      identifier: { get: identifier },
      name_display: { get: (o) => o.name },
      handle: { get: (o) => o.handle },
      target_id_type: { get: (o) => Object.entries(SLOTS).find(([, k]) => k === o.kind)?.[0] ?? 'UNSPECIFIED' }
    }
  } satisfies Struct<ActionSlot>,

  ActionChannelbag: {
    props: { slot: { get: (o, p) => p.s.ref(o, 'ActionSlot') }, slot_handle: { get: (o) => o.handle } },
    lists: {
      fcurves: (o, p) => {
        const curves = o.curves ?? [];
        return objects(curves, (c) => p.s.ref(c, 'FCurve'), undefined, {
          find_curve: (a) => curveIn(p, curves, a[0], a[1], false),
          new: (a) => {
            if (curveIn(p, curves, a[0], a[1], false)) throw new BpyError('RuntimeError', `Error: F-Curve '${String(a[0])}[${Number(a[1] ?? 0)}]' already exists in this channelbag`);
            return curveIn(p, curves, a[0], a[1], true);
          },
          ensure: (a) => curveIn(p, curves, a[0], a[1], true),
          remove: (a) => {
            o.curves = curves.filter((c) => c !== a[0]);
            p.s.blend.stale = true;
          },
          clear: () => {
            o.curves = [];
            p.s.blend.stale = true;
          }
        });
      }
    }
  } satisfies Struct<ActionSlot>,

  FCurve: {
    props: {
      data_path: { get: (o) => o.path },
      array_index: { get: (o) => o.index },
      extrapolation: animated({
        get: (o) => o.extrapolation ?? 'CONSTANT',
        set: (o, v) => {
          if (enumOf(v, ['CONSTANT', 'LINEAR'], ASSIGN) === 'LINEAR') o.extrapolation = 'LINEAR';
          else delete o.extrapolation;
        }
      }),
      auto_smoothing: animated({
        get: (o) => o.smoothing ?? 'CONT_ACCEL',
        set: (o, v) => {
          if (enumOf(v, ['NONE', 'CONT_ACCEL'], ASSIGN) === 'NONE') o.smoothing = 'NONE';
          else delete o.smoothing;
        }
      }),
      is_valid: always(true),
      is_empty: { get: (o) => !o.keys.length },
      mute: animated({ get: (o) => o.mute === true, set: (o, v, p) => (o.mute = bool(v, p.what)) })
    },
    methods: {
      evaluate: (o, a, kw) => f32(sampler(o)(num(a[0] ?? kw.frame, 'frame'))),
      range: (o) => mathValue('Vector', frameRange([o])),
      update: (o, _a, _kw, p) => {
        settle(o);
        p.s.blend.stale = true;
      }
    },
    lists: {
      modifiers: (o, p) =>
        objects(o.modifiers ?? [], (x) => p.s.ref(x, modifierClass(x.type)), (x) => x.name, {
          new: (a) => {
            const m = newModifier(o, enumOf(a[0], FMODIFIERS, 'FCurveModifiers.new(): error with argument 1, "type" - '));
            p.s.blend.stale = true;
            return p.s.ref(m, modifierClass(m.type));
          },
          remove: (a) => {
            o.modifiers = o.modifiers?.filter((x) => x !== a[0]);
            p.s.blend.stale = true;
          }
        }),
      keyframe_points: (o, p) =>
        objects(o.keys, (k) => p.s.ref(k, 'Keyframe'), undefined, {
          insert: (a) => {
            p.s.blend.stale = true;
            return p.s.ref(insertKey(o, num(a[0], 'frame'), num(a[1], 'value')), 'Keyframe');
          },
          add: (a) => {
            o.loose = true;
            for (let i = 0; i < int(a[0] ?? 1, 'count'); i++) o.keys.push({ frame: 0, value: 0, interpolation: 'BEZIER' });
          },
          remove: (a) => {
            o.keys = o.keys.filter((k) => k !== a[0]);
            p.s.blend.stale = true;
          },
          clear: () => {
            o.keys = [];
            p.s.blend.stale = true;
          },
          foreach_get: (a) => {
            if (a[0] !== 'co') throw unsupported(`keyframe_points.foreach_get("${String(a[0])}")`, 'Supported: co.');
            return o.keys.flatMap((k) => [k.frame, k.value]);
          },
          foreach_set: (a) => {
            if (a[0] !== 'co') throw unsupported(`keyframe_points.foreach_set("${String(a[0])}")`, 'Supported: co. Set interpolation on each key.');
            const values = floats(a[1], o.keys.length * 2, 'foreach_set(attr, seq)');
            o.keys.forEach((k, i) => Object.assign(k, { frame: at(values, i * 2), value: at(values, i * 2 + 1) }));
            o.loose = true;
            p.s.blend.stale = true;
          }
        })
    }
  } satisfies Struct<FCurve>,

  Keyframe: {
    props: {
      co: animated({
        get: (o, p) => p.bound('Vector', [o.frame, o.value]),
        set: (o, v, p) => {
          const [frame = 0, value = 0] = floats(v, 2, ASSIGN);
          Object.assign(o, { frame, value });
          for (const x of p.s.blend.actions) for (const slot of x.slots) for (const c of slot.curves ?? []) c.loose ||= c.keys.includes(o);
        }
      }),
      interpolation: animated(choice('interpolation', INTERPOLATIONS)),
      handle_left_type: animated(handleKind('left')),
      handle_right_type: animated(handleKind('right')),
      handle_left: animated(handlePlace('left')),
      handle_right: animated(handlePlace('right')),
      easing: animated({ get: (o) => o.easing ?? 'AUTO', set: (o, v) => (o.easing = enumOf(v, EASINGS, ASSIGN)) }),
      back: animated(eases('back', BACK)),
      amplitude: animated(eases('amplitude', AMPLITUDE)),
      period: animated(eases('period', PERIOD)),
      type: always('KEYFRAME')
    }
  } satisfies Struct<Key>,

  ...Object.fromEntries(FMODIFIERS.map((type): [string, Struct<FModifier>] => [modifierClass(type), { props: modifierProps(type), ...(type === 'ENVELOPE' && { lists: { control_points: controlPoints } }) }])),
  FModifierEnvelopeControlPoint: { props: { frame: animated(float('frame')), min: animated(float('min')), max: animated(float('max')) } } satisfies Struct<EnvelopePoint>,

  Preferences: { props: { edit: { get: (o, p) => p.s.ref(o, 'PreferencesEdit') } } } satisfies Struct<Session['preferences']>,

  PreferencesEdit: {
    props: {
      keyframe_new_interpolation_type: choice('interpolation', INTERPOLATIONS),
      keyframe_new_handle_type: onlyAs('keyframe_new_handle_type', 'AUTO_CLAMPED', 'Leave the handles automatic.')
    }
  } satisfies Struct<Session['preferences']>
};
