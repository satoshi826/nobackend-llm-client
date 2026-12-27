// The Laplacian Smooth modifier, as Blender 5.3 computes it: every vertex is solved to lie where it was, moved toward the
// weighted mean of where its neighbors come to lie (implicit fairing), with cotangent weights inside the surface and
// edge lengths along its borders and wires
import { influence } from './influence';
import { add, at, cross, dot, length, sub, type Vec3 } from './math';
import { edgeKey, type MeshData } from './mesh';
import type { Settings } from './modifiers';
import { unsupported } from './scene';

/** Below this Blender takes a corner as having no area, and leaves the mesh around it in a way not reproduced here */
const NO_AREA = 1e-5;

/** A vertex's weighted neighbors: how much of the way to their mean it goes, and in which sense */
interface Row {
  to: Map<number, number>;
  share: number;
}

export function laplacianSmooth(me: MeshData, s: Settings): MeshData {
  const n = me.vertCount;
  // Faces on each edge: with two it is inside the surface, else a border or a wire
  const faces = new Map<number, number>();
  for (let e = 0; e < me.edges.length / 2; e++) faces.set(edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1)), 0);
  for (let f = 0; f < me.faceCount; f++) {
    const vs = me.faceVerts(f);
    vs.forEach((v, i) => {
      const k = edgeKey(v, at(vs, (i + 1) % vs.length));
      faces.set(k, (faces.get(k) ?? 0) + 1);
    });
  }
  const border = new Uint8Array(n);
  const rims = Array.from({ length: n }, () => new Map<number, number>());
  for (let e = 0; e < me.edges.length / 2; e++) {
    const a = at(me.edges, e * 2);
    const b = at(me.edges, e * 2 + 1);
    if (faces.get(edgeKey(a, b)) === 2) continue;
    border[a] = border[b] = 1;
    const l = length(sub(me.vert(a), me.vert(b)));
    if (!l) continue;
    rims[a]?.set(b, 1 / l);
    rims[b]?.set(a, 1 / l);
  }
  // Inside: the cotangents of the triangle each face corner makes with its two neighbors, and their areas
  const cots = Array.from({ length: n }, () => new Map<number, number>());
  const areas = new Float64Array(n);
  const weigh = (i: number, j: number, w: number): void => {
    cots[i]?.set(j, (cots[i]?.get(j) ?? 0) + w);
    cots[j]?.set(i, (cots[j]?.get(i) ?? 0) + w);
  };
  for (let f = 0; f < me.faceCount; f++) {
    const vs = me.faceVerts(f);
    vs.forEach((v, c) => {
      const tri = [at(vs, (c + vs.length - 1) % vs.length), v, at(vs, (c + 1) % vs.length)] as const;
      const [p, q, r] = [me.vert(tri[0]), me.vert(tri[1]), me.vert(tri[2])];
      const doubled = length(cross(sub(q, p), sub(r, p)));
      if (doubled / 2 < NO_AREA) throw unsupported('LaplacianSmoothModifier on a face with corners (nearly) in a line or in one place, or smaller than 0.00001', 'Before it, merge doubled vertices (a Weld modifier) and dissolve vertices in the middle of straight edges, or model at a larger size.');
      const corner = (a: Vec3, b: Vec3, at0: Vec3): number => dot(sub(a, at0), sub(b, at0)) / doubled;
      weigh(tri[0], tri[1], corner(p, q, r));
      weigh(tri[1], tri[2], corner(q, r, p));
      weigh(tri[2], tri[0], corner(r, p, q));
      for (const i of tri) areas[i] = at(areas, i) + doubled / 2;
    });
  }

  const inside = s.num('lambda_factor');
  const edge = s.num('lambda_border');
  const normalized = s.bool('use_normalized');
  const weight = influence(me.groups, s);
  const rows: Row[] = Array.from({ length: n }, (_, v) => {
    if (at(border, v)) return { to: rims[v] ?? new Map<number, number>(), share: 2 * edge * weight(v) };
    const to = cots[v] ?? new Map<number, number>();
    // A vertex on nothing is drawn toward the origin
    return { to, share: (to.size && !normalized ? inside / (4 * at(areas, v)) : inside) * weight(v) };
  });

  const axes = [s.bool('use_x'), s.bool('use_y'), s.bool('use_z')];
  const out = me.copy();
  for (let it = 0; it < s.num('iterations'); it++) {
    for (let k = 0; k < 3; k++) {
      if (!axes[k]) continue;
      const was = Float64Array.from({ length: n }, (_, v) => at(out.co, v * 3 + k));
      const solved = solve(rows, was);
      // A factor below 0 moves as far the other way
      for (let v = 0; v < n; v++) out.co[v * 3 + k] = (rows[v]?.share ?? 0) < 0 ? 2 * at(was, v) - at(solved, v) : at(solved, v);
    }
  }
  if (s.bool('use_volume_preserve') && s.num('iterations') > 0) keepVolume(me, out, axes);
  return out;
}

