// The smaller modifiers: Triangulate, Weld, Displace, Simple Deform, Smooth, Edge Split and Screw, as
// Blender 5.3 computes them
import { kept, SIZES } from './attributes';
import { carry } from './carry';
import { heldColors, shownColors } from './colors';
import { UvLayer } from './columns';
import { influence, taken } from './influence';
import { add, at, dot, f32, invert, length, mul, scale, sub, transformPoint, UP, type Vec3 } from './math';
import { MeshData } from './mesh';
import type { Settings } from './modifiers';
import { Obj } from './scene';
import { Sides } from './sides';
import { textureShade } from './mod-texture';
import { splitNgon, splitsFromFirst, type QuadMethod } from './triangulate';
import { nearX, weld } from './weld';

const QUAD_METHODS: Record<string, QuadMethod | undefined> = { BEAUTY: 'BEAUTY', FIXED: 'FIXED', FIXED_ALTERNATE: 'ALTERNATE', SHORTEST_DIAGONAL: 'SHORT_EDGE', LONGEST_DIAGONAL: 'LONG_EDGE' };

/** Triangulate: quads by the chosen diagonal, n-gons by ear clipping (CLIP), evened out with BEAUTY; faces under min_vertices stay */
export function triangulateModifier(me: MeshData, s: Settings): MeshData {
  const quad = QUAD_METHODS[s.str('quad_method')] ?? 'SHORT_EDGE';
  const ngon = s.str('ngon_method') === 'BEAUTY' ? 'BEAUTY' : 'EAR_CLIP';
  const min = Math.max(4, s.num('min_vertices'));
  const out = new MeshData();
  out.co = me.co;
  out.keepEdges(me);
  out.attributes.push(...me.attributes.filter((a) => a.domain === 'POINT').map((a) => ({ ...a, v: [...a.v] })));
  out.uvLayers = me.uvLayers.map((l) => new UvLayer(l.name));
  out.activeUv = me.activeUv;
  out.renderUv = Math.max(0, me.renderUv);
  const custom = me.hasCustomNormals ? me.cornerNormals() : undefined;
  const normals: Vec3[] = [];
  const push = (corners: number[], f: number) => {
    if (custom) normals.push(...corners.map((l) => custom[l] ?? UP));
    out.addFace(corners.map((l) => at(me.loopVert, l)), me.sharpFace[f], me.materialIndex[f]);
    me.uvLayers.forEach((l, i) => out.uvLayers[i]?.add(...corners.flatMap((c) => [at(l.uv, c * 2), at(l.uv, c * 2 + 1)])));
  };
  for (let f = 0; f < me.faceCount; f++) {
    const s0 = at(me.loopStart, f);
    const n = at(me.loopTotal, f);
    if (n < min) {
      push(Array.from({ length: n }, (_, i) => s0 + i), f);
      continue;
    }
    const vs = me.facePoints(f);
    const corners = n > 4 ? splitNgon(vs, me.faceNormal(f), ngon) : splitsFromFirst(vs, quad) ? [0, 1, 2, 0, 2, 3] : [1, 2, 3, 3, 0, 1];
    for (let i = 0; i < corners.length; i += 3) push(corners.slice(i, i + 3).map((c) => s0 + c), f);
  }
  out.calcEdges();
  if (custom) out.setNormals(normals);
  return out;
}

/** The mesh with the vertices of each set in one place, their middle, and with the mean of their values */
function averaged(me: MeshData, sets: number[][]): MeshData {
  const out = me.copy();
  const mean = (v: ArrayLike<number> & { [i: number]: number }, n: number, kept = (x: number): number => x): void => {
    for (const set of sets) for (let k = 0; k < n; k++) {
      const x = kept(set.reduce((sum, i) => sum + at(v, i * n + k), 0) / set.length);
      for (const i of set) v[i * n + k] = x;
    }
  };
  mean(out.co, 3);
  for (const { w } of out.groups) for (const set of sets) if (set.some((v) => at(w, v) >= 0)) {
    const x = f32(set.reduce((sum, v) => sum + Math.max(0, at(w, v)), 0) / set.length);
    for (const v of set) w[v] = x;
  }
  for (const a of out.attributes) if (a.domain === 'POINT') mean(a.v, SIZES[a.type], (x) => kept(a.type, x));
  for (const c of out.colors) if (c.domain === 'POINT') {
    const held = [...heldColors(c)];
    // Whole bytes, rounded down
    mean(held, 4, (x) => (c.type === 'BYTE_COLOR' ? Math.floor(x * 255 + 1e-3) / 255 : x));
    c.v = shownColors(c.type, held);
  }
  return out;
}

