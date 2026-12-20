// Compares two glTF files as Blender's exporter writes them: nodes by name (transforms, hierarchy, extras), meshes by
// their triangles (positions, normals, UVs, whatever the order of vertices), materials, cameras and lights. Returns
// the differences, first ones first; none means they match
import { fieldsOf, isRecord } from '../../src/lib/parse';

type Json = Record<string, unknown>;
const TOL = 1e-4;

interface Gltf {
  json: Json;
  bin: Uint8Array;
}

export function parseGltf(bytes: Uint8Array, sidecar?: Uint8Array): Gltf {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) === 0x46546c67) {
    const jl = dv.getUint32(12, true);
    const json: unknown = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jl)));
    const bin = bytes.byteLength > 20 + jl ? bytes.subarray(28 + jl, 28 + jl + dv.getUint32(20 + jl, true)) : new Uint8Array();
    return { json: isRecord(json) ? json : {}, bin };
  }
  const json: unknown = JSON.parse(new TextDecoder().decode(bytes));
  return { json: isRecord(json) ? json : {}, bin: sidecar ?? new Uint8Array() };
}

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const rec = (v: unknown): Json => (isRecord(v) ? v : {});

function accessor(g: Gltf, i: unknown): number[][] {
  const a = rec(arr(g.json.accessors)[typeof i === 'number' ? i : -1]);
  const bv = rec(arr(g.json.bufferViews)[typeof a.bufferView === 'number' ? a.bufferView : -1]);
  const n = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[String(a.type)] ?? 1;
  const count = typeof a.count === 'number' ? a.count : 0;
  const off = (typeof bv.byteOffset === 'number' ? bv.byteOffset : 0) + (typeof a.byteOffset === 'number' ? a.byteOffset : 0);
  const dv = new DataView(g.bin.buffer, g.bin.byteOffset + off);
  const ct = a.componentType;
  const size = ct === 5126 || ct === 5125 ? 4 : ct === 5123 ? 2 : 1;
  const out: number[][] = [];
  for (let k = 0; k < count; k++) {
    const e: number[] = [];
    for (let c = 0; c < n; c++) {
      const o = (k * n + c) * size;
      e.push(ct === 5126 ? dv.getFloat32(o, true) : ct === 5125 ? dv.getUint32(o, true) : ct === 5123 ? dv.getUint16(o, true) : dv.getUint8(o));
    }
    out.push(e);
  }
  return out;
}

/** A primitive's triangles, each a key of its corners started from its least corner (so winding is kept) */
function triangles(g: Gltf, prim: Json): number[][] {
  const attrs = rec(prim.attributes);
  const pos = accessor(g, attrs.POSITION);
  const nrm = attrs.NORMAL === undefined ? [] : accessor(g, attrs.NORMAL);
  const uvs = Object.keys(attrs).filter((k) => k.startsWith('TEXCOORD_')).sort().map((k) => accessor(g, attrs[k]));
  const idx = accessor(g, prim.indices).map((x) => x[0] ?? 0);
  const corner = (i: number) => [...(pos[i] ?? []), ...(nrm[i] ?? []), ...uvs.flatMap((u) => u[i] ?? [])];
  const out: number[][] = [];
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const cs = [corner(idx[t] ?? 0), corner(idx[t + 1] ?? 0), corner(idx[t + 2] ?? 0)];
    const key = (c: number[]) => c.slice(0, 3).map((x) => Math.round(x * 1000)).join(',');
    let s = 0;
    for (let k = 1; k < 3; k++) if (key(cs[k] ?? []) < key(cs[s] ?? [])) s = k;
    out.push([...(cs[s] ?? []), ...(cs[(s + 1) % 3] ?? []), ...(cs[(s + 2) % 3] ?? [])]);
  }
  const k = (t: number[]) => t.map((x) => Math.round(x * 1000)).join(',');
  return out.sort((a, b) => (k(a) < k(b) ? -1 : k(a) > k(b) ? 1 : 0));
}

function close(a: unknown, b: unknown, path: string, out: string[], tol = 1e-5): void {
  if (out.length > 8) return;
  if (typeof a === 'number' && typeof b === 'number') {
    if (Math.abs(a - b) > tol * Math.max(1, Math.abs(a), Math.abs(b))) out.push(`${path}: blender ${a}, ours ${b}`);
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) out.push(`${path}: blender ${JSON.stringify(a)}, ours ${JSON.stringify(b)}`);
    else a.forEach((x, i) => close(x, b[i], `${path}[${i}]`, out, tol));
    return;
  }
  if (isRecord(a) && isRecord(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) close(a[k], b[k], `${path}.${k}`, out, tol);
    return;
  }
  if (a !== b) out.push(`${path}: blender ${JSON.stringify(a)}, ours ${JSON.stringify(b)}`);
}

