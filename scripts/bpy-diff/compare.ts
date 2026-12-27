// Compares two glTF files as Blender's exporter writes them: nodes by name (transforms, hierarchy, extras), meshes by
// their triangles (positions, normals, UVs, colors, what moves them, morph targets, whatever the order of vertices), materials with
// their pictures, cameras, lights, skins and animations. Returns the differences, first ones first; none means they match
import { inflateSync } from 'node:zlib';
import { fieldsOf, isRecord } from '../../src/lib/parse';

type Json = Record<string, unknown>;
const TOL = 1e-4;

interface Gltf {
  json: Json;
  bin: Uint8Array;
}

/** Reads a glTF; compat: its lights, written in the SPEC lighting mode, as the COMPAT one writes them */
export function parseGltf(bytes: Uint8Array, sidecar?: Uint8Array, compat = false): Gltf {
  const g = read(bytes, sidecar);
  if (compat) for (const l of lightsOf(g)) if (isRecord(l) && typeof l.intensity === 'number') l.intensity /= 683;
  return g;
}

const lightsOf = (g: Gltf): unknown[] => arr(fieldsOf(fieldsOf(g.json.extensions).KHR_lights_punctual).lights);

function read(bytes: Uint8Array, sidecar?: Uint8Array): Gltf {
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

const accessor = (g: Gltf, i: unknown): number[][] => elements(g, rec(arr(g.json.accessors)[typeof i === 'number' ? i : -1]));

/** An accessor's elements: zeros without a buffer view, and its sparse values in place */
function elements(g: Gltf, a: Json): number[][] {
  const bv = rec(arr(g.json.bufferViews)[typeof a.bufferView === 'number' ? a.bufferView : -1]);
  const n = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[String(a.type)] ?? 1;
  const count = typeof a.count === 'number' ? a.count : 0;
  const off = (typeof bv.byteOffset === 'number' ? bv.byteOffset : 0) + (typeof a.byteOffset === 'number' ? a.byteOffset : 0);
  const dv = new DataView(g.bin.buffer, g.bin.byteOffset + off);
  const ct = a.componentType;
  const scale = a.normalized === true ? (ct === 5123 ? 65535 : 255) : 1;
  const size = ct === 5126 || ct === 5125 ? 4 : ct === 5123 ? 2 : 1;
  const out: number[][] = [];
  for (let k = 0; k < count; k++) {
    if (a.bufferView === undefined) {
      out.push(Array.from({ length: n }, () => 0));
      continue;
    }
    const e: number[] = [];
    for (let c = 0; c < n; c++) {
      const o = (k * n + c) * size;
      e.push((ct === 5126 ? dv.getFloat32(o, true) : ct === 5125 ? dv.getUint32(o, true) : ct === 5123 ? dv.getUint16(o, true) : dv.getUint8(o)) / scale);
    }
    out.push(e);
  }
  if (isRecord(a.sparse)) {
    const values = elements(g, { ...a, sparse: undefined, byteOffset: 0, ...rec(a.sparse.values), count: a.sparse.count });
    elements(g, { type: 'SCALAR', ...rec(a.sparse.indices), count: a.sparse.count }).forEach(([i = 0], k) => (out[i] = values[k] ?? []));
  }
  return out;
}

/** A primitive's triangles, each a key of its corners started from its least corner (so winding is kept) */
function triangles(g: Gltf, prim: Json, joints: number): number[][] {
  const attrs = rec(prim.attributes);
  const pos = accessor(g, attrs.POSITION);
  const nrm = attrs.NORMAL === undefined ? [] : accessor(g, attrs.NORMAL);
  const uvs = Object.keys(attrs).filter((k) => k.startsWith('TEXCOORD_')).sort().map((k) => accessor(g, attrs[k]));
  const idx = accessor(g, prim.indices).map((x) => x[0] ?? 0);
  const colors = Object.keys(attrs).filter((k) => k.startsWith('COLOR_')).sort().map((k) => accessor(g, attrs[k]));
  const moved = Object.keys(attrs).filter((k) => k.startsWith('JOINTS_')).map((k) => ({ by: accessor(g, attrs[k]), w: accessor(g, attrs[k.replace('JOINTS', 'WEIGHTS')]) }));
  /** How much each joint moves a vertex */
  const weights = (i: number) => {
    const all = Array.from({ length: moved.length ? joints : 0 }, () => 0);
    for (const { by, w } of moved) by[i]?.forEach((j, k) => (all[j] = (all[j] ?? 0) + (w[i]?.[k] ?? 0)));
    return all;
  };
  const targets = arr(prim.targets).map(rec).flatMap((t) => Object.keys(t).sort().map((k) => accessor(g, t[k])));
  const corner = (i: number) => [...(pos[i] ?? []), ...(nrm[i] ?? []), ...[...uvs, ...colors].flatMap((u) => u[i] ?? []), ...weights(i), ...targets.flatMap((t) => t[i] ?? [])];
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

const NUMBER = /-?(?:0x[\da-f.]+p[+-]?\d+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)/g;
/** Whether two texts are the same but for the last digits of the numbers in them, as a script prints what it worked out */
function sameText(a: string, b: string): boolean {
  const numbers = [a, b].map((s) => (s.match(NUMBER) ?? []).map((x) => (x.includes('p') ? hex(x) : Number(x))));
  return a.replace(NUMBER, '#') === b.replace(NUMBER, '#') && (numbers[0] ?? []).every((x, i) => Math.abs(x - (numbers[1]?.[i] ?? NaN)) < TOL * 10.1);
}
/** A number as Python's float.hex() writes it */
function hex(s: string): number {
  const [, sign = '', whole = '0', part = '', power = '0'] = /^(-?)0x([\da-f]+)\.?([\da-f]*)p([+-]?\d+)$/.exec(s) ?? [];
  return (sign ? -1 : 1) * parseInt(whole + part, 16) * 2 ** (Number(power) - part.length * 4);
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
  if (a instanceof Picture && b instanceof Picture) {
    const apart = a.apart(b);
    if (apart) out.push(`${path}: ${apart}`);
    return;
  }
  if (isRecord(a) && isRecord(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) close(a[k], b[k], `${path}.${k}`, out, tol);
    return;
  }
  if (typeof a === 'string' && typeof b === 'string' && sameText(a, b)) return;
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

/** The nodes' names: a bone's after its skin's, since bones of several skins may share one; and those of several nodes with where each is */
function nodeNames(g: Gltf): string[] {
  const nodes = arr(g.json.nodes).map(rec);
  const names = nodes.map((n) => String(n.name));
  for (const s of arr(g.json.skins).map(rec)) for (const j of arr(s.joints)) names[Number(j)] = `${String(s.name)}/${names[Number(j)] ?? ''}`;
  const above = new Map(nodes.flatMap((n, i) => arr(n.children).map((c): [number, number] => [Number(c), i])));
  const placed = (i: number): string => {
    const up = above.get(i);
    const at = arr(nodes[i]?.translation ?? [0, 0, 0]).map((x) => (Math.round(Number(x) * 100 + 0.27) / 100 + 0).toFixed(2));
    return `${up === undefined ? '' : `${placed(up)}/`}${names[i] ?? ''}(${at.join()})`;
  };
  const count = new Map<string, number>();
  for (const n of names) count.set(n, (count.get(n) ?? 0) + 1);
  return names.map((n, i) => ((count.get(n) ?? 0) > 1 ? placed(i) : n));
}
/** The meshes' names: with the node's too where several have one, as objects that share a mesh bones move */
function meshNames(g: Gltf): string[] {
  const names = arr(g.json.meshes).map((m) => String(rec(m).name));
  const users = names.map((_, i) => String(rec(arr(g.json.nodes).find((n) => rec(n).mesh === i)).name));
  // Blender writes the mesh of an object with modifiers once for each time it is shown, and once more for instances of it
  return names.map((name, i) => (new Set(users.filter((_, k) => names[k] === name && users[k] !== 'GN Instance')).size > 1 ? `${name}@${users[i] ?? ''}` : name));
}
const named = (list: unknown[], names: string[]): Map<string, Json> => new Map(list.map((x, i) => [names[i] ?? '', rec(x)]));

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

/** How far apart the pixels of two pictures may be, of 255: the mean of each channel, and the most of any */
export interface Room {
  mean: number;
  most: number;
}

/** A material with what each of its textures shows in place of the texture's index: the picture and how it is sampled */
function withTextures(g: Gltf, m: unknown, room?: Room): unknown {
  if (Array.isArray(m)) return m.map((x) => withTextures(g, x, room));
  if (!isRecord(m)) return m;
  return Object.fromEntries(
    Object.entries(m).map(([k, v]) => {
      if (!k.endsWith('Texture') || !isRecord(v)) return [k, withTextures(g, v, room)];
      const { index, ...info } = v;
      const t = rec(arr(g.json.textures)[Number(index)]);
      const image = rec(arr(g.json.images)[Number(t.source)]);
      const view = rec(arr(g.json.bufferViews)[Number(image.bufferView)]);
      const start = Number(view.byteOffset ?? 0);
      return [k, { ...info, sampler: arr(g.json.samplers)[Number(t.sampler)], name: image.name, mimeType: image.mimeType, picture: new Picture(g.bin.subarray(start, start + Number(view.byteLength)), room) }];
    })
  );
}

/** A picture's file. Without room ours must have the same pixels (of a JPEG, the same bytes); with room they may be apart by that, and of a JPEG only the size counts */
class Picture {
  private readonly file: Uint8Array;
  private readonly room?: Room;
  constructor(file: Uint8Array, room?: Room) {
    this.file = file;
    this.room = room;
  }

  /** What is not the same in ours, if anything */
  apart(ours: Picture): string | undefined {
    if (Buffer.compare(this.file, ours.file) === 0) return undefined;
    const [a, b] = [pixels(this.file), pixels(ours.file)];
    if (!a || !b) {
      if (!this.room) return 'other bytes';
      const [x, y] = [jpegSize(this.file), jpegSize(ours.file)];
      return x && x === y ? undefined : `blender ${x ?? 'no JPEG'}, ours ${y ?? 'no JPEG'}`;
    }
    if (a.width !== b.width || a.height !== b.height) return `blender ${a.width}x${a.height}, ours ${b.width}x${b.height}`;
    const { mean, most } = this.room ?? { mean: 0, most: 0 };
    const n = a.width * a.height;
    const sums = [0, 0, 0, 0];
    const far: { p: number; by: number }[] = [];
    for (let p = 0; p < n; p++) {
      const apart = sums.map((_, k) => Math.abs((a.rgba[p * 4 + k] ?? 0) - (b.rgba[p * 4 + k] ?? 0)));
      apart.forEach((d, k) => (sums[k] = (sums[k] ?? 0) + d));
      const by = Math.max(...apart);
      if (by > most) far.push({ p, by });
    }
    const middle = Math.max(...sums) / n;
    if (middle <= mean && !far.length) return undefined;
    const at = ({ p }: { p: number }) => `(${p % a.width}, ${Math.floor(p / a.width)}) blender ${a.rgba.slice(p * 4, p * 4 + 4).join()}, ours ${b.rgba.slice(p * 4, p * 4 + 4).join()}`;
    return `pixels apart by ${middle.toFixed(3)} in the mean, ${far.length} of ${n} by more than ${most}; the farthest, from the top left: ${far.sort((x, y) => y.by - x.by).slice(0, 4).map(at).join('; ')}`;
  }
}

/** The size a JPEG says it has */
function jpegSize(file: Uint8Array): string | undefined {
  const dv = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (dv.getUint16(0) !== 0xffd8) return undefined;
  for (let o = 2; o + 9 < file.length; o += 2 + dv.getUint16(o + 2)) if (dv.getUint8(o + 1) >= 0xc0 && dv.getUint8(o + 1) <= 0xc2) return `JPEG ${dv.getUint16(o + 7)}x${dv.getUint16(o + 5)}`;
  return undefined;
}

/** A PNG's pixels as RGBA, 0 to 255, the top row first; nothing for another file */
function pixels(file: Uint8Array): { width: number; height: number; rgba: number[] } | undefined {
  const dv = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (dv.getUint32(0) !== 0x89504e47) return undefined;
  const [w, h, depth, type] = [dv.getUint32(16), dv.getUint32(20), dv.getUint8(24), dv.getUint8(25)];
  const parts: Uint8Array[] = [];
  for (let o = 8; o < file.length; o += 12 + dv.getUint32(o)) if (dv.getUint32(o + 4) === 0x49444154) parts.push(file.subarray(o + 8, o + 8 + dv.getUint32(o)));
  const raw = inflateSync(Buffer.concat(parts));
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[type] ?? 0;
  const bpp = (channels * depth) / 8;
  const stride = w * bpp;
  let above = new Uint8Array(stride);
  const out: number[] = [];
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)] ?? 0;
    const row = new Uint8Array(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const [a, b, c] = [i < bpp ? 0 : (row[i - bpp] ?? 0), above[i] ?? 0, i < bpp ? 0 : (above[i - bpp] ?? 0)];
      const p = a + b - c;
      const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
      row[i] = (row[i] ?? 0) + ([0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter] ?? 0);
    }
    for (let x = 0; x < w; x++) for (let k = 0; k < 4; k++) out.push(k === 3 && channels !== 4 ? 255 : (row[x * bpp + (k * depth) / 8] ?? 0));
    above = row;
  }
  return { width: w, height: h, rgba: out };
}

