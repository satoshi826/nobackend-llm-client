// The Shrinkwrap modifier: moves each vertex onto another object's mesh
import { influence } from './influence';
import { add, at, dot, invert, length, mul, normalize, normalMatrix, scale, sub, transformDir, transformPoint, UP, type Mat4, type Vec3 } from './math';
import type { MeshData } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { Obj } from './scene';
import { subdivided } from './mod-subsurf';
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
  const faced = method === 'TARGET_PROJECT' ? facing(t) : undefined;
  return (p) => {
    const x = transformPoint(t.to, p);
    const near = t.tree.nearest(x);
    if (near.tri < 0) return undefined;
    let spot = near;
    if (faced) for (const reach of [near.far * 1.002 + 1e-5, near.far * 1.02 + 1e-4, Infinity]) {
      // What faces the point is seldom much farther than the nearest: looking there first leaves out most triangles
      const there = t.tree.nearest(x, reach, (tri, parts) => faced(tri, x, parts));
      if (there.tri < 0) continue;
      spot = there;
      break;
    }
    return transformPoint(t.back, placed(s, landing(t, spot), x));
  };
}

function toVertex(t: Target, offset: number): Move {
  const onFace = new Set(t.me.loopVert);
  const loose = Array.from({ length: t.me.vertCount }, (_, v) => v).filter((v) => !onFace.has(v)).map((v) => t.me.vert(v));
  return (p) => {
    const x = transformPoint(t.to, p);
    const nearer = <T extends { far: number }>(a: T, b: T): T => (b.far < a.far ? b : a);
    const { tri, parts, far } = t.tree.nearest(x, Infinity, (i, share) => {
      const far = t.tree.corners(i).map((q) => length(sub(q, x)));
      const least = Math.min(...far);
      const k = far.indexOf(least);
      share.forEach((_, n) => (share[n] = Number(n === k)));
      return least;
    });
    const none = { q: tri < 0 ? undefined : t.tree.point(tri, parts), far };
    const { q } = loose.map((c) => ({ q: c, far: length(sub(c, x)) })).reduce<typeof none>(nearer, none);
    return q && transformPoint(t.back, add(q, scale(normalize(sub(x, q)), offset)));
  };
}

/** The point of a triangle from which the normals between its corners lead to p: how far it is, Infinity for none, with how much of it is each corner's in parts */
function facing({ me, tree, normals }: Target): (tri: number, p: Vec3, parts: Vec3) => number {
  // This runs for many triangles a vertex: nothing in it makes an array
  const corners = Int32Array.from(tree.loops, (l) => at(me.loopVert, l) * 3);
  const co = Float64Array.from(me.co);
  const no = Float64Array.from(normals.flat());
  const roots = new Float64Array(3);
  return (tri, [px, py, pz], parts) => {
    const [i, j, k] = [corners[tri * 3] ?? 0, corners[tri * 3 + 1] ?? 0, corners[tri * 3 + 2] ?? 0];
    // The corners a, b and c from p, and their normals u, v and w
    const [ax, ay, az] = [(co[i] ?? 0) - px, (co[i + 1] ?? 0) - py, (co[i + 2] ?? 0) - pz];
    const [bx, by, bz] = [(co[j] ?? 0) - px, (co[j + 1] ?? 0) - py, (co[j + 2] ?? 0) - pz];
    const [cx, cy, cz] = [(co[k] ?? 0) - px, (co[k + 1] ?? 0) - py, (co[k + 2] ?? 0) - pz];
    const [ux, uy, uz] = [no[i] ?? 0, no[i + 1] ?? 0, no[i + 2] ?? 0];
    const [vx, vy, vz] = [no[j] ?? 0, no[j + 1] ?? 0, no[j + 2] ?? 0];
    const [wx, wy, wz] = [no[k] ?? 0, no[k + 1] ?? 0, no[k + 2] ?? 0];
    // Moved along its normals by r, the triangle has p in its plane: a cubic in r
    const [ex, ey, ez, fx, fy, fz] = [bx - ax, by - ay, bz - az, cx - ax, cy - ay, cz - az];
    const [gx, gy, gz, hx, hy, hz] = [vx - ux, vy - uy, vz - uz, wx - ux, wy - uy, wz - uz];
    const [n0x, n0y, n0z] = [ey * fz - ez * fy, ez * fx - ex * fz, ex * fy - ey * fx];
    const [n1x, n1y, n1z] = [ey * hz - ez * hy + (gy * fz - gz * fy), ez * hx - ex * hz + (gz * fx - gx * fz), ex * hy - ey * hx + (gx * fy - gy * fx)];
    const [n2x, n2y, n2z] = [gy * hz - gz * hy, gz * hx - gx * hz, gx * hy - gy * hx];
    const found = cubic(
      ux * n2x + uy * n2y + uz * n2z,
      ax * n2x + ay * n2y + az * n2z + (ux * n1x + uy * n1y + uz * n1z),
      ax * n1x + ay * n1y + az * n1z + (ux * n0x + uy * n0y + uz * n0z),
      ax * n0x + ay * n0y + az * n0z,
      roots
    );
    let least = Infinity;
    for (let n = 0; n < found; n++) {
      const r = roots[n] ?? 0;
      const [xx, xy, xz] = [ax + ux * r, ay + uy * r, az + uz * r];
      const [yx, yy, yz] = [bx + vx * r, by + vy * r, bz + vz * r];
      const [zx, zy, zz] = [cx + wx * r, cy + wy * r, cz + wz * r];
      const [e1, e2, e3, f1, f2, f3] = [yx - xx, yy - xy, yz - xz, zx - xx, zy - xy, zz - xz];
      const [mx, my, mz] = [e2 * f3 - e3 * f2, e3 * f1 - e1 * f3, e1 * f2 - e2 * f1];
      const l = mx * mx + my * my + mz * mz;
      const a = ((yy * zz - yz * zy) * mx + (yz * zx - yx * zz) * my + (yx * zy - yy * zx) * mz) / l;
      const b = ((zy * xz - zz * xy) * mx + (zz * xx - zx * xz) * my + (zx * xy - zy * xx) * mz) / l;
      const c = ((xy * yz - xz * yy) * mx + (xz * yx - xx * yz) * my + (xx * yy - xy * yx) * mz) / l;
      if (!(a >= -1e-6 && b >= -1e-6 && c >= -1e-6)) continue;
      const [x, y, z] = [ax * a + bx * b + cx * c, ay * a + by * b + cy * c, az * a + bz * b + cz * c];
      const far = Math.sqrt(x * x + y * y + z * z);
      if (!(far < least)) continue;
      least = far;
      parts[0] = a;
      parts[1] = b;
      parts[2] = c;
    }
    return least;
  };
}

