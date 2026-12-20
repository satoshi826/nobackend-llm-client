// The smaller modifiers: Triangulate, Weld, Displace (by strength, without a texture), Simple Deform, Smooth, Edge Split and Screw, as
// Blender 5.3 computes them
import { at, dot, f32, length, sub, type Vec3 } from './math';
import { MeshData } from './mesh';
import type { Settings } from './modifiers';
import { triangulate } from './polyfill';
import { unsupported } from './scene';
import { weld } from './weld';

/** Triangulate: quads by the chosen diagonal, n-gons by ear clipping (CLIP); faces under min_vertices stay */
export function triangulateModifier(me: MeshData, s: Settings): MeshData {
  const quad = s.str('quad_method');
  const ngon = s.str('ngon_method');
  const min = Math.max(4, s.num('min_vertices'));
  if (quad === 'BEAUTY') throw unsupported("TriangulateModifier.quad_method 'BEAUTY'", 'Use SHORTEST_DIAGONAL, FIXED, FIXED_ALTERNATE or LONGEST_DIAGONAL.');
  const out = new MeshData();
  out.co = [...me.co];
  out.uvLayers = me.uvLayers.map((l) => ({ name: l.name, uv: [] }));
  out.activeUv = me.activeUv;
  const push = (corners: number[], f: number) => {
    out.loopStart.push(out.loopVert.length);
    out.loopTotal.push(corners.length);
    out.loopVert.push(...corners.map((l) => at(me.loopVert, l)));
    out.sharpFace.push(me.sharpFace[f] ?? false);
    out.materialIndex.push(me.materialIndex[f] ?? 0);
    me.uvLayers.forEach((l, i) => out.uvLayers[i]?.uv.push(...corners.flatMap((c) => [at(l.uv, c * 2), at(l.uv, c * 2 + 1)])));
  };
  for (let f = 0; f < me.faceCount; f++) {
    const s0 = at(me.loopStart, f);
    const n = at(me.loopTotal, f);
    if (n < min) {
      push(Array.from({ length: n }, (_, i) => s0 + i), f);
      continue;
    }
    if (n === 4) {
      const p = [0, 1, 2, 3].map((i) => me.vert(at(me.loopVert, s0 + i)));
      const [p0, p1, p2, p3] = p;
      if (!p0 || !p1 || !p2 || !p3) continue;
      const d02 = length(sub(p0, p2));
      const d13 = length(sub(p1, p3));
      // A tie splits from the second corner
      const alt = quad === 'FIXED_ALTERNATE' || (quad === 'SHORTEST_DIAGONAL' && d13 <= d02) || (quad === 'LONGEST_DIAGONAL' && d13 > d02);
      if (alt) {
        push([s0 + 1, s0 + 2, s0 + 3], f);
        push([s0 + 3, s0, s0 + 1], f);
      } else {
        push([s0, s0 + 1, s0 + 2], f);
        push([s0, s0 + 2, s0 + 3], f);
      }
      continue;
    }
    if (ngon === 'BEAUTY') throw unsupported("TriangulateModifier.ngon_method 'BEAUTY' on faces of more than four corners", 'Set ngon_method to CLIP.');
    const t = triangulate(me, f);
    for (let i = 0; i < t.length; i += 3) push([at(t, i), at(t, i + 1), at(t, i + 2)], f);
  }
  out.calcEdges();
  return out;
}

/** Weld (ALL): each vertex nearer than the threshold to an earlier one merges into the earliest of them */
export function weldModifier(me: MeshData, s: Settings): MeshData {
  const thr = s.num('merge_threshold');
  const map = Array.from({ length: me.vertCount }, (_, i) => i);
  for (let v = 0; v < me.vertCount; v++) {
    if (map[v] !== v) continue;
    const p = me.vert(v);
    for (let u = v + 1; u < me.vertCount; u++) if (map[u] === u && length(sub(p, me.vert(u))) <= thr) map[u] = v;
  }
  return weld(me, map);
}

/** Displace without a texture: every vertex moves by (1 − mid level) · strength, along its normal or an axis */
export function displace(me: MeshData, s: Settings): MeshData {
  if (s.str('space') === 'GLOBAL' && s.str('direction') !== 'NORMAL') throw unsupported("DisplaceModifier.space 'GLOBAL'", 'Use LOCAL.');
  const dir = s.str('direction');
  if (dir === 'CUSTOM_NORMAL' || dir === 'RGB_TO_XYZ') throw unsupported(`DisplaceModifier.direction '${dir}'`, 'Use NORMAL, X, Y or Z.');
  const d = (1 - s.num('mid_level')) * s.num('strength');
  const out = me.copy();
  const normals = dir === 'NORMAL' ? me.vertexNormals() : [];
  const axis = 'XYZ'.indexOf(dir);
  for (let v = 0; v < me.vertCount; v++) {
    const p = me.vert(v);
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
    out.setVert(v, back);
  }
  return out;
}