/** Weld (ALL): each vertex nearer than the threshold to an earlier one merges into the earliest of them, in the middle of all that do */
export function weldModifier(me: MeshData, s: Settings): MeshData {
  const thr = s.num('merge_threshold');
  const map = Array.from({ length: me.vertCount }, (_, i) => i);
  const takes = taken(me.groups, s);
  const merged = new Map<number, number[]>();
  const join = (into: number, others: number[]) => {
    for (const u of others) map[u] = into;
    const set = merged.get(into);
    if (set) set.push(...others);
    else merged.set(into, [into, ...others]);
  };
  if (s.str('mode') === 'CONNECTED') joinShort(me, thr, s.bool('loose_edges'), takes, join);
  else {
    const near = nearX(me, thr);
    for (let v = 0; v < me.vertCount; v++) {
      if (map[v] !== v || !takes(v)) continue;
      const p = me.vert(v);
      for (const u of near(p[0])) if (u > v && map[u] === u && takes(u) && length(sub(p, me.vert(u))) <= thr) join(v, [u]);
    }
  }
  const { me: carried, restore } = carry(averaged(me, [...merged.values()]));
  return restore(weld(carried, map, true));
}

/**
 * The CONNECTED mode: edge after edge, the groups at its ends become one when their middles are no further apart than
 * the threshold; with loose_edges only edges without a face count
 */
export function joinShort(me: MeshData, thr: number, loose: boolean, takes: (v: number) => boolean, join: (into: number, others: number[]) => void): void {
  const faced = loose ? new Sides(me).edges : undefined;
  // Each group by its lowest vertex: its vertices and the sum of their places
  const groups = new Map<number, { verts: number[]; sum: Vec3 }>();
  const root = Array.from({ length: me.vertCount }, (_, i) => i);
  const of = (v: number) => groups.get(at(root, v)) ?? { verts: [v], sum: me.vert(v) };
  for (let e = 0; e < me.edges.length; e += 2) {
    const [a, b] = [at(me.edges, e), at(me.edges, e + 1)];
    if (at(root, a) === at(root, b) || !takes(a) || !takes(b) || faced?.has(a, b)) continue;
    const [x, y] = [of(a), of(b)];
    if (length(sub(scale(x.sum, 1 / x.verts.length), scale(y.sum, 1 / y.verts.length))) > thr) continue;
    const into = Math.min(at(root, a), at(root, b));
    const verts = [...x.verts, ...y.verts];
    for (const v of verts) root[v] = into;
    groups.set(into, { verts, sum: add(x.sum, y.sum) });
  }
  for (const [into, { verts }] of groups) if (at(root, into) === into) join(into, verts.filter((v) => v !== into));
}

/** Displace: every vertex moves by (texture − mid level) · strength, along its normal or an axis; without a texture, as by one of 1 everywhere */
export function displace(me: MeshData, s: Settings, _: unknown, o: Obj): MeshData {
  const dir = s.str('direction');
  // Without a texture there are no colors to go by
  if (dir === 'RGB_TO_XYZ' && !s.get('texture')) return me;
  const textured = textureShade(me, s, o);
  const out = me.copy();
  const normals = dir === 'NORMAL' || dir === 'CUSTOM_NORMAL' ? me.vertexNormals(dir === 'NORMAL') : undefined;
  const axis = 'XYZ'.indexOf(dir);
  const own: Vec3 = [Number(axis === 0), Number(axis === 1), Number(axis === 2)];
  // An axis of the world as Blender takes it into the object: longer by the object's scale, where it should be shorter
  const along = (way: Vec3, k: number) => dot(way, [at(o.matrixWorld, k), at(o.matrixWorld, 4 + k), at(o.matrixWorld, 8 + k)]);
  const inside = (way: Vec3): Vec3 => (s.str('space') === 'GLOBAL' ? [along(way, 0), along(way, 1), along(way, 2)] : way);
  const way = inside(own);
  const share = influence(me.groups, s);
  const middle = s.num('mid_level');
  for (let v = 0; v < me.vertCount; v++) {
    const [shade, much] = [textured?.(v), s.num('strength') * share(v)];
    if (dir === 'RGB_TO_XYZ' && shade) {
      out.setVert(v, add(me.vert(v), scale(inside([shade.rgb[0] - middle, shade.rgb[1] - middle, shade.rgb[2] - middle]), much)));
      continue;
    }
    const d = ((shade?.value ?? 1) - middle) * much;
    out.setVert(v, add(me.vert(v), scale(normals ? (normals[v] ?? [0, 0, 0]) : way, d)));
  }
  return out;
}

