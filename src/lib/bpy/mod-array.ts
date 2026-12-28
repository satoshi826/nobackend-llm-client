// The Array modifier: copies of the mesh, each moved by the offset from the one before. The offset is the relative one
// (in units of the mesh's bounding box) plus the constant one, then, with an offset object, where that stands from this
// one. The count is given, or as many as fit a length or a curve's. A cap stands one offset before the first copy or
// after the last. With merge, a vertex nearer than the threshold to one of the copy before merges into the nearest
import { carry } from './carry';
import { isCarried } from './columns';
import { at, f32, identity, invert, length, mul, translation, type Mat4, type Vec3 } from './math';
import type { MeshData } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { Curve, Obj } from './scene';
import { samples } from './spline';
import { nearX, weld } from './weld';

const at1 = (list: Mat4[], k: number): Mat4 => list[k] ?? identity();

/** The length of a curve object's first spline, by the size of the object */
function curveLength(other: unknown): number {
  const spline = other instanceof Obj && other.data instanceof Curve ? other.data.splines[0] : undefined;
  if (!spline || !(other instanceof Obj)) return 0;
  const pts = samples(spline).pts.map((p) => p.co);
  if (spline.useCyclicU && pts[0]) pts.push(pts[0]);
  const along = pts.slice(1).reduce((sum, p, i) => sum + Math.hypot(...p.map((x, k) => x - at(pts[i] ?? p, k))), 0);
  // The size of an object: what its matrix makes of a unit vector along the diagonal
  const m = other.matrixWorld;
  const stretched = (row: number) => (at(m, row) + at(m, row + 1) + at(m, row + 2)) / Math.sqrt(3);
  return along * length([stretched(0), stretched(4), stretched(8)]);
}

/** Copies nearer than this count as in one place, and how much is added to the length they are to fit */
const [NO_WAY, SLACK] = [1e-6, 1e-6];
/** What moves each copy from the one before */
function step(me: MeshData, s: Settings, o: Obj): Mat4 {
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < me.vertCount; v++) for (let i = 0; i < 3; i++) {
    lo[i] = Math.min(at(lo, i), at(me.co, v * 3 + i));
    hi[i] = Math.max(at(hi, i), at(me.co, v * 3 + i));
  }
  const offset: Vec3 = [0, 0, 0];
  const rel = s.nums('relative_offset_displace');
  const con = s.nums('constant_offset_displace');
  for (let i = 0; i < 3; i++) {
    if (s.bool('use_relative_offset') && me.vertCount) offset[i] = at(offset, i) + at(rel, i) * (at(hi, i) - at(lo, i));
    if (s.bool('use_constant_offset')) offset[i] = at(offset, i) + at(con, i);
  }
  const other = s.get('offset_object');
  return mul(translation(offset), s.bool('use_object_offset') && other instanceof Obj ? mul(invert(o.matrixWorld), other.matrixWorld) : identity());
}

export function array(me: MeshData, s: Settings, ctx: EvalContext, o: Obj): MeshData {
  const offset = step(me, s, o);
  const fit = s.str('fit_type');
  let count = Math.max(1, Math.round(s.num('count')));
  if (fit !== 'FIXED_COUNT') {
    const each = f32(length([at(offset, 3), at(offset, 7), at(offset, 11)]));
    const room = fit === 'FIT_LENGTH' ? s.num('fit_length') : curveLength(s.get('curve'));
    count = each > NO_WAY ? Math.floor(f32(f32(room + SLACK) / each)) + 1 : 1;
  }
  // The offset k times over, in Blender's numbers; without an offset object it only moves, k times as far
  const turns = offset.some((x, i) => i % 4 !== 3 && x !== at(identity(), i));
  const powers: Mat4[] = [identity()];
  for (let k = 1; k <= count; k++) powers.push(turns ? mul(at1(powers, k - 1), offset).map(f32) : translation([f32(at(offset, 3) * k), f32(at(offset, 7) * k), f32(at(offset, 11) * k)]));

  const n = me.vertCount;
  const out = me.copy();
  const moved = [s.num('offset_u'), s.num('offset_v')];
  for (let k = 1; k < count; k++) {
    const copy = me.copy();
    if (moved.some(Boolean)) for (const { name, uv } of copy.uvLayers) if (!isCarried(name)) for (let i = 0; i < uv.length; i++) uv[i] = f32(at(uv, i) + f32(at(moved, i % 2) * k));
    out.append(copy, at1(powers, k));
  }
  const cap = (key: string, m: Mat4): { from: number; to: number } | undefined => {
    const other = s.get(key);
    const mesh = other instanceof Obj && other !== o ? ctx.ownMeshOf(other) : null;
    if (!mesh) return undefined;
    // It brings no UV map, group, color or attribute the array's mesh has not
    const own = carry(mesh).me.copy();
    own.uvLayers = own.uvLayers.filter((l) => out.uvLayers.some((x) => x.name === l.name));
    own.colors = [];
    own.groups = [];
    own.shapes = [];
    own.attributes = own.attributes.filter((a) => out.attributes.some((x) => x.name === a.name));
    const from = out.vertCount;
    out.append(own, m);
    return { from, to: out.vertCount };
  };
  const start = cap('start_cap', invert(offset));
  const end = cap('end_cap', at1(powers, count));
  if (!s.bool('use_merge_vertices')) return out;

  const thr = s.num('merge_threshold');
  const map = Array.from({ length: out.vertCount }, (_, i) => i);
  const root = (v: number): number => (at(map, v) === v ? v : root(at(map, v)));
  // Merges each vertex from `from` to `to` into the nearest of those from `first` to `last`
  const merge = (from: number, to: number, first: number, last: number) => {
    const near = nearX(out, thr, first, last);
    for (let v = from; v < to; v++) {
      const p = out.vert(v);
      let best = -1;
      let bestD = thr;
      // The nearest; of those as near, the first
      for (const u of near(p[0])) {
        const q = out.vert(u);
        const d = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
        if (d < bestD || (d === bestD && best >= 0 && u < best)) {
          bestD = d;
          best = u;
        }
      }
      // Not into one that itself ends up in this one
      if (best >= 0 && root(best) !== v) map[v] = root(best);
    }
  };
  for (let k = 1; k < count; k++) merge(k * n, (k + 1) * n, (k - 1) * n, k * n);
  if (s.bool('use_merge_vertices_cap') && count > 1) merge(0, n, (count - 1) * n, count * n);
  if (start) merge(start.from, start.to, 0, n);
  if (end) merge(end.from, end.to, (count - 1) * n, count * n);
  return weld(out, map);
}
