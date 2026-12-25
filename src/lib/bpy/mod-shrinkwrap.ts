// The Shrinkwrap modifier: moves each vertex onto another object's mesh
import { influence } from './influence';
import { add, at, cross, dot, invert, length, mul, normalize, normalMatrix, scale, sub, transformDir, transformPoint, UP, type Mat4, type Vec3 } from './math';
import type { MeshData } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { Obj } from './scene';
import { TriTree, type Spot } from './tri-tree';

/** A target in its own space, where all is measured */
interface Target {
  me: MeshData;
  tree: TriTree;
  normals: Vec3[];
  to: Mat4;
  back: Mat4;
}

export function shrinkwrap(me: MeshData, s: Settings, ctx: EvalContext, o: Obj): MeshData {
  const target = targetOf(s.get('target'), o, ctx);
  if (!target) return me;
  const out = me.copy();
  const share = influence(me.groups, s);
  const move = s.str('wrap_method') === 'PROJECT' ? projected(me, s, target, targetOf(s.get('auxiliary_target'), o, ctx)) : nearest(s, target);
  for (let v = 0; v < me.vertCount; v++) {
    const w = share(v);
    const p = me.vert(v);
    const q = w > 0 ? move(p, v) : undefined;
    if (q) out.setVert(v, add(scale(p, 1 - w), scale(q, w)));
  }
  return out;
}

function targetOf(other: unknown, o: Obj, ctx: EvalContext): Target | undefined {
  const me = other instanceof Obj && other !== o ? ctx.ownMeshOf(other) : null;
  if (!me || !(other instanceof Obj)) return undefined;
  const to = mul(invert(other.matrixWorld), o.matrixWorld);
  return { me, tree: new TriTree(me), normals: me.vertexNormals(), to, back: invert(to) };
}

type Move = (p: Vec3, v: number) => Vec3 | undefined;

function nearest(s: Settings, t: Target): Move {
  const method = s.str('wrap_method');
  if (method === 'NEAREST_VERTEX') return toVertex(t, s.num('offset'));
  const faced = (x: Vec3, reach: number) => t.tree.nearest(x, reach, (tri) => facing(t, tri, x));
  return (p) => {
    const x = transformPoint(t.to, p);
    const near = t.tree.nearest(x);
    if (near.tri < 0) return undefined;
    // What faces the point is seldom much farther than the nearest: looking there first leaves out most triangles
    let spot = method === 'TARGET_PROJECT' ? faced(x, near.far * 1.02 + 1e-4) : near;
    if (spot.tri < 0) spot = faced(x, Infinity);
    return transformPoint(t.back, placed(s, landing(t, spot.tri < 0 ? near : spot), x));
  };
}

function toVertex(t: Target, offset: number): Move {
  const onFace = new Set(t.me.loopVert);
  const loose = Array.from({ length: t.me.vertCount }, (_, v) => v).filter((v) => !onFace.has(v)).map((v) => t.me.vert(v));
  const ends: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  return (p) => {
    const x = transformPoint(t.to, p);
    const nearer = <T extends { far: number }>(a: T, b: T): T => (b.far < a.far ? b : a);
    const { tri, parts, far } = t.tree.nearest(x, Infinity, (i) => t.tree.corners(i).map((c, k) => ({ parts: ends[k] ?? UP, far: length(sub(c, x)) })).reduce(nearer));
    const none = { q: tri < 0 ? undefined : t.tree.point(tri, parts), far };
    const { q } = loose.map((c) => ({ q: c, far: length(sub(c, x)) })).reduce<typeof none>(nearer, none);
    return q && transformPoint(t.back, add(q, scale(normalize(sub(x, q)), offset)));
  };
}

/** The point of a triangle from which the normals between its corners lead to p */
function facing(t: Target, tri: number, p: Vec3): Omit<Spot, 'tri'> {
  const none = { parts: [0, 0, 0] satisfies Vec3, far: Infinity };
  const co = t.tree.corners(tri).map((c) => sub(c, p));
  const n = [0, 1, 2].map((i): Vec3 => t.normals[at(t.me.loopVert, at(t.tree.loops, tri * 3 + i))] ?? [0, 0, 0]);
  const [a, b, c] = co;
  const [u, v, w] = n;
  if (!a || !b || !c || !u || !v || !w) return none;
  // Moved along its normals by k, the triangle has p in its plane: a cubic in k
  const [e, f, g, h] = [sub(b, a), sub(c, a), sub(v, u), sub(w, u)];
  const [n0, n1, n2] = [cross(e, f), add(cross(e, h), cross(g, f)), cross(g, h)];
  const roots = cubic(dot(u, n2), dot(a, n2) + dot(u, n1), dot(a, n1) + dot(u, n0), dot(a, n0));
  let best: Omit<Spot, 'tri'> = none;
  for (const k of roots) {
    const [x, y, z] = [add(a, scale(u, k)), add(b, scale(v, k)), add(c, scale(w, k))];
    const all = cross(sub(y, x), sub(z, x));
    const l = dot(all, all);
    const parts: Vec3 = [dot(cross(y, z), all) / l, dot(cross(z, x), all) / l, dot(cross(x, y), all) / l];
    if (!parts.every((q) => q >= -1e-6)) continue;
    const far = length(sub(p, t.tree.point(tri, parts)));
    if (far < best.far) best = { parts, far };
  }
  return best;
}