/** Smooth: each step moves every vertex toward the mean of its edges' midpoints by the factor, on the chosen axes */
export function smooth(me: MeshData, s: Settings): MeshData {
  const fac = s.num('factor');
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
      if (!k) continue;
      const p = out.vert(v);
      // The mean of the edges' midpoints
      for (let i = 0; i < 3; i++) if (axes[i]) p[i] = ((at(sum, v * 3 + i) + k * at(p, i)) / (2 * k)) * fac + at(p, i) * (1 - fac);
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
  const key = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  const edgeFaces = new Map<string, number[]>();
  for (let f = 0; f < me.faceCount; f++) {
    const vs = me.faceVerts(f);
    vs.forEach((v, i) => {
      const k = key(v, at(vs, (i + 1) % vs.length));
      edgeFaces.set(k, [...(edgeFaces.get(k) ?? []), f]);
    });
  }
  const sharpKeys = new Set<string>();
  for (let e = 0; e < me.edges.length / 2; e++) if (me.sharpEdge[e]) sharpKeys.add(key(at(me.edges, e * 2), at(me.edges, e * 2 + 1)));
  const split = (k: string) => {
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
  for (let l = 0; l < me.loopCount; l++) cornersOf.set(at(me.loopVert, l), [...(cornersOf.get(at(me.loopVert, l)) ?? []), l]);
  const faceOf = (l: number) => {
    let f = 0;
    while (f + 1 < me.faceCount && at(me.loopStart, f + 1) <= l) f++;
    return f;
  };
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
        const f = faceOf(l);
        const vs = me.faceVerts(f);
        const i = vs.indexOf(v);
        for (const w of [at(vs, (i + 1) % vs.length), at(vs, (i + vs.length - 1) % vs.length)]) {
          const k = key(v, w);
          if (split(k)) continue;
          for (const g of edgeFaces.get(k) ?? []) {
            if (g === f) continue;
            const gl = at(me.loopStart, g) + me.faceVerts(g).indexOf(v);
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
      out.co.push(...me.vert(v));
    }
    for (const [l, id] of fan) out.loopVert[l] = at(copies, id);
  }
  out.select = undefined;
  out.calcEdges();
  return out;
}

/** Screw: the profile turned about an axis of the object, in steps, rising by the screw offset, as many times as the iterations */
export function screw(me: MeshData, s: Settings): MeshData {
  const axis = 'XYZ'.indexOf(s.str('axis'));
  const steps = Math.max(1, Math.round(s.num('steps')));
  const iterations = Math.max(1, Math.round(s.num('iterations')));
  const angle = s.num('angle');
  const offset = s.num('screw_offset');
  const flip = s.bool('use_normal_flip');
  const n = me.vertCount;
  const closed = Math.abs(Math.abs(angle) - 2 * Math.PI) < 1e-6 && offset === 0 && iterations === 1;
  const rings = closed ? steps : steps * iterations + 1;
  const out = new MeshData();
  const total = angle * iterations;
  for (let k = 0; k < rings; k++) {
    const t = (total * k) / (steps * iterations);
    const c = Math.cos(t);
    const sn = Math.sin(t);
    const rise = (offset * iterations * k) / (steps * iterations);
    for (let v = 0; v < n; v++) {
      const p = me.vert(v);
      const [a, b] = axis === 0 ? [1, 2] : axis === 1 ? [2, 0] : [0, 1];
      const q: Vec3 = [...p];
      q[a] = at(p, a) * c - at(p, b) * sn;
      q[b] = at(p, a) * sn + at(p, b) * c;
      q[axis] = at(p, axis) + rise;
      out.co.push(f32(q[0]), f32(q[1]), f32(q[2]));
    }
  }
  const smooth = s.bool('use_smooth_shade');
  for (let k = 0; k < (closed ? rings : rings - 1); k++) {
    const k1 = (k + 1) % rings;
    for (let e = 0; e < me.edges.length / 2; e++) {
      const v1 = at(me.edges, e * 2);
      const v2 = at(me.edges, e * 2 + 1);
      const quad = [k * n + v1, k * n + v2, k1 * n + v2, k1 * n + v1];
      out.loopStart.push(out.loopVert.length);
      out.loopTotal.push(4);
      out.loopVert.push(...(flip !== angle < 0 ? quad.reverse() : quad));
      out.sharpFace.push(!smooth);
      out.materialIndex.push(0);
    }
  }
  out.calcEdges();
  return out;
}
