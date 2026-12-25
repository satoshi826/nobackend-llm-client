// What objects show beside themselves: a collection, or their children at each of their vertices or faces
import { add, at, cross, invert, length, mul, normalize, polygonArea, scale, sub, transformDir, translation, type Mat4, type Vec3 } from './math';
import type { MeshData } from './mesh';
import type { Obj } from './scene';

/** A turn by its columns, times a size */
const turnBy = (x: Vec3, y: Vec3, z: Vec3, by = 1): Mat4 => [x[0] * by, y[0] * by, z[0] * by, 0, x[1] * by, y[1] * by, z[1] * by, 0, x[2] * by, y[2] * by, z[2] * by, 0, 0, 0, 0, 1];
/** Y along a normal, and Z up */
function alongNormal(n: Vec3): Mat4 {
  const x: Vec3 = length([n[0], n[1], 0]) < 1e-7 ? [1, 0, 0] : normalize(cross(n, [0, 0, 1]));
  return turnBy(x, n, cross(x, n));
}
/** Z along a face's normal, and X along its first edge */
function onFace(me: MeshData, f: number, size: number): Mat4 {
  const n = me.faceNormal(f);
  const [a = [0, 0, 0], b = [0, 0, 0]] = me.facePoints(f);
  const edge = sub(b, a);
  const x = normalize(sub(edge, scale(n, edge[0] * n[0] + edge[1] * n[1] + edge[2] * n[2])));
  return turnBy(x, cross(n, x), n, size);
}

/** Where an object that spreads its children has them: what each place adds to theirs, and how it turns and sizes them. me: its mesh with its modifiers */
export function spots(o: Obj, me: MeshData): { by: Vec3; turn?: Mat4 }[] {
  const world = o.matrixWorld;
  if (o.instanceType === 'VERTS') {
    const normals = o.useInstanceVerticesRotation ? me.vertexNormals() : [];
    return Array.from({ length: me.vertCount }, (_, v) => ({ by: transformDir(world, me.vert(v)), ...(normals[v] && { turn: alongNormal(normals[v]) }) }));
  }
  return Array.from({ length: me.faceCount }, (_, f) => {
    const points = me.facePoints(f);
    const middle = scale(points.reduce<Vec3>((sum, p) => add(sum, p), [0, 0, 0]), 1 / points.length);
    return { by: transformDir(world, middle), turn: onFace(me, f, o.useInstanceFacesScale ? Math.sqrt(polygonArea(points)) * o.instanceFacesScale : 1) };
  });
}
/** Where a child stands at one of them */
export function spotted(world: Mat4, { by, turn }: { by: Vec3; turn?: Mat4 }): Mat4 {
  const m = turn ? mul(world, turn) : [...world];
  for (let k = 0; k < 3; k++) m[k * 4 + 3] = at(world, k * 4 + 3) + at(by, k);
  return m;
}

/** An object as another shows it, and where; group: the same for all of one instance; by: the shown object that shows it, where it is not the first */
export interface Shown {
  of: Obj;
  at: Mat4;
  group: object;
  by?: Shown;
}
/** All that an object shows beside itself, and what those show. objects: where its children are; meshOf: a mesh object's mesh with its modifiers */
export function shownBy(o: Obj, objects: Obj[], meshOf: (o: Obj) => MeshData | undefined): Shown[] {
  const placed = (of: Obj, at: Mat4, group: object): Shown[] => {
    const own: Shown = { of, at, group };
    const moved = mul(at, invert(of.matrixWorld));
    const more = shownBy(of, objects, meshOf);
    for (const x of more) Object.assign(x, { at: mul(moved, x.at), by: x.by ?? own });
    return [own, ...more];
  };
  if (o.instanceType === 'COLLECTION' && o.instanceCollection) {
    const m = mul(o.matrixWorld, translation(scale(o.instanceCollection.instanceOffset, -1)));
    const group = {};
    return o.instanceCollection.allObjects().flatMap((of) => placed(of, mul(m, of.matrixWorld), group));
  }
  const me = o.instanceType === 'NONE' ? undefined : meshOf(o);
  if (!me) return [];
  const below = (x: Obj): Obj[] => objects.filter((c) => c.parent === x).flatMap((c) => [c, ...below(c)]);
  const all = below(o);
  return spots(o, me).flatMap((spot) => {
    const group = {};
    return all.flatMap((of) => placed(of, spotted(of.matrixWorld, spot), group));
  });
}
