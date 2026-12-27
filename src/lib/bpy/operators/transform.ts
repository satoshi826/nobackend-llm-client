// bpy.ops.transform: moves, turns and scales the selected objects, or in edit mode the selected vertices, as Blender does without its window
import type { Session } from '../api';
import { cornerTurn, shellFactor, type BMVert } from '../bmesh';
import { add, at, axisAngleToQuat, cross, dot, f32v, invert, length, mul, normalize, normalMatrix, quatToMat, scale, scaling, sub, transformDir, transformPoint, translation, UP, type Mat4, type Vec3 } from '../math';
import { objectsInMode } from '../mode';
import { rotationOf, turnTo } from '../placed';
import { Mesh, unsupported, type Obj } from '../scene';
import { bool, sequence, vec3 } from '../values';
import type { OpArgs } from './args';
import { moveObject } from './move';
import { CANCELLED, editedMeshes, FINISHED, pollFailed, type OpFn } from './operator';

const AXES: Vec3[] = [[1, 0, 0], [0, 1, 0], UP];
const ORIENTATIONS = ['GLOBAL', 'LOCAL', 'NORMAL', 'GIMBAL', 'VIEW', 'CURSOR', 'PARENT'] as const;

/** The directions along which an operator measures, as the rows of a matrix: the same for all, or each object's own */
type Axes = Vec3[] | ((o: Obj) => Vec3[]);

const ownAxes = (o: Obj): Vec3[] => AXES.map((x) => normalize(transformDir(o.matrixWorld, x)));

