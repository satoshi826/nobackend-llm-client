// The smaller modifiers: Triangulate, Weld, Displace, Simple Deform, Smooth, Edge Split and Screw, as
// Blender 5.3 computes them
import { SIZES } from './attributes';
import { carry, kept } from './carry';
import { heldColors, shownColors } from './colors';
import { UvLayer } from './columns';
import { influence, taken } from './influence';
import { add, at, dot, f32, length, scale, sub, transformPoint, UP, type Vec3 } from './math';
import { edgeKey, MeshData } from './mesh';
import type { Settings } from './modifiers';
import { Texture, unsupported, type Obj } from './scene';
import { textureAt } from './texture';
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
  out.uvLayers = me.uvLayers.map((l) => new UvLayer(l.name));
  out.activeUv = me.activeUv;
  out.renderUv = me.renderUv;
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
    const corners = n > 4 ? splitNgon(vs, me.faceNormal(f), ngon) : splitsFromFirst(vs, me.faceNormal(f), quad) ? [0, 1, 2, 0, 2, 3] : [1, 2, 3, 3, 0, 1];
    for (let i = 0; i < corners.length; i += 3) push(corners.slice(i, i + 3).map((c) => s0 + c), f);
  }
  out.calcEdges();
  out.sharpen(me.sharpPairs());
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
  for (const a of out.attributes) if (a.domain === 'POINT') mean(a.v, SIZES[a.type], (x) => (a.type === 'BOOLEAN' ? Number(x > 0) : kept(a.type, x)));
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
  const near = nearX(me, thr);
  const takes = taken(me.groups, s);
  const merged = new Map<number, number[]>();
  for (let v = 0; v < me.vertCount; v++) {
    if (map[v] !== v || !takes(v)) continue;
    const p = me.vert(v);
    for (const u of near(p[0])) {
      if (u <= v || map[u] !== u || !takes(u) || length(sub(p, me.vert(u))) > thr) continue;
      map[u] = v;
      const set = merged.get(v);
      if (set) set.push(u);
      else merged.set(v, [v, u]);
    }
  }
  const { me: carried, restore } = carry(averaged(me, [...merged.values()]));
  return restore(weld(carried, map));
}

/** Displace: every vertex moves by (texture − mid level) · strength, along its normal or an axis; without a texture, as by one of 1 everywhere */
export function displace(me: MeshData, s: Settings, _: unknown, o: Obj): MeshData {
  if (s.str('space') === 'GLOBAL' && s.str('direction') !== 'NORMAL') throw unsupported("DisplaceModifier.space 'GLOBAL'", 'Use LOCAL.');
  const dir = s.str('direction');
  if (dir === 'CUSTOM_NORMAL' || dir === 'RGB_TO_XYZ') throw unsupported(`DisplaceModifier.direction '${dir}'`, 'Use NORMAL, X, Y or Z.');
  const texture = s.get('texture');
  const coords = s.str('texture_coords');
  if (texture instanceof Texture && coords !== 'LOCAL' && coords !== 'GLOBAL') throw unsupported(`DisplaceModifier.texture_coords '${coords}'`, 'Use LOCAL or GLOBAL.');
  const world = coords === 'GLOBAL' ? o.matrixWorld : undefined;
  const out = me.copy();
  const normals = dir === 'NORMAL' ? me.vertexNormals() : [];
  const axis = 'XYZ'.indexOf(dir);
  const share = influence(me.groups, s);
  for (let v = 0; v < me.vertCount; v++) {
    const p = me.vert(v);
    const d = ((texture instanceof Texture ? textureAt(texture, world ? transformPoint(world, p) : p) : 1) - s.num('mid_level')) * s.num('strength') * share(v);
    if (axis >= 0) p[axis] = at(p, axis) + d;
    else {
      const n = normals[v] ?? [0, 0, 0];
      for (let i = 0; i < 3; i++) p[i] = at(p, i) + at(n, i) * d;
    }
    out.setVert(v, p);
  }
  return out;
}

