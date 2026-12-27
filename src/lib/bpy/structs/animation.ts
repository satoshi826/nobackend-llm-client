// Actions and what is in them: slots, F-curves, keys; and the preferences for new keys
import { assignAction, bagOf, checkPath, curvesOf, ensureCurves, frameRange, insertKey, INTERPOLATIONS, keyedPath, movedBy, newSlot, sampler, settle, slotMoves, slotOf, suits, type Moved } from '../animation';
import type { Session } from '../api';
import { at, f32 } from '../math';
import { EXTRAPOLATIONS, newStrip, newTrack, slotOfStrip, stripEnd, tracksOf } from '../nla';
import { Action, BpyError, CYCLE_MODES, Mesh, Obj, unsupported, type ActionSlot, type Animated, type Cycles, type FCurve, type Key, type NlaStrip, type NlaTrack } from '../scene';
import { argument, ASSIGN, bool, enumOf, floats, int, mathValue, num, pointer, pyType, refOf, str } from '../values';
import { always, choice, datablock, fixed, flag, float, integer, objects, onlyAs, text, type List, type Place, type Prop, type Struct } from './struct';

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
export const insertKeys = (p: Place, o: Animated, a: unknown[], kw: Record<string, unknown>, within?: string): boolean => {
  const { path, values, items, frame } = keyArgs(p, o, a, kw, 'bpy_struct.keyframe_insert()', within);
  const curves = ensureCurves(p.s.blend, o);
  for (const index of items) {
    let curve = curves.find((c) => c.path === path && c.index === index);
    if (!curve) curves.push((curve = { path, index, keys: [] }));
    insertKey(curve, frame, at(values, index));
  }
  return true;
};
export const deleteKeys = (p: Place, o: Animated, a: unknown[], kw: Record<string, unknown>, within?: string): boolean => {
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

const PREFIX: Record<Moved, string> = { object: 'OB', shapes: 'KE', curve: 'CU' };
const identifier = (x: ActionSlot): string => `${PREFIX[slotMoves(x)]}${x.name}`;
const slots = (p: Place, list: ActionSlot[], ops?: List['ops']): List => objects(list, (x) => p.s.ref(x, 'ActionSlot'), identifier, ops);
const slotArg = (v: unknown, action: Action | null | undefined): ActionSlot | undefined => action?.slots.find((x) => x === v);
/** The curve of a path and index among these, made when asked to */
const curveIn = (p: Place, curves: FCurve[], moved: Moved, v: unknown, i: unknown, make: boolean): unknown => {
  const path = str(v, 'data_path');
  const index = i === undefined || i === null ? 0 : int(i, 'index');
  let c = curves.find((x) => x.path === path && x.index === index);
  if (!c && make) {
    checkPath(path, 'fcurves.new()', moved);
    curves.push((c = { path, index, keys: [] }));
  }
  return c ? p.s.ref(c, 'FCurve') : null;
};

/** The handles of a key, which are automatic: both sides are of the kind it has */
const handles = (name: string): Prop<Key> => ({
  get: (o) => (o.free ? 'AUTO' : 'AUTO_CLAMPED'),
  set: (o, v) => {
    if (v !== (o.free ? 'AUTO' : 'AUTO_CLAMPED')) throw unsupported(`keyframe.${name} = ${JSON.stringify(v)}`, 'Leave the handles automatic, and add keys to shape the curve.');
  }
});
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
          if (slot && !suits(slot, o)) throw new BpyError('RuntimeError', `Error: This slot (${identifier(slot)}) is not suitable for this data-block type (${PREFIX[movedBy(o)]})`);
          o.animation = { ...o.animation, action, slot: slot?.handle ?? 0, last: slot?.name ?? o.animation?.last };
        }
      },
      action_suitable_slots: { get: (o, p) => (o.animation?.action?.slots ?? []).filter((x) => suits(x, o)).map((x) => p.s.ref(x, 'ActionSlot')) },
      use_nla: onlyAs('animation_data.use_nla', true, 'Mute the tracks instead: track.mute = True.'),
      action_influence: onlyAs('animation_data.action_influence', 1, 'Leave it out.'),
      action_blend_type: onlyAs('animation_data.action_blend_type', 'REPLACE', 'Leave it out.'),
      action_extrapolation: onlyAs('animation_data.action_extrapolation', 'HOLD', 'Leave it out.')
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
      blend_type: onlyAs('strip.blend_type', 'REPLACE', 'Leave it out: a strip replaces what is under it.'),
      influence: onlyAs('strip.influence', 1, 'Leave it out.'),
      blend_in: onlyAs('strip.blend_in', 0, 'Leave it out.'),
      blend_out: onlyAs('strip.blend_out', 0, 'Leave it out.'),
      use_auto_blend: onlyAs('strip.use_auto_blend', false, 'Leave it out.'),
      use_reverse: onlyAs('strip.use_reverse', false, 'Key the action the other way round.'),
      use_animated_influence: onlyAs('strip.use_animated_influence', false, 'Leave it out.')
    }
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
        const obj = of instanceof Mesh && refOf(p.raw)?.t === 'Key' ? of : argument(of, Obj, 'Object', 'Action.fcurve_ensure_for_datablock()', 'datablock');
        if (obj.animation?.action !== o) throw new BpyError('RuntimeError', `Invalid Input Error: Assign action "${o.name}" to "${obj instanceof Mesh ? obj.keyName : obj.name}" before calling this function`);
        return curveIn(p, ensureCurves(p.s.blend, obj), movedBy(obj), a[1] ?? kw.data_path, kw.index, true);
      }
    },
    lists: {
      slots: (o, p) =>
        slots(p, o.slots, {
          new: (a) => {
            const moved = a[0] === 'OBJECT' ? 'object' : a[0] === 'KEY' ? 'shapes' : a[0] === 'CURVE' ? 'curve' : undefined;
            if (!moved) throw unsupported(`An action's slot for ${String(a[0])}`, "Use id_type='OBJECT', 'KEY' for shape keys, or 'CURVE'.");
            return p.s.ref(newSlot(o, str(a[1], 'name'), moved), 'ActionSlot');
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
      target_id_type: { get: (o) => (o.shapes ? 'KEY' : o.curve ? 'CURVE' : 'OBJECT') }
    }
  } satisfies Struct<ActionSlot>,

  ActionChannelbag: {
    props: { slot: { get: (o, p) => p.s.ref(o, 'ActionSlot') }, slot_handle: { get: (o) => o.handle } },
    lists: {
      fcurves: (o, p) => {
        const curves = o.curves ?? [];
        return objects(curves, (c) => p.s.ref(c, 'FCurve'), undefined, {
          find_curve: (a) => curveIn(p, curves, slotMoves(o), a[0], a[1], false),
          new: (a) => {
            if (curveIn(p, curves, slotMoves(o), a[0], a[1], false)) throw new BpyError('RuntimeError', `Error: F-Curve '${String(a[0])}[${Number(a[1] ?? 0)}]' already exists in this channelbag`);
            return curveIn(p, curves, slotMoves(o), a[0], a[1], true);
          },
          ensure: (a) => curveIn(p, curves, slotMoves(o), a[0], a[1], true),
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
      extrapolation: onlyAs('fcurve.extrapolation', 'CONSTANT', 'Key the values out to where the motion ends.'),
      is_valid: always(true),
      is_empty: { get: (o) => !o.keys.length },
      mute: onlyAs('fcurve.mute', false, 'Remove the curve instead.')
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
        objects(o.cycles ? [o.cycles] : [], (x) => p.s.ref(x, 'FModifierCycles'), () => 'Cycles', {
          new: (a) => {
            if (a[0] !== 'CYCLES' || o.cycles) throw unsupported(o.cycles ? 'A second modifier on an F-curve' : `fcurve.modifiers.new('${String(a[0])}')`, 'Work out the values in the script and key them.');
            o.cycles = { before: 'REPEAT', after: 'REPEAT', timesBefore: 0, timesAfter: 0 };
            p.s.blend.stale = true;
            return p.s.ref(o.cycles, 'FModifierCycles');
          },
          remove: () => {
            delete o.cycles;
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
      interpolation: animated({
        get: (o) => o.interpolation,
        set: (o, v) => {
          const kind = enumOf(v, ['CONSTANT', 'LINEAR', 'BEZIER', 'SINE', 'QUAD', 'CUBIC', 'QUART', 'QUINT', 'EXPO', 'CIRC', 'BACK', 'BOUNCE', 'ELASTIC'], ASSIGN);
          const kept = INTERPOLATIONS.find((x) => x === kind);
          if (!kept) throw unsupported(`keyframe.interpolation = '${kind}'`, "Use 'BEZIER', 'LINEAR' or 'CONSTANT', and more keys for another way of moving.");
          o.interpolation = kept;
        }
      }),
      handle_left_type: handles('handle_left_type'),
      handle_right_type: handles('handle_right_type'),
      easing: onlyAs('keyframe.easing', 'AUTO', 'Leave it out.'),
      type: always('KEYFRAME')
    }
  } satisfies Struct<Key>,

  FModifierCycles: {
    props: {
      type: always('CYCLES'),
      mode_before: animated(choice('before', CYCLE_MODES)),
      mode_after: animated(choice('after', CYCLE_MODES)),
      cycles_before: animated(integer('timesBefore', 0, 32767)),
      cycles_after: animated(integer('timesAfter', 0, 32767))
    }
  } satisfies Struct<Cycles>,

  Preferences: { props: { edit: { get: (o, p) => p.s.ref(o, 'PreferencesEdit') } } } satisfies Struct<Session['preferences']>,

  PreferencesEdit: {
    props: {
      keyframe_new_interpolation_type: choice('interpolation', ['CONSTANT', 'LINEAR', 'BEZIER', 'SINE', 'QUAD', 'CUBIC', 'QUART', 'QUINT', 'EXPO', 'CIRC', 'BACK', 'BOUNCE', 'ELASTIC']),
      keyframe_new_handle_type: onlyAs('keyframe_new_handle_type', 'AUTO_CLAMPED', 'Leave the handles automatic.')
    }
  } satisfies Struct<Session['preferences']>
};
