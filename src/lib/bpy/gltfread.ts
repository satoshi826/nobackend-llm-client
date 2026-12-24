// Reading a glTF file (.glb, or .gltf with its .bin beside it) into its JSON and its accessors' values
import { BpyError } from './scene';
import { fromBase64 } from './values';

export type Json = Record<string, unknown>;

/** An accessor's values, one element after the other, n to each */
export interface Values {
  n: number;
  v: Float32Array | Uint32Array | Uint16Array | Int16Array | Uint8Array | Int8Array;
}

export interface GltfFile {
  json: Json;
  /** The values of an accessor, by its index */
  accessor(i: unknown): Values;
  /** An image's file, in the glTF or beside it, and there its path */
  picture(image: Json): { bytes: Uint8Array; path: string } | undefined;
  /** An accessor's raw bytes, for telling whether it changed */
  accessorBytes(i: unknown): Uint8Array;
}

export const isJson = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const obj = (v: unknown): Json => (isJson(v) ? v : {});
export const numOr = (v: unknown, d: number): number => (typeof v === 'number' ? v : d);

/** Reads a glTF from the files a host gave: the main file at path, and those its buffers and images name beside it */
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
  /** What a URI names: bytes of its own, or a file beside this one */
  const linked = (uri: string): { bytes: Uint8Array; path: string } | undefined => {
    if (uri.startsWith('data:')) return { bytes: fromBase64(uri.slice(uri.indexOf(',') + 1)), path: '' };
    const place = dir + decodeURIComponent(uri);
    const data = files.get(place);
    return data && { bytes: data, path: place };
  };
  arr(json.buffers).forEach((b, i) => {
    const uri = obj(b).uri;
    if (typeof uri !== 'string') return;
    const data = linked(uri);
    if (!data) throw new BpyError('RuntimeError', `Error: glTF buffer ${uri} not found beside ${path}`);
    buffers[i] = data.bytes;
  });
  /** A buffer view: its bytes, up to its end */
  const viewed = (i: unknown): { bytes: Uint8Array; view: Json } => {
    const view = obj(arr(json.bufferViews)[numOr(i, -1)]);
    const start = numOr(view.byteOffset, 0);
    return { bytes: (buffers[numOr(view.buffer, 0)] ?? new Uint8Array()).subarray(start, start + numOr(view.byteLength, 0)), view };
  };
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
      const { bytes, view } = viewed(a.bufferView);
      const start = numOr(a.byteOffset, 0);
      const stride = numOr(view.byteStride, width);
      if (stride === width) out.set(bytes.subarray(start, start + count * width));
      else for (let k = 0; k < count; k++) out.set(bytes.subarray(start + k * stride, start + k * stride + width), k * width);
    }
    const { count: some, indices, values: changed } = obj(a.sparse);
    if (some === undefined) return out;
    const bytes = packed({ ...obj(changed), componentType: a.componentType, type: a.type, count: some });
    values({ ...obj(indices), type: 'SCALAR', count: some }).v.forEach((i: number, k: number) => out.set(bytes.subarray(k * width, (k + 1) * width), i * width));
    return out;
  };
  const values = (a: Json): Values => {
    const { n, ct } = shape(a);
    const { buffer } = packed(a);
    const raw = ct === 5126 ? new Float32Array(buffer) : ct === 5125 ? new Uint32Array(buffer) : ct === 5123 ? new Uint16Array(buffer) : ct === 5122 ? new Int16Array(buffer) : ct === 5121 ? new Uint8Array(buffer) : new Int8Array(buffer);
    const most = a.normalized === true ? { 5123: 65535, 5122: 32767, 5121: 255, 5120: 127 }[ct] : undefined;
    return { n, v: most ? Float32Array.from(raw, (x) => Math.max(x / most, -1)) : raw };
  };
  const named = (i: unknown): Json => obj(arr(json.accessors)[typeof i === 'number' ? i : -1]);
  return {
    json,
    accessor: (i) => values(named(i)),
    picture: ({ uri, bufferView }) => (typeof uri === 'string' ? linked(uri) : bufferView === undefined ? undefined : { bytes: viewed(bufferView).bytes.slice(), path: '' }),
    accessorBytes: (i) => packed(named(i))
  };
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