/** The real roots of a x³ + b x² + c x + d */
function cubic(a: number, b: number, c: number, d: number): number[] {
  const size = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
  if (Math.abs(a) < size * 1e-12) {
    if (Math.abs(b) < size * 1e-12) return c ? [-d / c] : [];
    const root = Math.sqrt(c * c - 4 * b * d);
    return Number.isNaN(root) ? [] : [(-c + root) / (2 * b), (-c - root) / (2 * b)];
  }
  const [p, q, r] = [b / a, c / a, d / a];
  const m = p / 3;
  const Q = m * m - q / 3;
  const R = m * m * m - (m * q) / 2 + r / 2;
  if (R * R < Q ** 3) {
    const turn = Math.acos(R / Math.sqrt(Q ** 3));
    return [0, 1, 2].map((i) => -2 * Math.sqrt(Q) * Math.cos((turn + 2 * Math.PI * i) / 3) - m);
  }
  const A = -Math.sign(R || 1) * Math.cbrt(Math.abs(R) + Math.sqrt(R * R - Q ** 3));
  return [A + (A ? Q / A : 0) - m];
}

/** Where on the target a vertex is to go, how the face there faces, and how the wrap mode Above Surface takes it */
interface Landing {
  q: Vec3;
  normal: Vec3;
  up: Vec3;
}
function landing(t: Target, { tri, parts }: Spot): Landing {
  const normal = t.tree.normal(tri);
  const at3 = (i: number) => t.normals[at(t.me.loopVert, at(t.tree.loops, tri * 3 + i))] ?? UP;
  // As Blender has it: between the normals of the corners on a flat face, the face's own on a smooth one
  const up = t.me.sharpFace[at(t.tree.faceOf, tri)] ? normalize(parts.reduce<Vec3>((n, w, i) => add(n, scale(at3(i), w)), [0, 0, 0])) : normal;
  return { q: t.tree.point(tri, parts), normal, up };
}

/** Where the wrap mode puts a vertex: on which side of the surface, and how far from it */
function placed(s: Settings, { q, normal, up }: Landing, p: Vec3): Vec3 {
  const [offset, mode] = [s.num('offset'), s.str('wrap_mode')];
  if (mode === 'ABOVE_SURFACE') return add(q, scale(up, offset));
  const away = sub(p, q);
  const side = dot(away, normal) < 0 ? -1 : 1;
  if (mode === 'ON_SURFACE') return add(q, scale(normalize(away), offset));
  const out = scale(normalize(away), side);
  const far = side * length(away);
  if (mode === 'INSIDE') return far <= -offset ? p : add(q, scale(out, -offset));
  if (mode === 'OUTSIDE' && far >= offset) return p;
  return add(q, scale(out, offset));
}

/** Along axes of the object, or the normals of the mesh, onto the first of the targets */
function projected(me: MeshData, s: Settings, ...targets: (Target | undefined)[]): Move {
  const axis: Vec3 = [Number(s.bool('use_project_x')), Number(s.bool('use_project_y')), Number(s.bool('use_project_z'))];
  const normals = axis.some(Boolean) ? undefined : me.vertexNormals();
  const ways = [...(s.bool('use_positive_direction') ? [1] : []), ...(s.bool('use_negative_direction') ? [-1] : [])];
  const [cull, limit] = [s.str('cull_face'), s.num('project_limit') || Infinity];
  return (p, v) => {
    let [found, least]: [Vec3 | undefined, number] = [undefined, limit];
    for (const t of targets) for (const sign of t ? ways : []) {
      if (!t) continue;
      const x = transformPoint(t.to, p);
      const way = normalize(scale(transformDir(t.to, normals?.[v] ?? axis), sign));
      const hit = t.tree.ahead(x, way, Infinity);
      if (hit.tri < 0) continue;
      const front = dot(way, t.tree.normal(hit.tri)) < 0;
      if (cull !== 'OFF' && front === ((cull === 'FRONT') !== (s.bool('use_invert_cull') && sign < 0))) continue;
      const on = add(x, scale(way, hit.far));
      const q = transformPoint(t.back, on);
      const far = length(sub(q, p));
      if (far >= least) continue;
      const { normal, up } = landing(t, { tri: hit.tri, ...t.tree.nearestOn(hit.tri, on) });
      const turned = (n: Vec3) => normalize(transformDir(normalMatrix(t.back), n));
      [found, least] = [placed(s, { q, normal: turned(normal), up: turned(up) }, p), far];
    }
    return found;
  };
}
