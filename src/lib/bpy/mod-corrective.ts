// The Corrective Smooth modifier, as Blender 5.3 computes it: the deformed mesh is smoothed, and every vertex gets back
// the detail that smoothing takes from the mesh as it was before its modifiers and shape keys
import { evalNotes } from './eval-notes';
import { influence } from './influence';
import { add, angle, at, cross, dot, normalize, scale, sub, type Vec3 } from './math';
import { edgeKey, type MeshData } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { Mesh, type Obj } from './scene';

/** Positions smoothed step by step: every vertex goes toward the neighbors its edges lead to, all at once */
function smoother(me: MeshData, s: Settings): (co: ArrayLike<number>) => Vec3[] {
  const near = Array.from({ length: me.vertCount }, (): number[] => []);
  for (let e = 0; e < me.edges.length / 2; e++) {
    const a = at(me.edges, e * 2);
    const b = at(me.edges, e * 2 + 1);
    near[a]?.push(b);
    near[b]?.push(a);
  }
  const pinned = new Set<number>();
  if (s.bool('use_pin_boundary')) {
    const faces = new Map<number, number[]>();
    for (let f = 0; f < me.faceCount; f++) {
      const vs = me.faceVerts(f);
      vs.forEach((v, i) => {
        const w = at(vs, (i + 1) % vs.length);
        const k = edgeKey(v, w);
        faces.set(k, faces.has(k) ? [] : [v, w]);
      });
    }
    for (const ends of faces.values()) for (const v of ends) pinned.add(v);
  }
  const weighted = s.str('smooth_type') === 'LENGTH_WEIGHTED';
  const weight = influence(me.groups, s);
  const factor = s.num('factor');
  const step = (from: Vec3[]): Vec3[] =>
    from.map((p, v) => {
      const to = pinned.has(v) ? [] : (near[v] ?? []);
      let sum: Vec3 = [0, 0, 0];
      let total = 0;
      for (const n of to) {
        const d = sub(from[n] ?? p, p);
        const l = weighted ? Math.hypot(...d) : 1;
        sum = add(sum, scale(d, l));
        total += l;
      }
      // By length it goes twice the factor, shared among the edges
      return total ? add(p, scale(sum, (factor * weight(v) * (weighted ? 2 / to.length : 1)) / total)) : p;
    });
  return (co) => {
    let out = Array.from({ length: me.vertCount }, (_, v): Vec3 => [at(co, v * 3), at(co, v * 3 + 1), at(co, v * 3 + 2)]);
    for (let i = 0; i < s.num('iterations'); i++) out = step(out);
    return out;
  };
}

/** The frame of a face's corner: along the middle of its two edges, across, and along the face's normal */
function frame(prev: Vec3, p: Vec3, next: Vec3): [Vec3, Vec3, Vec3] {
  const a = normalize(sub(prev, p));
  const b = normalize(sub(next, p));
  const x = normalize(add(a, b));
  const z = normalize(cross(b, a));
  return [x, cross(z, x), z];
}

export function correctiveSmooth(me: MeshData, s: Settings, _: EvalContext, o: Obj): MeshData {
  const only = s.bool('use_only_smooth');
  const own = o.data instanceof Mesh ? o.data.data : me;
  const bound = s.str('rest_source') === 'BIND' ? s.get('bound') : own.co;
  // Not bound yet it leaves the mesh as it is
  if (!(bound instanceof Float32Array)) return me;
  const rest = own.copy();
  if (bound !== own.co) rest.co = bound;
  if (!only && rest.vertCount !== me.vertCount) {
    evalNotes.add(`Warning: the Corrective Smooth modifier of "${o.name}" does nothing, as in Blender: it gets ${me.vertCount} vertices and the mesh has ${rest.vertCount}. Put it before what adds or removes vertices.`);
    return me;
  }
  const smooth = smoother(me, s);
  const out = me.copy();
  const moved = smooth(me.co);
  if (!only) {
    const was = smooth(rest.co);
    const detail = Array.from({ length: me.vertCount }, (): Vec3 => [0, 0, 0]);
    const weights = new Float64Array(me.vertCount);
    for (let f = 0; f < me.faceCount; f++) {
      const vs = me.faceVerts(f);
      vs.forEach((v, i) => {
        const prev = at(vs, (i + vs.length - 1) % vs.length);
        const next = at(vs, (i + 1) % vs.length);
        const [p, q, r] = [moved[prev], moved[v], moved[next]];
        const [p0, q0, r0] = [was[prev], was[v], was[next]];
        if (!p || !q || !r || !p0 || !q0 || !r0) return;
        const lost = sub(rest.vert(v), q0);
        const [x, y, z] = frame(p0, q0, r0);
        const [x1, y1, z1] = frame(p, q, r);
        // A corner counts by how far the outline turns there
        const w = Math.PI - angle(sub(p, q), sub(r, q));
        detail[v] = add(detail[v] ?? [0, 0, 0], scale(add(add(scale(x1, dot(x, lost)), scale(y1, dot(y, lost))), scale(z1, dot(z, lost))), w));
        weights[v] = at(weights, v) + w;
      });
    }
    detail.forEach((d, v) => {
      const w = at(weights, v);
      if (w) moved[v] = add(moved[v] ?? d, scale(d, s.num('scale') / w));
    });
  }
  moved.forEach((p, v) => out.setVert(v, p));
  return out;
}
