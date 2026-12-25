// Compression with what the host's Pyodide has of Python's: zlib, and _bpy_pack for .blend files. PNG files of 8-bit pixels made with it

/** What is used of Pyodide */
export interface ZlibHost {
  pyimport(name: 'zlib'): { compress(data: unknown): PyBytes; decompress(data: unknown): PyBytes; crc32(data: unknown): number };
  pyimport(name: '_bpy_pack'): { pack(data: unknown): PyBytes; unpack(data: unknown, most: number): PyBytes | string };
  toPy(bytes: Uint8Array): { destroy(): void };
}
interface PyBytes {
  toJs(): Uint8Array;
  destroy(): void;
}

let host: ZlibHost | undefined;
export const setZlib = (py: ZlibHost): void => {
  host = py;
};
function given<T>(bytes: Uint8Array, call: (py: ZlibHost, data: unknown) => T): T {
  if (!host) throw new Error('no zlib');
  const data = host.toPy(bytes);
  try {
    return call(host, data);
  } finally {
    data.destroy();
  }
}
const taken = (b: PyBytes): Uint8Array => {
  const bytes = b.toJs();
  b.destroy();
  return bytes;
};
const run = <T>(bytes: Uint8Array, call: (zlib: ReturnType<typeof zlibOf>, data: unknown) => T): T => given(bytes, (py, data) => call(zlibOf(py), data));
const zlibOf = (py: ZlibHost) => py.pyimport('zlib');
export const deflate = (bytes: Uint8Array): Uint8Array => run(bytes, (zlib, data) => taken(zlib.compress(data)));
export const inflate = (bytes: Uint8Array): Uint8Array => run(bytes, (zlib, data) => taken(zlib.decompress(data)));
export const crc32 = (bytes: Uint8Array): number => run(bytes, (zlib, data) => zlib.crc32(data));

/** A .blend file packed as Blender does, and unpacked: no more than so many bytes, or what is wrong with it */
export const pack = (bytes: Uint8Array): Uint8Array => given(bytes, (py, data) => taken(py.pyimport('_bpy_pack').pack(data)));
export const unpack = (bytes: Uint8Array, most: number): Uint8Array | string =>
  given(bytes, (py, data) => {
    const out = py.pyimport('_bpy_pack').unpack(data, most);
    return typeof out === 'string' ? out : taken(out);
  });

/** A PNG of rows top first, with 3 or 4 bytes a pixel */
export function png(width: number, height: number, channels: 3 | 4, pixels: Uint8Array): Uint8Array {
  const stride = width * channels;
  const rows = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) rows.set(filtered(pixels, y * stride, stride, channels, y > 0), y * (stride + 1));
  const head = new Uint8Array(13);
  const dv = new DataView(head.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  head.set([8, channels === 4 ? 6 : 2], 8);
  const parts = [Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10), chunk('IHDR', head), chunk('IDAT', deflate(rows)), chunk('IEND', new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A row with the filter (none, left, above) that leaves the smallest differences, after the filter's number */
function filtered(pixels: Uint8Array, start: number, stride: number, channels: number, hasAbove: boolean): Uint8Array {
  let best = new Uint8Array();
  let least = Infinity;
  for (const filter of hasAbove ? [0, 1, 2] : [0, 1]) {
    const row = new Uint8Array(stride + 1);
    row[0] = filter;
    let sum = 0;
    for (let i = 0; i < stride; i++) {
      const before = filter === 1 ? (i < channels ? 0 : pixels[start + i - channels]) : filter === 2 ? pixels[start + i - stride] : 0;
      const d = ((pixels[start + i] ?? 0) - (before ?? 0)) & 255;
      row[i + 1] = d;
      sum += d < 128 ? d : 256 - d;
    }
    if (sum < least) [best, least] = [row, sum];
  }
  return best;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
