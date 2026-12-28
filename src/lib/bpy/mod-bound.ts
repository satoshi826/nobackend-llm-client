// The Surface Deform and Mesh Deform modifiers: a mesh follows another that it was bound to, as clothes follow a body
// or a figure its cage. What binding worked out comes with a .blend file; bpy does not bind
import { influence } from './influence';
import { add, at, invert, mul, polygonNormal, scale, sub, transformDir, transformPoint, type Mat4, type Vec3 } from './math';
import type { MeshData } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { Obj } from './scene';

/** What the setting `bound` of a Surface Deform modifier holds */
export interface SurfaceBind {
  /** From the target's space to the mesh's */
  matrix: Mat4;
  /** How many vertices the mesh had, and vertices and faces the target */
  counts: [verts: number, target: number, faces: number];
  /** One after another: the vertex, the mode, how far it is along the face's normal, how much this counts, and how many vertices the face has; then these, and what each corner weighs */
  parts: Float32Array;
}
/** How a place on a face is made of its corners: of the first three, of all, or of the first two and the middle */
const [WHOLE, MIDDLE] = [1, 2];
export const weightsIn = (mode: number, corners: number): number => (mode === WHOLE ? corners : 3);

/** And that of a Mesh Deform modifier: all in the world's space */
export interface CageBind {
  /** The cage's matrix, and where its vertices were */
  matrix: Mat4;
  cage: Float32Array;
  /** Where each vertex's parts start, and the end of the last; each part a vertex of the cage and how much it counts */
  starts: Float32Array;
  parts: Float32Array;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
export const isSurfaceBind = (v: unknown): v is SurfaceBind => isRecord(v) && 'counts' in v;
export const isCageBind = (v: unknown): v is CageBind => isRecord(v) && 'cage' in v;

export function surfaceDeform(me: MeshData, s: Settings, ctx: EvalContext, o: Obj): MeshData {
  const [target, bound] = [s.get('target'), s.get('bound')];
  const by = target instanceof Obj && target !== o ? ctx.ownMeshOf(target) : null;
  // One that has other vertices now is bound no more
  if (!by || !isSurfaceBind(bound) || String(bound.counts) !== String([me.vertCount, by.vertCount, by.faceCount])) return me;
  const { matrix, parts } = bound;
  const to = new Map<number, Vec3>();
  for (let i = 0; i < parts.length; ) {
    const [v, mode, along, share, n] = [at(parts, i), at(parts, i + 1), at(parts, i + 2), at(parts, i + 3), at(parts, i + 4)];
    const corners = Array.from({ length: n }, (_, k) => transformPoint(matrix, by.vert(at(parts, i + 5 + k))));
    const middle = (): Vec3 => scale(corners.reduce(add), 1 / n);
    const of = mode === MIDDLE ? [...corners.slice(0, 2), middle()] : corners.slice(0, weightsIn(mode, n));
    const place = of.reduce<Vec3>((sum, p, k) => add(sum, scale(p, at(parts, i + 5 + n + k))), scale(polygonNormal(corners), along));
    to.set(v, add(to.get(v) ?? [0, 0, 0], scale(place, share)));
    i += 5 + n + weightsIn(mode, n);
  }
  const share = influence(me.groups, s);
  const out = me.copy();
  for (const [v, p] of to) out.setVert(v, add(me.vert(v), scale(sub(p, me.vert(v)), s.num('strength') * share(v))));
  return out;
}

export function meshDeform(me: MeshData, s: Settings, ctx: EvalContext, o: Obj): MeshData {
  const [target, bound] = [s.get('object'), s.get('bound')];
  const by = target instanceof Obj && target !== o ? ctx.ownMeshOf(target) : null;
  if (!by || !(target instanceof Obj) || !isCageBind(bound) || bound.cage.length !== by.vertCount * 3 || bound.starts.length !== me.vertCount + 1) return me;
  const { matrix, cage, starts, parts } = bound;
  const moved = Array.from({ length: by.vertCount }, (_, k) => sub(transformPoint(matrix, by.vert(k)), [at(cage, k * 3), at(cage, k * 3 + 1), at(cage, k * 3 + 2)]));
  const back = mul(invert(o.matrixWorld), mul(target.matrixWorld, invert(matrix)));
  const share = influence(me.groups, s);
  const out = me.copy();
  for (let v = 0; v < me.vertCount; v++) {
    let by: Vec3 = [0, 0, 0];
    for (let i = at(starts, v); i < at(starts, v + 1); i++) by = add(by, scale(moved[at(parts, i * 2)] ?? [0, 0, 0], at(parts, i * 2 + 1)));
    out.setVert(v, add(me.vert(v), scale(transformDir(back, by), share(v))));
  }
  return out;
}
