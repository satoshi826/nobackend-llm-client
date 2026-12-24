// Reading a glTF file (.glb, or .gltf with its .bin beside it) into its JSON and its accessors' values
import { BpyError } from './scene';

export type Json = Record<string, unknown>;

export interface GltfFile {
  json: Json;
  /** The values of an accessor, by its index: one array per element */
  accessor(i: unknown): number[][];
  /** An accessor's raw bytes, for telling whether it changed */
  accessorBytes(i: unknown): Uint8Array;
}

export const isJson = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const obj = (v: unknown): Json => (isJson(v) ? v : {});
export const numOr = (v: unknown, d: number): number => (typeof v === 'number' ? v : d);

/** Reads a glTF from the files a host gave: the main file at path, and any file its buffers name beside it */
export function readGltf(path: string, files: Map<string, Uint8Array>): GltfFile {
  const bytes = files.get(path);
  if (!bytes) throw new BpyError('RuntimeError', `Error: Cannot open file ${path}: No such file or directory`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let json: Json;
  const buffers: Uint8Array[] = [];
  if (bytes.byteLength >= 12 && dv.getUint32(0, true) === 0x46546c67) {
    const jl = dv.getUint32(12, true);
    json = obj(parse(bytes.subarray(20, 20 + jl), path));
    if (bytes.byteLength > 28 + jl) buffers.push(bytes.subarray(28 + jl, 28 + jl + dv.getUint32(20 + jl, true)));
  } else {
    json = obj(parse(bytes, path));
  }
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
  arr(json.buffers).forEach((b, i) => {
    const uri = obj(b).uri;
    if (typeof uri !== 'string') return;
    if (uri.startsWith('data:')) {
      const comma = uri.indexOf(',');
      buffers[i] = Uint8Array.from(atob(uri.slice(comma + 1)), (c) => c.charCodeAt(0));
      return;
    }
    const data = files.get(dir + decodeURIComponent(uri));
    if (!data) throw new BpyError('RuntimeError', `Error: glTF buffer ${uri} not found beside ${path}`);
    buffers[i] = data;
  });
  const shape = (a: Json) => {
    const n = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[String(a.type)] ?? 1;
    const ct = numOr(a.componentType, 5126);
    return { n, ct, size: ct === 5126 || ct === 5125 ? 4 : ct === 5123 || ct === 5122 ? 2 : 1, count: numOr(a.count, 0) };
  };
  /** An accessor's bytes, one element after the other: zeros where it has none, and its sparse values in place */
  const packed = (a: Json): Uint8Array => {
    const { n, size, count } = shape(a);
    const width = n * size;
    const out = new Uint8Array(count * width);
    if (a.bufferView !== undefined) {
      const bv = obj(arr(json.bufferViews)[numOr(a.bufferView, -1)]);
      const buf = buffers[numOr(bv.buffer, 0)] ?? new Uint8Array();
      const start = numOr(bv.byteOffset, 0) + numOr(a.byteOffset, 0);
      const stride = numOr(bv.byteStride, width);
      if (stride === width) out.set(buf.subarray(start, start + count * width));
      else for (let k = 0; k < count; k++) out.set(buf.subarray(start + k * stride, start + k * stride + width), k * width);
    }
    const { count: some, indices, values: changed } = obj(a.sparse);
    if (some === undefined) return out;
    const bytes = packed({ ...obj(changed), componentType: a.componentType, type: a.type, count: some });
    values({ ...obj(indices), type: 'SCALAR', count: some }).forEach(([i = 0], k) => out.set(bytes.subarray(k * width, (k + 1) * width), i * width));
    return out;
  };
  const values = (a: Json): number[][] => {
    const { n, ct, size, count } = shape(a);
    const { buffer, byteLength } = packed(a);
    const d = new DataView(buffer, 0, byteLength);
    const norm = a.normalized === true;
    const out: number[][] = [];
    for (let k = 0; k < count; k++) {
      const e: number[] = [];
      for (let c = 0; c < n; c++) {
        const o = (k * n + c) * size;
        let v = ct === 5126 ? d.getFloat32(o, true) : ct === 5125 ? d.getUint32(o, true) : ct === 5123 ? d.getUint16(o, true) : ct === 5122 ? d.getInt16(o, true) : ct === 5121 ? d.getUint8(o) : d.getInt8(o);
        if (norm) v = ct === 5123 ? v / 65535 : ct === 5121 ? v / 255 : ct === 5122 ? Math.max(v / 32767, -1) : Math.max(v / 127, -1);
        e.push(v);
      }
      out.push(e);
    }
    return out;
  };
  const named = (i: unknown): Json => obj(arr(json.accessors)[typeof i === 'number' ? i : -1]);
  return { json, accessor: (i) => values(named(i)), accessorBytes: (i) => packed(named(i)) };
}

function parse(b: Uint8Array, path: string): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(b));
  } catch {
    throw new BpyError('RuntimeError', `Error: ${path} is not a glTF file`);
  }
}

/** FNV-1a over bytes, as hex: enough to tell whether something changed */
export function fingerprint(parts: Uint8Array[]): string {
  let h = 0x811c9dc5;
  for (const p of parts) {
    for (const b of p) {
      h ^= b;
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    h ^= 0xff;
  }
  return h.toString(16).padStart(8, '0');
}
