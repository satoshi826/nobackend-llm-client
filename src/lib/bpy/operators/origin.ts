// bpy.ops.object.origin_set: puts an object's origin somewhere in its geometry, or the geometry at the origin
import type { Session } from '../api';
import { moveBone } from '../bones';
import { curveToMesh } from '../curve-mesh';
import { add, cross, dot, f32v, invert, length, normalize, scale, sub, transformDir, transformPoint, translation, type Vec3 } from '../math';
import type { MeshData } from '../mesh';
import { transformMeta } from '../metaball';
import { Armature, BpyError, Curve, Mesh, MetaBall, TextCurve, unsupported, type Obj } from '../scene';
import { CANCELLED, FINISHED, type OpFn } from './operator';
import { moveObject, scaleCurve } from './move';

const CENTERS = ['MEDIAN', 'BOUNDS'] as const;
const TYPES = ['GEOMETRY_ORIGIN', 'ORIGIN_GEOMETRY', 'ORIGIN_CURSOR', 'ORIGIN_CENTER_OF_MASS', 'ORIGIN_CENTER_OF_VOLUME'] as const;
type Kind = (typeof TYPES)[number];

const mean = (points: Vec3[]): Vec3 => scale(points.reduce(add, [0, 0, 0]), 1 / (points.length || 1));
function middle(points: Vec3[]): Vec3 {
  const axis = (k: 0 | 1 | 2): number => {
    const [from, to] = points.reduce(([a, b], p) => [Math.min(a, p[k]), Math.max(b, p[k])], [Infinity, -Infinity]);
    return points.length ? (from + to) / 2 : 0;
  };
  return [axis(0), axis(1), axis(2)];
}
const points = (me: MeshData): Vec3[] => Array.from({ length: me.vertCount }, (_, i) => me.vert(i));

/** The centre of a mesh's surface, or of what it encloses: that of its triangles by their area, or of the pyramids from them to a point by their volume */
function centerOfMass(me: MeshData, solid: boolean): Vec3 {
  const from = mean(points(me));
  let [sum, total]: [Vec3, number] = [[0, 0, 0], 0];
  for (let f = 0; f < me.faceCount; f++) {
    const [first, ...rest] = me.faceVerts(f).map((v) => sub(me.vert(v), from));
    if (!first) continue;
    const face = rest.slice(1).map((c, i) => ({ b: rest[i] ?? c, c }));
    const normal = normalize(face.reduce<Vec3>((n, { b, c }) => add(n, cross(sub(b, first), sub(c, first))), [0, 0, 0]));
    for (const { b, c } of face) {
      const across = cross(sub(b, first), sub(c, first));
      const share = solid ? dot(first, across) : dot(across, normal);
      sum = add(sum, scale(add(add(first, b), c), share / (solid ? 4 : 3)));
      total += share;
    }
  }
  return Math.abs(total) > 1e-12 ? add(from, scale(sum, 1 / total)) : from;
}

/** The places a curve's bounds and mean go by: its points and their handles. The bounds go round each point by its radius */
function curvePoints(c: Curve, wide: boolean): Vec3[] {
  const round = (co: Vec3, r: number): Vec3[] => (wide ? [add(co, [r, r, r]), sub(co, [r, r, r])] : [co]);
  return c.splines.flatMap((s) => [...s.bezierPoints.flatMap((p) => [p.handleLeft, ...round(p.co, p.radius), p.handleRight]), ...s.points.flatMap((p) => round([p.co[0], p.co[1], p.co[2]], p.radius))]);
}

/** The centre of what an object has, in its own space */
function centerOf(o: Obj, type: Kind, by: (typeof CENTERS)[number]): Vec3 {
  const { data } = o;
  const of = by === 'BOUNDS' ? middle : mean;
  if (data instanceof Mesh) return type === 'ORIGIN_CENTER_OF_MASS' || type === 'ORIGIN_CENTER_OF_VOLUME' ? centerOfMass(data.data, type === 'ORIGIN_CENTER_OF_VOLUME') : of(points(data.data));
  // A text has no other centre than that of its bounds, and stays in its plane
  if (data instanceof TextCurve) {
    const [x, y] = middle(points(curveToMesh(data)));
    return [x, y, 0];
  }
  if (data instanceof Curve) return of(curvePoints(data, by === 'BOUNDS'));
  if (data instanceof Armature) return of(data.bones.flatMap((b) => [b.head, b.tail]));
  throw unsupported(`bpy.ops.object.origin_set(type='${type}') on a ${o.type.toLowerCase()} object`, 'Make it a mesh first: bpy.ops.object.convert(target=\'MESH\').');
}

/** Moves what an object has against the object */
function moveData(data: Mesh | Curve | Armature | MetaBall, by: Vec3): void {
  const m = translation(by);
  if (data instanceof Mesh) data.data.transform(m);
  else if (data instanceof TextCurve) [data.offsetX, data.offsetY] = f32v<[number, number]>([data.offsetX + by[0], data.offsetY + by[1]]);
  else if (data instanceof Curve) scaleCurve(data, m, false);
  else if (data instanceof Armature) for (const b of data.bones) moveBone(b, m, false, false);
  else transformMeta(data, m, false);
}

export const ORIGIN_OPS: Record<string, OpFn> = {
  'object.origin_set': (s: Session, a) => {
    if (s.blend.mode === 'EDIT') throw new BpyError('RuntimeError', 'Error: Operation cannot be performed in edit mode');
    const type = a.enum('type', TYPES, 'GEOMETRY_ORIGIN');
    const by = a.enum('center', CENTERS, 'MEDIAN');
    const chosen = s.blend.selectedObjects();
    const moved = new Set<unknown>();
    const shift = (o: Obj, center: Vec3): void => {
      const hung = s.blend.objects.filter((c) => c.parent === o).map((c) => ({ c, world: c.matrixWorld }));
      moveObject(o, transformDir(o.matrixWorld, center));
      // What hangs on it stays where it is, now by a place of its own
      for (const { c, world } of hung) {
        c.settleParent();
        c.matrixBasis = world;
      }
    };
    for (const o of chosen) {
      const { data } = o;
      if (!(data instanceof Mesh || data instanceof Curve || data instanceof Armature || data instanceof MetaBall) || moved.has(data)) continue;
      moved.add(data);
      const center = type === 'ORIGIN_CURSOR' ? transformPoint(invert(o.matrixWorld), s.blend.cursor) : centerOf(o, type, by);
      if (data instanceof TextCurve) center[2] = 0;
      if (!length(center)) continue;
      moveData(data, scale(center, -1));
      if (type === 'GEOMETRY_ORIGIN') continue;
      for (const user of chosen) if (user.data === data) shift(user, center);
    }
    return chosen.length ? FINISHED : CANCELLED;
  }
};