/** x from x + |share| · (x − the weighted mean of its neighbors' x) = was, by BiCGSTAB */
function solve(rows: Row[], was: Float64Array): Float64Array {
  const n = was.length;
  const scaled = rows.map(({ to, share }) => {
    let total = 0;
    for (const w of to.values()) total += w;
    const k = Math.abs(share);
    // Without neighbors the mean counts as the origin
    const diagonal = to.size && !total ? 1 : 1 + k;
    return { diagonal, off: total ? [...to].map(([j, w]): [number, number] => [j, (-k * w) / total]) : [] };
  });
  const times = (x: Float64Array): Float64Array => Float64Array.from(scaled, ({ diagonal, off }, i) => off.reduce((sum, [j, a]) => sum + a * at(x, j), diagonal * at(x, i)));
  const precondition = (x: Float64Array): Float64Array => Float64Array.from(x, (v, i) => v / (scaled[i]?.diagonal ?? 1));
  const sum = (a: Float64Array, b: Float64Array): number => a.reduce((t, v, i) => t + v * at(b, i), 0);
  const plus = (a: Float64Array, b: Float64Array, f: number): Float64Array => Float64Array.from(a, (v, i) => v + f * at(b, i));
  let x: Float64Array = was.slice();
  let r: Float64Array = plus(was, times(x), -1);
  const shadow = r.slice();
  let p: Float64Array = new Float64Array(n);
  let v: Float64Array = new Float64Array(n);
  let [rho, alpha, omega] = [1, 1, 1];
  const enough = 1e-18 * sum(was, was);
  for (let step = 0; step < 1000 && sum(r, r) > enough; step++) {
    const next = sum(shadow, r);
    p = plus(r, plus(p, v, -omega), ((next / rho) * alpha) / omega);
    rho = next;
    const y = precondition(p);
    v = times(y);
    alpha = rho / sum(shadow, v);
    const half = plus(r, v, -alpha);
    const z = precondition(half);
    const t = times(z);
    omega = sum(t, t) ? sum(t, half) / sum(t, t) : 0;
    x = plus(plus(x, y, alpha), z, omega);
    r = plus(half, t, -omega);
    if (!omega) break;
  }
  return x;
}

/** Scales the smoothed mesh about the middle of the vertices it had, on the axes smoothed, to the volume it had */
function keepVolume(before: MeshData, after: MeshData, axes: boolean[]): void {
  const center: Vec3 = [0, 0, 0];
  for (let v = 0; v < before.vertCount; v++) for (let k = 0; k < 3; k++) center[k] = at(center, k) + at(before.co, v * 3 + k) / before.vertCount;
  const volume = (me: MeshData): number => {
    let total = 0;
    for (let f = 0; f < me.faceCount; f++) {
      const [first, ...rest] = me.facePoints(f).map((p) => sub(p, center));
      if (first) rest.slice(1).forEach((c, i) => (total += dot(first, cross(rest[i] ?? c, c))));
    }
    return total / 6;
  };
  const [was, now] = [volume(before), volume(after)];
  // A flat mesh has no volume to keep: what is left of one is rounding
  if (Math.abs(was) < 1e-7 || Math.abs(now) < 1e-7) return;
  const by = Math.cbrt(was / now);
  for (let v = 0; v < after.vertCount; v++) {
    const [x, y, z] = sub(after.vert(v), center);
    after.setVert(v, add(center, [axes[0] ? x * by : x, axes[1] ? y * by : y, axes[2] ? z * by : z]));
  }
}