/** For a bend about X, Y and Z: the axis it runs along, the one it turns toward, and the one it leaves */
const BENDS = [[2, 1, 0], [2, 0, 1], [0, 1, 2]];
/** The least distance between the limits, so that nothing is divided by 0 */
const NARROWEST = 2 ** -23;
/** Less of a turn than this for each unit of length is no bend */
const STRAIGHT = 1e-6;
/** Simple Deform: twist, bend, taper or stretch along an axis, between limits of the mesh's extent on it */
export function simpleDeform(me: MeshData, s: Settings, _: unknown, o: Obj): MeshData {
  const method = s.str('deform_method');
  const axis = 'XYZ'.indexOf(s.str('deform_axis'));
  const [l = 2, a = 0, b = 1] = method === 'BEND' ? (BENDS[axis] ?? []) : [axis, (axis + 1) % 3, (axis + 2) % 3];
  const origin = s.get('origin');
  const into = origin instanceof Obj ? mul(invert(origin.matrixWorld), o.matrixWorld) : undefined;
  const back = into && invert(into);
  const places = Array.from({ length: me.vertCount }, (_x, v) => (into ? transformPoint(into, me.vert(v)) : me.vert(v)));
  let [low, high] = [Infinity, -Infinity];
  for (const p of places) {
    low = Math.min(low, at(p, l));
    high = Math.max(high, at(p, l));
  }
  const [from = 0, to = 0] = s.nums('limits').map((share) => f32(low + share * (high - low)));
  // How much each unit of length between the limits turns or grows by
  const rate = f32(s.num(method === 'TWIST' || method === 'BEND' ? 'angle' : 'factor') / Math.max(NARROWEST, to - from));
  if (method === 'BEND' && Math.abs(rate) < STRAIGHT) return me;
  // A locked axis stays as it is, and the other goes as if there were nothing on it; a bend knows no locks
  const locks = [s.bool('lock_x'), s.bool('lock_y'), s.bool('lock_z')];
  const share = influence(me.groups, s);
  const out = me.copy();
  places.forEach((p, v) => {
    const w = share(v);
    if (!w) return;
    const along = at(p, l);
    const held = Math.min(to, Math.max(from, along));
    const much = f32(held * rate);
    const moved: Vec3 = [...p];
    if (method === 'BEND') {
      // Around a center to the side; what is past the limits goes straight on
      const [center, past] = [1 / rate, along - held];
      const [cos, sin, far] = [Math.cos(much), Math.sin(much), center - at(p, a)];
      moved[l] = far * sin + past * cos;
      moved[a] = center - far * cos + past * sin;
    } else {
      const [x, y] = [locks[a] ? 0 : at(p, a), locks[b] ? 0 : at(p, b)];
      // Two rows of the matrix that turns the two axes across, or sizes them
      const grown = method === 'TAPER' ? 1 + much : 1 - rate + much * held;
      const [cos, sin] = method === 'TWIST' ? [Math.cos(much), Math.sin(much)] : [grown, 0];
      moved[a] = x * cos - y * sin + (at(p, a) - x);
      moved[b] = x * sin + y * cos + (at(p, b) - y);
      if (method === 'STRETCH') moved[l] = along + much;
    }
    const mixed = w === 1 ? moved : add(p, scale(sub(moved, p), w));
    out.setVert(v, back ? transformPoint(back, mixed) : mixed);
  });
  return out;
}