/** The axes asked for. NORMAL is refused where what is done differs between directions across it: `across` says so */
function axesOf(s: Session, a: OpArgs, moved: Moved[], across: boolean): Axes {
  const asked = a.kw.orient_type !== undefined;
  const type = a.enum('orient_type', ORIENTATIONS, 'GLOBAL', ['GLOBAL', 'LOCAL', 'NORMAL']);
  const given = a.take('orient_matrix');
  // The axes given are those of a kind of orientation, and count where it is the one asked for
  const counts = asked === (a.kw.orient_matrix_type !== undefined);
  if (a.enum('orient_matrix_type', ORIENTATIONS, 'GLOBAL') === type && counts && given !== undefined) return sequence(given, 3, 'orient_matrix').map((r) => vec3(r, 'orient_matrix'));
  if (type === 'GLOBAL') return AXES;
  // Those of one object moved alone are the active one's, which it need not be
  const { active } = s.blend.viewLayer;
  if (type === 'LOCAL' || s.blend.mode !== 'EDIT') return moved.length > 1 || s.blend.mode === 'EDIT' ? ownAxes : active ? ownAxes(active) : AXES;
  const normals = objectsInMode(s.blend).flatMap((o) => (o.data instanceof Mesh ? (o.data.edit?.faces.all ?? []) : []).flatMap((f) => (f.select ? [transformDir(normalMatrix(o.matrixWorld), f.normal)] : [])));
  const normal = normalize(normals.reduce<Vec3>(add, [0, 0, 0]));
  if (across || !length(normal)) throw unsupported(`${a.op}(orient_type='NORMAL') other than along the normal of selected faces`, "Give it in global axes: orient_type='GLOBAL'.");
  const side = normalize(cross(normal, Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  return [side, cross(normal, side), normal];
}

/** What a transform moves: a point of an object, whose place in the world it gives and takes */
interface Moved {
  o: Obj;
  v?: BMVert;
  at: Vec3;
  /** How much of the transform it takes */
  part: number;
}

/** The objects a transform moves: not those that move with a selected parent */
function movedObjects(s: Session): Obj[] {
  const chosen = new Set(s.blend.selectedObjects());
  const carried = (o: Obj): boolean => o.parent !== null && (chosen.has(o.parent) || carried(o.parent));
  return [...chosen].filter((o) => !carried(o));
}

const FALLOFF: Record<string, (x: number) => number> = {
  SMOOTH: (x) => 3 * x * x - 2 * x * x * x,
  SPHERE: (x) => Math.sqrt(Math.max(0, 2 * x - x * x)),
  ROOT: Math.sqrt,
  INVERSE_SQUARE: (x) => x * (2 - x),
  SHARP: (x) => x * x,
  LINEAR: (x) => x,
  CONSTANT: () => 1
};

/** Everything the operator moves, and what is around it, with proportional editing */
function movedBy(s: Session, a: OpArgs): Moved[] {
  const wide = a.bool('use_proportional_edit', false);
  const falloff = a.enum('proportional_edit_falloff', [...Object.keys(FALLOFF), 'RANDOM'], 'SMOOTH', wide ? Object.keys(FALLOFF) : undefined);
  const size = a.num('proportional_size', 1, 1e-6);
  a.any('use_proportional_projected');
  if (a.bool('use_proportional_connected', false) && wide) throw unsupported(`${a.op}(use_proportional_connected=True)`, 'Leave it out: every vertex within proportional_size moves then.');
  if (s.blend.mode !== 'EDIT') {
    if (wide) throw unsupported(`${a.op}(use_proportional_edit=True) on objects`, 'Move each object by its own share: obj.location.');
    return movedObjects(s).map((o) => ({ o, at: transformPoint(o.matrixWorld, [0, 0, 0]), part: 1 }));
  }
  const all = objectsInMode(s.blend).flatMap((o) => (o.data instanceof Mesh ? (o.data.edit?.verts.all ?? []) : []).map((v): Moved => ({ o, v, at: transformPoint(o.matrixWorld, v.co), part: Number(v.select) })));
  const chosen = all.filter((m) => m.part);
  if (!wide) return chosen;
  const curve = FALLOFF[falloff] ?? ((x) => x);
  for (const m of all) if (!m.part) {
    const near = chosen.reduce((d, c) => Math.min(d, length(sub(c.at, m.at))), Infinity);
    if (near < size) m.part = curve(1 - near / size);
  }
  return all.filter((m) => m.part);
}

/** The middle of the box around them, which is what operators turn about without Blender's window, whatever the pivot set */
const middle = (of: Moved[]): Vec3 => {
  const span = (k: number) => of.map((m) => at(m.at, k)).reduce(([lo, hi], x) => [Math.min(lo, x), Math.max(hi, x)] as const, [Infinity, -Infinity] as const);
  const half = (k: number) => (span(k)[0] + span(k)[1]) / 2;
  return [half(0), half(1), half(2)];
};
/** A place in the world in the space a point moves in: its mesh's own, or the world for an object */
const inside = ({ o, v }: Moved, p: Vec3): Vec3 => (v ? transformPoint(invert(o.matrixWorld), p) : p);
const outside = ({ o, v }: Moved, p: Vec3): Vec3 => (v ? transformPoint(o.matrixWorld, p) : p);
const about = (p: Vec3, m: Mat4): Mat4 => mul(mul(translation(p), m), translation(scale(p, -1)));
/** A matrix done along some axes of unit length */
function along([x = UP, y = UP, z = UP]: Vec3[], m: Mat4): Mat4 {
  const axes: Mat4 = [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, 0, 0, 0, 1];
  return mul(mul(axes, m), invert(axes));
}
const axesFor = (axes: Axes, o: Obj): Vec3[] => (typeof axes === 'function' ? axes(o) : axes);
/** What an operator does: where it puts each point, and how it turns or scales an object besides */
interface Change {
  to: (m: Moved) => Vec3;
  object?: (o: Obj) => void;
}
/** An operator with what all of them take: runs over what is selected, about its middle unless a place is given */
const transform =
  (work: (s: Session, a: OpArgs, pivot: Vec3, chosen: Moved[]) => Change): OpFn =>
  (s, a) => {
    const { mode } = s.blend;
    if (mode === 'POSE') throw unsupported(`${a.op} on the bones of a pose`, 'Set the pose on the bones: rig.pose.bones[name].rotation_euler, location and scale.');
    if (mode === 'EDIT') editedMeshes(s, a.op);
    for (const k of ['cursor_transform', 'texture_space', 'use_automerge_and_split']) a.onlyDefault(k, false, 'Leave it off.');
    const moved = movedBy(s, a);
    const chosen = moved.filter((m) => !m.v || m.v.select);
    if (chosen.length) {
      const center = a.take('center_override');
      const { to, object } = work(s, a, center === undefined ? middle(chosen) : vec3(center, 'center_override'), chosen);
      const places = moved.map(to);
      moved.forEach(({ o, v, at }, i) => {
        const place = places[i] ?? at;
        if (v) v.co = f32v(transformPoint(invert(o.matrixWorld), place));
        else {
          moveObject(o, sub(place, at));
          object?.(o);
        }
      });
      for (const o of new Set(moved.map((m) => m.o))) if (o.data instanceof Mesh) o.data.edit?.normalUpdate();
    }
    // The rest say how the mouse, the view and snapping take part
    for (const k of a.remaining()) a.any(k);
    return chosen.length ? FINISHED : CANCELLED;
  };

/** The axes that take part, where some are named: constraint_axis */
const constrained = (a: OpArgs): boolean[] => (a.kw.constraint_axis === undefined ? [false, false, false] : sequence(a.take('constraint_axis'), 3, 'constraint_axis').map((x) => bool(x, 'constraint_axis')));

const resize = transform((s, a, pivot, chosen) => {
  const by = a.vec('value', [1, 1, 1]);
  a.any('mouse_dir_constraint');
  const axes = axesOf(s, a, chosen, by[0] !== by[1]);
  const scaled = (o: Obj, part: number) => along(axesFor(axes, o), scaling([1 + (by[0] - 1) * part, 1 + (by[1] - 1) * part, 1 + (by[2] - 1) * part]));
  return {
    to: ({ o, at, part }) => transformPoint(about(pivot, scaled(o, part)), at),
    // An object has no shear: each of its axes takes the length the scale gives it
    object: (o) => {
      const m = scaled(o, 1);
      const [x = 1, y = 1, z = 1] = ownAxes(o).map((axis) => {
        const long = transformDir(m, axis);
        return length(long) * (dot(long, axis) < 0 ? -1 : 1);
      });
      o.scale = f32v([o.scale[0] * x, o.scale[1] * y, o.scale[2] * z]);
    }
  };
});

const rotate = transform((s, a, pivot, chosen) => {
  const value = a.num('value', 0);
  const which = { X: 0, Y: 1, Z: 2 } as const;
  const k = which[a.enum('orient_axis', ['X', 'Y', 'Z'], 'Z')];
  const axes = axesOf(s, a, chosen, k !== 2);
  const { active } = s.blend.viewLayer;
  // One axis for all: with each object's own axes, the active one's
  const turn = (o: Obj, part: number) => quatToMat(axisAngleToQuat(axesFor(axes, active ?? o)[k] ?? UP, value * part));
  return {
    to: ({ o, at, part }) => transformPoint(about(pivot, turn(o, part)), at),
    object: (o) => {
      // The turn as its parent sees it
      const parent = around(o);
      turnTo(o, mul(mul(mul(invert(parent), turn(o, 1)), parent), rotationOf(o)));
    }
  };
});
/** What an object's own place is in: its parent's turn and scale */
function around(o: Obj): Mat4 {
  const m = mul(o.matrixWorld, invert(o.matrixBasis));
  return m.map((x, i) => (i % 4 === 3 && i < 12 ? 0 : x));
}

export const TRANSFORM_OPS: Record<string, OpFn> = {
  'transform.translate': transform((s, a, _pivot, chosen) => {
    const value = a.vec('value', [0, 0, 0]);
    const axes = axesOf(s, a, chosen, value[0] !== 0 || value[1] !== 0);
    return { to: ({ o, at: from, part }) => axesFor(axes, o).reduce((sum, x, i) => add(sum, scale(x, at(value, i) * part)), from) };
  }),
  'transform.resize': resize,
  'transform.rotate': rotate,
  'transform.mirror': transform((s, a, pivot, chosen) => {
    const on = constrained(a);
    const axes = axesOf(s, a, chosen, on[0] !== on[1]);
    const [x = 1, y = 1, z = 1] = on.map((is) => (is ? -1 : 1));
    const flip = scaling([x, y, z]);
    return {
      to: ({ o, at }) => transformPoint(about(pivot, along(axesFor(axes, o), flip)), at),
      object: (o) => {
        const parent = around(o);
        turnTo(o, mul(mul(mul(mul(invert(parent), along(axesFor(axes, o), flip)), parent), rotationOf(o)), flip));
        o.scale = f32v([o.scale[0] * x, o.scale[1] * y, o.scale[2] * z]);
      }
    };
  }),
  // By a distance in the mesh's own space
  'transform.push_pull': transform((_s, a, pivot) => {
    const by = a.num('value', 0);
    return {
      to: (m) => {
        const from = inside(m, m.at);
        return outside(m, add(from, scale(normalize(sub(inside(m, pivot), from)), by * m.part)));
      }
    };
  }),
  'transform.tosphere': transform((_s, a, pivot, chosen) => {
    const by = a.num('value', 0, 0, 1);
    const radius = chosen.reduce((sum, m) => sum + length(sub(inside(m, m.at), inside(m, pivot))), 0) / chosen.length;
    return {
      to: (m) => {
        const middle = inside(m, pivot);
        const from = sub(inside(m, m.at), middle);
        const f = by * m.part;
        return outside(m, add(middle, scale(from, 1 - f + (f * radius) / (length(from) || 1))));
      }
    };
  }),
  'transform.vertex_random': (s, a) => {
    if (s.blend.mode !== 'EDIT') throw pollFailed(a.op);
    const [offset, uniform, normal] = [a.num('offset', 0), a.num('uniform', 0, 0, 1), a.num('normal', 0, 0, 1)];
    const random = randoms(a.int('seed', 0, 0));
    a.any('wait_for_input');
    const verts = editedMeshes(s, a.op).map(({ bm }) => ({ bm, own: bm.verts.all.filter((v) => v.select) }));
    for (const { bm, own } of verts) {
      for (const v of own) {
        const [z, turn, far] = [random.next().value * 2 - 1, random.next().value * 2 * Math.PI, random.next().value];
        const side = Math.sqrt(1 - z * z);
        const way: Vec3 = [side * Math.cos(turn), side * Math.sin(turn), z];
        // Nearer to the normal by its share of the angle between them, on the side it goes to
        const onto = scale(v.normal, dot(way, v.normal) < 0 ? -1 : 1);
        const apart = Math.acos(Math.min(1, dot(way, onto)));
        const nearer = apart > 1e-6 ? add(scale(way, Math.sin((1 - normal) * apart) / Math.sin(apart)), scale(onto, Math.sin(normal * apart) / Math.sin(apart))) : way;
        v.co = f32v(add(v.co, scale(nearer, offset * (uniform + (1 - uniform) * far))));
      }
      bm.normalUpdate();
    }
    return verts.some(({ own }) => own.length) ? FINISHED : CANCELLED;
  },
  // Along each vertex's normal, by a distance in the mesh's own space
  'transform.shrink_fatten': transform((s, a) => {
    if (s.blend.mode !== 'EDIT') throw pollFailed(a.op);
    const by = a.num('value', 0);
    const even = a.bool('use_even_offset', false);
    return {
      to: ({ o, v, at, part }) => {
        if (!v) return at;
        const own = s.blend.selectMode.includes('FACE') ? v.faces.filter((f) => f.select) : [];
        const turns = (own.length ? own : v.faces).map((face) => cornerTurn({ face, i: face.verts.indexOf(v) }));
        const normal = own.length ? normalize(turns.reduce<Vec3>((sum, [angle, n]) => add(sum, scale(n, angle)), [0, 0, 0])) : v.normal;
        return transformPoint(o.matrixWorld, add(v.co, scale(normal, by * part * (even ? shellFactor(turns, normal) : 1))));
      }
    };
  })
};

/** Numbers from 0 up to 1 that look random, the same each time for one seed */
function* randoms(seed: number): Generator<number, never> {
  for (let state = seed; ; ) {
    state = (state + 0x6d2b79f5) | 0;
    let x = Math.imul(state ^ (state >>> 15), 1 | state);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    yield ((x ^ (x >>> 14)) >>> 0) / 2 ** 32;
  }
}

/** An operator made of one that makes copies and one that moves them, each with its arguments in a dictionary of its own */
export const withMove =
  (make: string, move: string, run: OpFn): OpFn =>
  (s, a) => {
    const first = a.part(make);
    const second = a.part(move);
    const made = run(s, first);
    first.done();
    if (made !== CANCELLED) TRANSFORM_OPS[move]?.(s, second);
    return made;
  };
