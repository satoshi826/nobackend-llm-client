// Packing with a Pyodide's Python: its zlib, and _bpy_pack for .blend files
import type { Packing } from './png';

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

const taken = (b: PyBytes): Uint8Array => {
  const bytes = b.toJs();
  b.destroy();
  return bytes;
};

export function pythonPacking(py: ZlibHost): Packing {
  const given = <T>(bytes: Uint8Array, call: (data: unknown) => T): T => {
    const data = py.toPy(bytes);
    try {
      return call(data);
    } finally {
      data.destroy();
    }
  };
  return {
    deflate: (bytes) => given(bytes, (data) => taken(py.pyimport('zlib').compress(data))),
    inflate: (bytes) => given(bytes, (data) => taken(py.pyimport('zlib').decompress(data))),
    crc32: (bytes) => given(bytes, (data) => py.pyimport('zlib').crc32(data)),
    pack: (bytes) => given(bytes, (data) => taken(py.pyimport('_bpy_pack').pack(data))),
    unpack: (bytes, most) =>
      given(bytes, (data) => {
        const out = py.pyimport('_bpy_pack').unpack(data, most);
        return typeof out === 'string' ? out : taken(out);
      })
  };
}