/** Smooth: each step moves every vertex toward the mean of its edges' midpoints by the factor, on the chosen axes */
export function smooth(me: MeshData, s: Settings): MeshData {
  const fac = s.num('factor');
  const share = influence(me.groups, s);
  const axes = [s.bool('use_x'), s.bool('use_y'), s.bool('use_z')];
  const out = me.copy();
  for (let it = 0; it < Math.round(s.num('iterations')); it++) {
    const sum = Array.from({ length: me.vertCount * 3 }, () => 0);
    const num = Array.from({ length: me.vertCount }, () => 0);
    for (let e = 0; e < me.edges.length / 2; e++) {
      const a = at(me.edges, e * 2);
      const b = at(me.edges, e * 2 + 1);
      const pa = out.vert(a);
      const pb = out.vert(b);
      for (let i = 0; i < 3; i++) {
        sum[a * 3 + i] = at(sum, a * 3 + i) + at(pb, i);
        sum[b * 3 + i] = at(sum, b * 3 + i) + at(pa, i);
      }
      num[a] = at(num, a) + 1;
      num[b] = at(num, b) + 1;
    }
    for (let v = 0; v < me.vertCount; v++) {
      const k = at(num, v);
      const p = out.vert(v);
      const f = fac * share(v);
      // The mean of the edges' midpoints, and the origin where there are none
      for (let i = 0; i < 3; i++) if (axes[i]) p[i] = ((at(sum, v * 3 + i) + k * at(p, i)) / (2 * k || 1)) * f + at(p, i) * (1 - f);
      out.setVert(v, p);
    }
  }
  return out;
}

/** Edge Split: the faces around a vertex split into fans at sharp edges (marked, or over the angle); each fan past the first gets its own copy of the vertex */
export function edgeSplit(me: MeshData, s: Settings): MeshData {
  const byAngle = s.bool('use_edge_angle');
  const bySharp = s.bool('use_edge_sharp');
  const cosLimit = Math.cos(s.num('split_angle'));
  const normals = Array.from({ length: me.faceCount }, (_, f) => me.faceNormal(f));
  const sides = new Sides(me);
  const ends = (e: number): [number, number] => [at(me.edges, e * 2), at(me.edges, e * 2 + 1)];
  // Each edge between two faces that parts them
  const split = Array.from({ length: sides.count }, (_, k) => {
    if (sides.uses[k] !== 2) return true;
    if (!byAngle) return false;
    const [a = UP, b = UP] = sides.facesOn(k).map((f) => normals[f]);
    return dot(a, b) < cosLimit;
  });
  if (bySharp) me.sharpEdge.forEach((sharp, e) => {
    const k = sharp ? sides.edges.at(...ends(e)) : -1;
    if (k >= 0) split[k] = true;
  });
  // Corners by vertex, then fans: corners joined across an edge that is not split
  const out = me.copy();
  /** The vertex each new one is a copy of */
  const madeOf: number[] = [];
  const cornersOf = new Map<number, number[]>();
  me.loopVert.forEach((v, l) => {
    const list = cornersOf.get(v);
    if (list) list.push(l);
    else cornersOf.set(v, [l]);
  });
  for (const [v, corners] of cornersOf) {
    const fan = new Map<number, number>();
    let fans = 0;
    for (const c of corners) {
      if (fan.has(c)) continue;
      const id = fans++;
      const stack = [c];
      fan.set(c, id);
      while (stack.length) {
        const l = stack.pop() ?? 0;
        const f = at(sides.faceOf, l);
        const start = at(me.loopStart, f);
        for (const k of [at(sides.ofCorner, l), at(sides.ofCorner, l === start ? start + at(me.loopTotal, f) - 1 : l - 1)]) {
          if (split[k]) continue;
          for (const g of sides.facesOn(k)) {
            if (g === f) continue;
            const gl = me.cornerAt(g, v);
            if (!fan.has(gl)) {
              fan.set(gl, id);
              stack.push(gl);
            }
          }
        }
      }
    }
    const copies = [v];
    for (let i = 1; i < fans; i++) {
      copies.push(out.vertCount);
      madeOf.push(v);
      out.keepVert(me, v);
    }
    for (const [l, id] of fan) out.loopVert[l] = at(copies, id);
  }
  out.select = undefined;
  // The edges are those of the faces, sharp on every copy, and those that had no face
  const loose = Array.from({ length: me.edges.length / 2 }, (_, e) => e).filter((e) => !sides.edges.has(...ends(e)));
  out.dropEdges();
  for (const e of loose) out.addEdge(...ends(e));
  out.calcEdges();
  const marks = me.edgeMarks();
  const from = (v: number): number => (v < me.vertCount ? v : at(madeOf, v - me.vertCount));
  out.markEdges((a, b) => marks.get(from(a), from(b)));
  if (me.hasCustomNormals) out.setNormals(me.cornerNormals());
  return out;
}