/** Simple Deform: twist, bend, taper or stretch along an axis, between limits of the mesh's extent on it */
export function simpleDeform(me: MeshData, s: Settings): MeshData {
  const mode = s.str('deform_method');
  const axis = 'XYZ'.indexOf(s.str('deform_axis'));
  const bend = mode === 'BEND';
  const limitAxis = bend ? (axis === 2 ? 0 : 2) : axis;
  let lower = Infinity;
  let upper = -Infinity;
  for (let v = 0; v < me.vertCount; v++) {
    lower = Math.min(lower, at(me.co, v * 3 + limitAxis));
    upper = Math.max(upper, at(me.co, v * 3 + limitAxis));
  }
  const lim = s.nums('limits');
  const lo = f32(lower + (upper - lower) * at(lim, 0));
  const hi = f32(lower + (upper - lower) * at(lim, 1));
  const factor = f32(s.num(bend || mode === 'TWIST' ? 'angle' : 'factor') / Math.max(1.1920929e-7, hi - lo));
  if (bend && Math.abs(factor) < 1e-6) return me;
  const out = me.copy();
  const share = influence(me.groups, s);
  for (let v = 0; v < me.vertCount; v++) {
    const src = me.vert(v);
    // The deform axis taken to Z (bend keeps its own axes)
    let co: Vec3 = bend || axis === 2 ? [...src] : axis === 0 ? [src[1], src[2], src[0]] : [src[2], src[0], src[1]];
    const dcut: Vec3 = [0, 0, 0];
    const la = bend ? limitAxis : 2;
    const val = Math.min(hi, Math.max(lo, at(co, la)));
    dcut[la] = at(co, la) - val;
    co[la] = val;
    const [x, y, z] = co;
    if (mode === 'TWIST') {
      const t = z * factor;
      co = [x * Math.cos(t) - y * Math.sin(t), x * Math.sin(t) + y * Math.cos(t), z];
      co = [co[0] + dcut[0], co[1] + dcut[1], co[2] + dcut[2]];
    } else if (mode === 'TAPER') {
      const k = z * factor;
      co = [x + x * k + dcut[0], y + y * k + dcut[1], z + dcut[2]];
    } else if (mode === 'STRETCH') {
      const k = z * z * factor - factor + 1;
      co = [x * k + dcut[0], y * k + dcut[1], z * (1 + factor) + dcut[2]];
    } else {
      const t = (axis === 2 ? x : z) * factor;
      const sn = Math.sin(t);
      const cs = Math.cos(t);
      const r = 1 / factor;
      if (axis === 0) co = [x + dcut[0], (y - r) * cs + r + sn * dcut[2], -(y - r) * sn + cs * dcut[2]];
      else if (axis === 1) co = [(x - r) * cs + r + sn * dcut[2], y + dcut[1], -(x - r) * sn + cs * dcut[2]];
      else co = [-(y - r) * sn + cs * dcut[0], (y - r) * cs + r + sn * dcut[0], z + dcut[2]];
    }
    const back: Vec3 = bend || axis === 2 ? co : axis === 0 ? [co[2], co[0], co[1]] : [co[1], co[2], co[0]];
    const w = share(v);
    out.setVert(v, w === 1 ? back : add(src, scale(sub(back, src), w)));
  }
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
  const edgeFaces = new Map<number, number[]>();
  for (let f = 0; f < me.faceCount; f++) {
    const vs = me.faceVerts(f);
    vs.forEach((v, i) => {
      const k = edgeKey(v, at(vs, (i + 1) % vs.length));
      const list = edgeFaces.get(k);
      if (list) list.push(f);
      else edgeFaces.set(k, [f]);
    });
  }
  const sharpKeys = new Set<number>();
  for (let e = 0; e < me.edges.length / 2; e++) if (me.sharpEdge[e]) sharpKeys.add(edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1)));
  const split = (k: number) => {
    const fs = edgeFaces.get(k) ?? [];
    if (fs.length !== 2) return true;
    if (bySharp && sharpKeys.has(k)) return true;
    if (!byAngle) return false;
    const [a, b] = fs.map((f): Vec3 => normals[f] ?? [0, 0, 0]);
    return a !== undefined && b !== undefined && dot(a, b) < cosLimit;
  };
  // Corners by vertex, then fans: corners joined across an edge that is not split
  const out = me.copy();
  const cornersOf = new Map<number, number[]>();
  me.loopVert.forEach((v, l) => {
    const list = cornersOf.get(v);
    if (list) list.push(l);
    else cornersOf.set(v, [l]);
  });
  const faceOf = me.loopFaces();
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
        const f = at(faceOf, l);
        const vs = me.faceVerts(f);
        const i = vs.indexOf(v);
        for (const w of [at(vs, (i + 1) % vs.length), at(vs, (i + vs.length - 1) % vs.length)]) {
          const k = edgeKey(v, w);
          if (split(k)) continue;
          for (const g of edgeFaces.get(k) ?? []) {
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
      out.addVert(...me.vert(v));
    }
    for (const [l, id] of fan) out.loopVert[l] = at(copies, id);
  }
  out.select = undefined;
  // The edges are those of the faces, sharp on every copy, and those that had no face
  const used = new Set(edgeFaces.keys());
  const loose = Array.from({ length: me.edges.length / 2 }, (_, e) => e).filter((e) => !used.has(edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1))));
  out.edges = loose.flatMap((e) => [at(me.edges, e * 2), at(me.edges, e * 2 + 1)]);
  out.sharpEdge = loose.map((e) => at(me.sharpEdge, e));
  out.calcEdges();
  out.sharpen(
    [...me.loopTotal].flatMap((n, f) => {
      const s0 = at(me.loopStart, f);
      return Array.from({ length: n }, (_, i): [number, number] => [s0 + i, s0 + ((i + 1) % n)]).filter(([a, b]) => sharpKeys.has(edgeKey(at(me.loopVert, a), at(me.loopVert, b)))).map(([a, b]): [number, number] => [at(out.loopVert, a), at(out.loopVert, b)]);
    })
  );
  if (me.hasCustomNormals) out.setNormals(me.cornerNormals());
  return out;
}