function byName(list: unknown[]): Map<string, Json> {
  const m = new Map<string, Json>();
  for (const x of list) {
    const r = rec(x);
    m.set(String(r.name), r);
  }
  return m;
}

/**
 * q and -q are the same rotation. Both exporters make w ≥ 0, but when w is within float32 noise of 0 its sign
 * follows rounding that this bpy (float64) and Blender (float32) do differently: the first component not near 0 is
 * made positive instead
 */
function canonical(q: unknown): unknown {
  if (!Array.isArray(q) || q.length !== 4 || !q.every((x) => typeof x === 'number')) return q;
  const w = Number(q[3]);
  if (Math.abs(w) > 1e-6) return q;
  const lead = q.map(Number).find((x) => Math.abs(x) > 1e-6) ?? 1;
  return lead < 0 ? q.map((x) => -Number(x)) : q;
}

/** Marks a difference only in how the same surface is cut into triangles (Boolean results) */
export const SAME_SURFACE = '(same surface)';

/** Whether two triangle lists make the same surface: the same vertex positions, total area and enclosed volume */
function sameSurface(a: number[][], b: number[][]): boolean {
  const sig = (ts: number[][]) => {
    const per = (ts[0]?.length ?? 9) / 3;
    const pts = new Set<string>();
    let area = 0;
    let vol = 0;
    for (const t of ts) {
      const p = [0, 1, 2].map((c) => t.slice(c * per, c * per + 3));
      for (const q of p) pts.add(q.map((x) => Math.round(x * 1e3)).join(','));
      const [A = [], B = [], C = []] = p;
      const u = [0, 1, 2].map((i) => (B[i] ?? 0) - (A[i] ?? 0));
      const v = [0, 1, 2].map((i) => (C[i] ?? 0) - (A[i] ?? 0));
      const n = [(u[1] ?? 0) * (v[2] ?? 0) - (u[2] ?? 0) * (v[1] ?? 0), (u[2] ?? 0) * (v[0] ?? 0) - (u[0] ?? 0) * (v[2] ?? 0), (u[0] ?? 0) * (v[1] ?? 0) - (u[1] ?? 0) * (v[0] ?? 0)];
      area += Math.hypot(...n) / 2;
      vol += ((A[0] ?? 0) * (n[0] ?? 0) + (A[1] ?? 0) * (n[1] ?? 0) + (A[2] ?? 0) * (n[2] ?? 0)) / 6;
    }
    return { pts: [...pts].sort().join(';'), area, vol };
  };
  const x = sig(a);
  const y = sig(b);
  return x.pts === y.pts && Math.abs(x.area - y.area) < 1e-4 * Math.max(1, x.area) && Math.abs(x.vol - y.vol) < 1e-4 * Math.max(1, Math.abs(x.vol));
}

/**
 * Whether two sets of triangles cut the same flat polygons: grouped by plane, each group has the same corners (all
 * they carry) and the same area
 */
function samePolygons(a: number[][], b: number[][]): boolean {
  const near = (p: number[], q: number[]) => p.every((x, i) => Math.abs(x - (q[i] ?? NaN)) < 1e-3);
  const per = (a[0]?.length ?? b[0]?.length ?? 9) / 3;
  const groups = (ts: number[][]) => {
    const m = new Map<string, { corners: number[][]; area: number }>();
    for (const t of ts) {
      const p = [0, 1, 2].map((c) => t.slice(c * per, c * per + 3));
      const [A = [], B = [], C = []] = p;
      const u = [0, 1, 2].map((i) => (B[i] ?? 0) - (A[i] ?? 0));
      const v = [0, 1, 2].map((i) => (C[i] ?? 0) - (A[i] ?? 0));
      const n = [(u[1] ?? 0) * (v[2] ?? 0) - (u[2] ?? 0) * (v[1] ?? 0), (u[2] ?? 0) * (v[0] ?? 0) - (u[0] ?? 0) * (v[2] ?? 0), (u[0] ?? 0) * (v[1] ?? 0) - (u[1] ?? 0) * (v[0] ?? 0)];
      const len = Math.hypot(...n);
      if (len < 1e-12) return undefined;
      const nn = n.map((x) => x / len);
      const d = nn.reduce((acc, x, i) => acc + x * (A[i] ?? 0), 0);
      const key = [...nn, d].map((x) => Math.round(x * 1e3)).join(',');
      const g = m.get(key) ?? { corners: [], area: 0 };
      for (let c = 0; c < 3; c++) {
        const corner = t.slice(c * per, c * per + per);
        if (!g.corners.some((q) => near(q, corner))) g.corners.push(corner);
      }
      g.area += len / 2;
      m.set(key, g);
    }
    return m;
  };
  const x = groups(a);
  const y = groups(b);
  if (!x || !y || x.size !== y.size) return false;
  for (const [k, g] of x) {
    const h = y.get(k);
    if (!h || Math.abs(g.area - h.area) > 1e-4 * Math.max(1, g.area) || g.corners.length !== h.corners.length || !g.corners.every((q) => h.corners.some((r) => near(q, r)))) return false;
  }
  return true;
}

