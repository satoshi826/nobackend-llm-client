// The trees of mathutils.bvhtree: a mesh as it was when the tree was made
import { BMesh } from '../bmesh';
import { add, at, f32, scale, type Vec3 } from '../math';
import { MeshData } from '../mesh';
import { BpyError, Mesh } from '../scene';
import { TriTree } from '../tri-tree';
import { int, mathValue, vec3, type MathValue } from '../values';
import type { Struct } from './struct';

class Bvh {
  readonly tree: TriTree;
  /** How each face is turned; a tree of an object says how the triangle is */
  private readonly normals: Vec3[] | undefined;
  constructor(me: MeshData, flat: boolean) {
    this.tree = new TriTree(me);
    this.normals = flat ? undefined : me.faceNormals();
  }
  /** Where, how the face there is turned, which face and how far: eight numbers, none when nothing is found */
  answer(tri: number, point: Vec3, far: number): MathValue {
    const face = this.tree.faceOf[tri] ?? -1;
    return mathValue('Vector', face < 0 ? [] : [...point, ...(this.normals ? (this.normals[face] ?? [0, 0, 0]) : this.tree.normal(tri)), face, far].map(f32));
  }
}

/** A tree of a mesh, a bmesh, or vertices and the faces between them */
export function makeBvh(of: unknown, faces: unknown): Bvh {
  if (of instanceof Mesh) return new Bvh(of.data, true);
  if (of instanceof BMesh) return new Bvh(of.toMesh(), false);
  if (faces === undefined) throw new BpyError('TypeError', 'BVHTree.FromBMesh() argument 1 must be BMesh');
  const what = 'BVHTree.FromPolygons()';
  if (!Array.isArray(of) || !Array.isArray(faces)) throw new BpyError('TypeError', `${what}: expected sequences of vertices and polygons`);
  const me = new MeshData();
  for (const v of of) me.addVert(...vec3(v, what));
  me.addFaces(
    faces.map((f) => {
      if (!Array.isArray(f)) throw new BpyError('TypeError', `${what}: each polygon must be a sequence of indices`);
      return f.map((x) => {
        const v = int(x, what);
        if (v < 0 || v >= me.vertCount) throw new BpyError('ValueError', `${what}: index ${v} out of range, ${me.vertCount} vertices`);
        return v;
      });
    })
  );
  return new Bvh(me, false);
}

/** The numbers as Python lays them out: a point, a direction for a ray, how far to look */
const numbers = (given: unknown): number[] => (Array.isArray(given) ? given.map(Number) : []);
const three = (v: number[], from: number): Vec3 => [at(v, from), at(v, from + 1), at(v, from + 2)];

export const bvhStructs = {
  BVHTree: {
    methods: {
      find_nearest: (o, [given]) => {
        const v = numbers(given);
        const { tri, parts, far } = o.tree.nearest(three(v, 0), at(v, 3));
        return o.answer(tri, tri < 0 ? [0, 0, 0] : o.tree.point(tri, parts), far);
      },
      ray_cast: (o, [given]) => {
        const v = numbers(given);
        const [from, way] = [three(v, 0), three(v, 3)];
        const { tri, far } = o.tree.ahead(from, way, at(v, 6));
        return o.answer(tri, add(from, scale(way, far)), far);
      }
    }
  } satisfies Struct<Bvh>
};
