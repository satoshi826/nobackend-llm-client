// A PNG written from pixels a band of rows at a time, at once: the browser encodes one only asynchronously
// (convertToBlob), and node-canvas's toBuffer answers at once; and a large picture is then never in memory twice.
// 8-bit RGBA, as node-canvas and librsvg write; each row filtered the way that leaves the smallest differences, as
// libpng does; the deflate is fflate, which three.js carries.
import { unzlibSync, Zlib, zlibSync } from 'three/examples/jsm/libs/fflate.module.js';

export const deflate = (bytes: Uint8Array): Uint8Array => zlibSync(bytes);
export const inflate = (bytes: Uint8Array): Uint8Array => unzlibSync(bytes);

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

function chunk(name: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = name.charCodeAt(i);
  out.set(body, 8);
  view.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
  return out;
}

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = (CRC[(c ^ b) & 255] ?? 0) ^ (c >>> 8);
  return ~c >>> 0;
}

export interface PngWriter {
  /** The next rows, whole, as RGBA */
  add(rows: Uint8ClampedArray): void;
  /** The file, once every row is added */
  end(): Uint8Array<ArrayBuffer>;
}

/** level: zlib's, 0 to 9 */
export function pngWriter(width: number, height: number, level = 6): PngWriter {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 6, 0, 0, 0], 8);
  const parts = [Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), chunk('IHDR', header)];
  const levels = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const;
  const zlib = new Zlib({ level: levels[Math.max(0, Math.min(9, Math.round(level)))] ?? 6 }, (data) => {
    if (data.length) parts.push(chunk('IDAT', data));
  });

  const stride = width * 4;
  let above: Uint8ClampedArray = new Uint8ClampedArray(stride);
  // The filters tried: 1 (left), 2 (above), 4 (Paeth)
  const [left, up, paeth] = [new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride)];
  return {
    add(rows) {
      const count = rows.length / stride;
      const out = new Uint8Array((stride + 1) * count);
      for (let y = 0; y < count; y++) {
        const row = rows.subarray(y * stride, (y + 1) * stride);
        let [s1, s2, s4] = [0, 0, 0];
        for (let i = 0; i < stride; i++) {
          const v = row[i] ?? 0;
          const a = i < 4 ? 0 : (row[i - 4] ?? 0);
          const b = above[i] ?? 0;
          const c = i < 4 ? 0 : (above[i - 4] ?? 0);
          const pa = Math.abs(b - c);
          const pb = Math.abs(a - c);
          const pc = Math.abs(a + b - 2 * c);
          const l = (v - a) & 255;
          const u = (v - b) & 255;
          const p = (v - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
          left[i] = l;
          up[i] = u;
          paeth[i] = p;
          s1 += l < 128 ? l : 256 - l;
          s2 += u < 128 ? u : 256 - u;
          s4 += p < 128 ? p : 256 - p;
        }
        const [type, best] = s1 <= s2 && s1 <= s4 ? [1, left] : s2 <= s4 ? [2, up] : [4, paeth];
        out[y * (stride + 1)] = type;
        out.set(best, y * (stride + 1) + 1);
        above = row;
      }
      // Its own copy: rows may be a buffer its giver writes again
      above = above.slice();
      zlib.push(out);
    },
    end() {
      zlib.push(new Uint8Array(), true);
      parts.push(chunk('IEND', new Uint8Array()));
      const file = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) {
        file.set(p, at);
        at += p.length;
      }
      return file;
    }
  };
}