export function compareGltf(blender: Gltf, ours: Gltf): string[] {
  const out: string[] = [];
  const bn = arr(blender.json.nodes);
  const on = arr(ours.json.nodes);
  const nodeView = (g: Gltf, n: Json) => {
    const nm = (list: unknown, i: unknown) => (typeof i === 'number' ? String(rec(arr(list)[i]).name) : undefined);
    return {
      translation: n.translation ?? [0, 0, 0],
      rotation: canonical(n.rotation ?? [0, 0, 0, 1]),
      scale: n.scale ?? [1, 1, 1],
      mesh: nm(g.json.meshes, n.mesh),
      camera: nm(g.json.cameras, n.camera),
      light: fieldsOf(fieldsOf(n.extensions).KHR_lights_punctual).light === undefined ? undefined : 'light',
      children: arr(n.children).map((c) => (typeof c === 'number' ? String(rec(arr(g.json.nodes)[c]).name) : '')).sort(),
      extras: n.extras
    };
  };
  const bNodes = byName(bn);
  const oNodes = byName(on);
  for (const [name, b] of bNodes) {
    const o = oNodes.get(name);
    if (!o) {
      out.push(`node ${name}: missing in ours`);
      continue;
    }
    // Blender's mathutils computes in float32 (with fused multiply-adds), this bpy in float64 rounded to float32 on
    // store: a nearly parallel cross product, as scripts make to build a frame, can grow that to 1e-4 in a rotation
    close(nodeView(blender, b), nodeView(ours, o), `node ${name}`, out, 5e-4);
  }
  for (const name of oNodes.keys()) if (!bNodes.has(name)) out.push(`node ${name}: only in ours`);
  const roots = (g: Gltf) => arr(rec(arr(g.json.scenes)[0]).nodes).map((i) => (typeof i === 'number' ? String(rec(arr(g.json.nodes)[i]).name) : '')).sort();
  close(roots(blender), roots(ours), 'scene roots', out);
  // Meshes, by name: their primitives by material
  const bm = byName(arr(blender.json.meshes));
  const om = byName(arr(ours.json.meshes));
  const matName = (g: Gltf, i: unknown) => (typeof i === 'number' ? String(rec(arr(g.json.materials)[i]).name) : '(none)');
  for (const [name, b] of bm) {
    const o = om.get(name);
    if (!o) {
      out.push(`mesh ${name}: missing in ours`);
      continue;
    }
    close(b.extras, o.extras, `mesh ${name} extras`, out);
    const bp = new Map(arr(b.primitives).map((p) => [matName(blender, rec(p).material), rec(p)]));
    const op = new Map(arr(o.primitives).map((p) => [matName(ours, rec(p).material), rec(p)]));
    close([...bp.keys()].sort(), [...op.keys()].sort(), `mesh ${name} materials`, out);
    for (const [m, p] of bp) {
      const q = op.get(m);
      if (!q) continue;
      const ba = Object.keys(rec(p.attributes)).sort();
      const oa = Object.keys(rec(q.attributes)).sort();
      if (ba.join() !== oa.join()) {
        out.push(`mesh ${name} [${m}] attributes: blender ${ba.join(' ')}, ours ${oa.join(' ')}`);
        continue;
      }
      const bt = triangles(blender, p);
      const ot = triangles(ours, q);
      const surface = () => (sameSurface(bt, ot) ? `${SAME_SURFACE} mesh ${name} [${m}]: same surface (positions, area, volume), other triangles` : undefined);
      if (bt.length !== ot.length) {
        out.push(surface() ?? `mesh ${name} [${m}]: blender ${bt.length} triangles, ours ${ot.length}`);
        continue;
      }
      // Pair triangles by their positions; then compare what the pairs carry
      const pk = (t: number[]) => {
        const per = t.length / 3;
        return [0, 1, 2].flatMap((c) => t.slice(c * per, c * per + 3)).map((x) => Math.round(x * 1000)).join(',');
      };
      const pool = new Map<string, number[][]>();
      for (const t of ot) {
        const list = pool.get(pk(t)) ?? [];
        list.push(t);
        pool.set(pk(t), list);
      }
      const r4 = (t: number[]) => JSON.stringify(t.map((x) => +x.toFixed(4)));
      const per = (bt[0]?.length ?? 9) / 3;
      const rot = (t: number[], r: number) => [...t.slice(r * per), ...t.slice(0, r * per)];
      const same = (a: number[], b: number[], n: number) => [0, 1, 2].every((c) => Array.from({ length: n }, (_, j) => j).every((j) => Math.abs((a[c * per + j] ?? 0) - (b[c * per + j] ?? 0)) < TOL * 10));
      /** The triangle of ours that matches t: all it carries if one does, else its positions only */
      const take = (t: number[]): { u: number[]; full: boolean } | undefined => {
        let fallback: { list: number[][]; i: number; r: number } | undefined;
        for (const key of [pk(t), ...pool.keys()]) {
          const l = pool.get(key);
          if (!l) continue;
          for (let i = 0; i < l.length; i++) for (let r = 0; r < 3; r++) {
            const u = rot(l[i] ?? [], r);
            if (same(t, u, per)) {
              l.splice(i, 1);
              return { u, full: true };
            }
            if (!fallback && same(t, u, 3)) fallback = { list: l, i, r };
          }
          if (key === pk(t) && fallback) break;
        }
        if (!fallback) return undefined;
        const u = rot(fallback.list[fallback.i] ?? [], fallback.r);
        fallback.list.splice(fallback.i, 1);
        return { u, full: false };
      };
      // Every triangle is looked at: the counts say whether only UVs (or only normals) differ
      const differ: Record<'normal' | 'uv', string[]> = { normal: [], uv: [] };
      let missing = '';
      const left: number[][] = [];
      for (const t of bt) {
        const hit = take(t);
        if (!hit) {
          left.push(t);
          continue;
        }
        if (!hit.full) {
          const k = t.findIndex((x, j) => Math.abs(x - (hit.u[j] ?? NaN)) > TOL * 10);
          differ[k % per < 6 ? 'normal' : 'uv'].push(`blender ${r4(t)}, ours ${r4(hit.u)}`);
        }
      }
      // Blender cuts a flat n-gon whose cuts tie (a regular polygon) differently from run to run: triangles that cut the
      // same flat polygons, with the same corners, are the same
      const first = left[0];
      if (first && !samePolygons(left, [...pool.values()].flat())) missing = (process.env.BPY_DIFF_STRICT ? undefined : surface()) ?? `mesh ${name} [${m}]: a triangle only in blender (triangulation or topology): ${r4(first)}`;
      if (missing) out.push(missing);
      else for (const what of ['normal', 'uv'] as const) if (differ[what].length) out.push(`mesh ${name} [${m}]: ${differ[what].length} of ${bt.length} triangles differ in ${what}; first: ${differ[what][0]}`);
    }
  }
  for (const name of om.keys()) if (!bm.has(name)) out.push(`mesh ${name}: only in ours`);
  const bmat = byName(arr(blender.json.materials));
  const omat = byName(arr(ours.json.materials));
  for (const [name, b] of bmat) close(b, omat.get(name), `material ${name}`, out);
  for (const name of omat.keys()) if (!bmat.has(name)) out.push(`material ${name}: only in ours`);
  close(byNameObj(arr(blender.json.cameras)), byNameObj(arr(ours.json.cameras)), 'cameras', out);
  const lights = (g: Gltf) => byNameObj(arr(fieldsOf(fieldsOf(g.json.extensions).KHR_lights_punctual).lights));
  close(lights(blender), lights(ours), 'lights', out);
  return out;
}

const byNameObj = (list: unknown[]) => Object.fromEntries(byName(list));