/** Puts the real roots of a x³ + b x² + c x + d into roots; gives how many there are */
function cubic(a: number, b: number, c: number, d: number, roots: Float64Array): number {
  const size = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
  if (Math.abs(a) < size * 1e-12) {
    if (Math.abs(b) < size * 1e-12) {
      roots[0] = -d / c;
      return c ? 1 : 0;
    }
    const root = Math.sqrt(c * c - 4 * b * d);
    roots[0] = (-c + root) / (2 * b);
    roots[1] = (-c - root) / (2 * b);
    return Number.isNaN(root) ? 0 : 2;
  }
  const [p, q, r] = [b / a, c / a, d / a];
  const m = p / 3;
  const Q = m * m - q / 3;
  const R = m * m * m - (m * q) / 2 + r / 2;
  if (R * R < Q ** 3) {
    const turn = Math.acos(R / Math.sqrt(Q ** 3));
    for (let i = 0; i < 3; i++) roots[i] = -2 * Math.sqrt(Q) * Math.cos((turn + 2 * Math.PI * i) / 3) - m;
    return 3;
  }
  const A = -Math.sign(R || 1) * Math.cbrt(Math.abs(R) + Math.sqrt(R * R - Q ** 3));
  roots[0] = A + (A ? Q / A : 0) - m;
  return 1;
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
function projected(mesh: MeshData, s: Settings, ...targets: (Target | undefined)[]): Move {
  const axis: Vec3 = [Number(s.bool('use_project_x')), Number(s.bool('use_project_y')), Number(s.bool('use_project_z'))];
  const levels = Math.round(s.num('subsurf_levels'));
  const straight = axis.some(Boolean);
  // Along its normals a mesh goes from where subdividing would put its vertices, which come first in one
  const me = levels && !straight ? subdivided(mesh, { levels, simple: false, uvSmooth: 'NONE', boundarySmooth: 'ALL', useLimit: false, quality: levels, useCreases: true }, mesh) : mesh;
  const normals = straight ? undefined : mesh.vertexNormals();
  const ways = [...(s.bool('use_positive_direction') ? [1] : []), ...(s.bool('use_negative_direction') ? [-1] : [])];
  const [cull, limit] = [s.str('cull_face'), s.num('project_limit') || Infinity];
  return (_, v) => {
    const p = me.vert(v);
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
      const parts: Vec3 = [0, 0, 0];
      const { normal, up } = landing(t, { tri: hit.tri, parts, far: t.tree.nearestOn(hit.tri, on, parts) });
      const turned = (n: Vec3) => normalize(transformDir(normalMatrix(t.back), n));
      [found, least] = [placed(s, { q, normal: turned(normal), up: turned(up) }, p), far];
    }
    return found;
  };
}