/** Every animation's channels, by node and what they move: the times and the values there */
function animations(g: Gltf): Json {
  const flat = (x: number[][]) => x.flat();
  const names = nodeNames(g);
  return Object.fromEntries(
    arr(g.json.animations).map((a) => {
      const { name, channels, samplers } = rec(a);
      return [
        String(name),
        Object.fromEntries(
          arr(channels).map((c) => {
            const target = rec(rec(c).target);
            const s = rec(arr(samplers)[Number(rec(c).sampler)]);
            const values = accessor(g, s.output);
            // A value that stays the same is the same however it is said to run between its keys
            const still = values.every((v) => v.every((x, k) => Math.abs(x - (values[0]?.[k] ?? NaN)) < 5e-6));
            // q and -q are the same rotation: each made to have its first part not near 0 positive
            const turn = (q: number[]) => ((q.find((x) => Math.abs(x) > 1e-3) ?? 1) < 0 ? q.map((x) => -x) : q);
            return [
              `${names[Number(target.node)] ?? ''}.${String(target.path)}`,
              { interpolation: still ? 'still' : s.interpolation, times: flat(accessor(g, s.input)), values: flat(target.path === 'rotation' ? values.map(turn) : values) }
            ];
          })
        )
      ];
    })
  );
}

/** `near`: how far apart places may be, and `room` pixels, where a script says so */
export function compareGltf(blender: Gltf, ours: Gltf, near?: number, room?: Room): string[] {
  const out: string[] = [];
  const bn = arr(blender.json.nodes);
  const on = arr(ours.json.nodes);
  const nodeView = (g: Gltf, n: Json) => {
    const names = nodeNames(g);
    const nm = (list: unknown, i: unknown) => (typeof i === 'number' ? String(rec(arr(list)[i]).name) : undefined);
    return {
      translation: n.translation ?? [0, 0, 0],
      rotation: canonical(n.rotation ?? [0, 0, 0, 1]),
      scale: n.scale ?? [1, 1, 1],
      mesh: nm(g.json.meshes, n.mesh),
      skin: nm(g.json.skins, n.skin),
      camera: nm(g.json.cameras, n.camera),
      light: fieldsOf(fieldsOf(n.extensions).KHR_lights_punctual).light === undefined ? undefined : 'light',
      children: arr(n.children).map((c) => String(names[Number(c)])).sort(),
      extras: n.extras
    };
  };
  const bNodes = named(bn, nodeNames(blender));
  const oNodes = named(on, nodeNames(ours));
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
  const roots = (g: Gltf) => arr(rec(arr(g.json.scenes)[0]).nodes).map((i) => String(nodeNames(g)[Number(i)])).sort();
  close(roots(blender), roots(ours), 'scene roots', out);
  const extras = (g: Gltf) => rec(arr(g.json.scenes)[0]).extras;
  close(extras(blender), extras(ours), 'scene extras', out);
  // Meshes, by name: their primitives by material
  const bm = named(arr(blender.json.meshes), meshNames(blender));
  const om = named(arr(ours.json.meshes), meshNames(ours));
  /** How many joints the skin of a mesh has */
  const jointsOf = (g: Gltf, mesh: Json) => arr(rec(arr(g.json.skins)[Number(rec(arr(g.json.nodes).find((n) => rec(n).mesh === arr(g.json.meshes).indexOf(mesh))).skin)]).joints).length;
  const matName = (g: Gltf, i: unknown) => (typeof i === 'number' ? String(rec(arr(g.json.materials)[i]).name) : '(none)');
  for (const [name, b] of bm) {
    const o = om.get(name);
    if (!o) {
      out.push(`mesh ${name}: missing in ours`);
      continue;
    }
    close(b.extras, o.extras, `mesh ${name} extras`, out);
    close(b.weights, o.weights, `mesh ${name} weights`, out);
    const bp = new Map(arr(b.primitives).map((p) => [matName(blender, rec(p).material), rec(p)]));
    const op = new Map(arr(o.primitives).map((p) => [matName(ours, rec(p).material), rec(p)]));
    close([...bp.keys()].sort(), [...op.keys()].sort(), `mesh ${name} materials`, out);
    for (const [m, p] of bp) {
      const q = op.get(m);
      if (!q) continue;
      const attributes = (g: Gltf, prim: Json) =>
        Object.entries(rec(prim.attributes))
          .map(([k, i]) => {
            const a = rec(arr(g.json.accessors)[typeof i === 'number' ? i : -1]);
            return k.startsWith('COLOR_') ? `${k}:${String(a.componentType)}/${String(a.type)}` : k;
          })
          .concat(arr(prim.targets).map((t, i) => `TARGET_${i}:${Object.keys(rec(t)).sort().join('+')}`))
          .sort();
      const ba = attributes(blender, p);
      const oa = attributes(ours, q);
      if (ba.join() !== oa.join()) {
        out.push(`mesh ${name} [${m}] attributes: blender ${ba.join(' ')}, ours ${oa.join(' ')}`);
        continue;
      }
      const bt = triangles(blender, p, jointsOf(blender, b));
      const ot = triangles(ours, q, jointsOf(ours, o));
      const surface = () => (sameSurface(bt, ot) ? `${SAME_SURFACE} mesh ${name} [${m}]: same surface (positions, area, volume), other triangles` : undefined);
      if (bt.length !== ot.length) {
        out.push(surface() ?? `mesh ${name} [${m}]: blender ${bt.length} triangles, ours ${ot.length}`);
        continue;
      }
      // Pair triangles by where their middle is; then compare what the pairs carry
      const cell = (t: number[]) => {
        const per = t.length / 3;
        return [0, 1, 2].map((k) => Math.floor(((t[k] ?? 0) + (t[per + k] ?? 0) + (t[2 * per + k] ?? 0)) / 3 / (TOL * 10)));
      };
      const pool = new Map<string, number[][]>();
      for (const t of ot) {
        const key = cell(t).join();
        const list = pool.get(key);
        if (list) list.push(t);
        else pool.set(key, [t]);
      }
      const r4 = (t: number[]) => JSON.stringify(t.map((x) => +x.toFixed(4)));
      const per = (bt[0]?.length ?? 9) / 3;
      const rot = (t: number[], r: number) => [...t.slice(r * per), ...t.slice(0, r * per)];
      /**
       * How far a triangle's normals may be apart: Blender sums a face's normal in 32 bits from its places, not from its
       * edges, so that a place's last bit turns the normal of a small face far from the origin
       */
      const normalTol = (t: number[]) => {
        const [a = [], b = [], c = []] = [0, 1, 2].map((k) => t.slice(k * per, k * per + 3));
        const [u, v] = [b, c].map((p) => p.map((x, i) => x - (a[i] ?? 0)));
        const cross = [0, 1, 2].map((i) => (u?.[(i + 1) % 3] ?? 0) * (v?.[(i + 2) % 3] ?? 0) - (u?.[(i + 2) % 3] ?? 0) * (v?.[(i + 1) % 3] ?? 0));
        return TOL * 10 + (2 ** -23 * a.reduce((sum, x) => sum + x * x, 0)) / Math.max(1e-12, Math.hypot(...cross));
      };
      const same = (a: number[], b: number[], n: number) => {
        const tol = n > 3 ? normalTol(a) : 0;
        return [0, 1, 2].every((c) => Array.from({ length: n }, (_, j) => j).every((j) => Math.abs((a[c * per + j] ?? 0) - (b[c * per + j] ?? 0)) < (j > 2 && j < 6 ? tol : TOL * 10)));
      };
      const AROUND = [0, -1, 1].flatMap((x) => [0, -1, 1].flatMap((y) => [0, -1, 1].map((z) => [x, y, z])));
      /** The triangle of ours that matches t: all it carries if one does, else its positions only */
      const take = (t: number[]): { u: number[]; full: boolean } | undefined => {
        const at = cell(t);
        const lists = AROUND.flatMap((d) => pool.get(at.map((x, k) => x + (d[k] ?? 0)).join()) ?? []);
        for (const n of [per, 3]) for (const u of lists) for (let r = 0; r < 3; r++) {
          const turned = rot(u, r);
          if (!same(t, turned, n)) continue;
          const own = pool.get(cell(u).join()) ?? [];
          own.splice(own.indexOf(u), 1);
          return { u: turned, full: n === per };
        }
        return undefined;
      };
      // Every triangle is looked at: the counts say whether only UVs (or only normals) differ
      const differ: Record<'normal' | 'uv' | 'color' | 'weight' | 'target', string[]> = { normal: [], uv: [], color: [], weight: [], target: [] };
      const colorsFrom = 6 + 2 * ba.filter((k) => k.startsWith('TEXCOORD_')).length;
      const targetsFrom = per - 3 * arr(p.targets).reduce<number>((n, t) => n + Object.keys(rec(t)).length, 0);
      const weightsFrom = targetsFrom - (ba.includes('JOINTS_0') ? jointsOf(blender, b) : 0);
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
          differ[k % per < 6 ? 'normal' : k % per < colorsFrom ? 'uv' : k % per < weightsFrom ? 'color' : k % per < targetsFrom ? 'weight' : 'target'].push(`blender ${r4(t)}, ours ${r4(hit.u)}`);
        }
      }
      // Blender cuts a flat n-gon whose cuts tie (a regular polygon) differently from run to run: triangles that cut the
      // same flat polygons, with the same corners, are the same
      const first = left[0];
      if (first && !samePolygons(left, [...pool.values()].flat())) missing = (process.env.BPY_DIFF_STRICT ? undefined : surface()) ?? `mesh ${name} [${m}]: a triangle only in blender (triangulation or topology): ${r4(first)}`;
      if (missing) out.push(missing);
      else for (const what of ['normal', 'uv', 'color', 'weight', 'target'] as const) if (differ[what].length) out.push(`mesh ${name} [${m}]: ${differ[what].length} of ${bt.length} triangles differ in ${what}; first: ${differ[what][0]}`);
    }
  }
  for (const name of om.keys()) if (!bm.has(name)) out.push(`mesh ${name}: only in ours`);
  const materials = (g: Gltf) => byName(arr(g.json.materials).map((m) => withTextures(g, m, room)));
  const bmat = materials(blender);
  const omat = materials(ours);
  for (const [name, b] of bmat) close(b, omat.get(name), `material ${name}`, out);
  for (const name of omat.keys()) if (!bmat.has(name)) out.push(`material ${name}: only in ours`);
  close(byNameObj(arr(blender.json.cameras)), byNameObj(arr(ours.json.cameras)), 'cameras', out);
  close(byNameObj(lightsOf(blender)), byNameObj(lightsOf(ours)), 'lights', out);
  const skins = (g: Gltf) => Object.fromEntries(arr(g.json.skins).map(rec).map((s) => [String(s.name), { joints: arr(s.joints).map((j) => nodeNames(g)[Number(j)]), bindings: accessor(g, s.inverseBindMatrices) }]));
  close(skins(blender), skins(ours), 'skins', out, 1e-4);
  close(animations(blender), animations(ours), 'animation', out, near ?? 1e-4);
  return out;
}

const byNameObj = (list: unknown[]) => Object.fromEntries(byName(list));
