// OpenEXR's B44 and B44A: halves in blocks of 4 × 4, a first value and 6-bit differences; B44A writes a flat block in 3
// bytes. After the reference library (BSD-3-Clause) and three.js's EXRLoader (MIT)
import { broken } from './picture';

/** Where each value of a block stands after which, by the order its differences are written in */
const ORDER = [4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15];

/** Fills a channel of halves from data at p; gives where it ends */
export function unb44(data: Uint8Array, p: number, out: Uint16Array, width: number, height: number, logarithmic: boolean): number {
  const block = new Uint16Array(16);
  for (let by = 0; by < height; by += 4)
    for (let bx = 0; bx < width; bx += 4) {
      if (p + 3 > data.length) broken();
      const a = data[p] ?? 0;
      const b = data[p + 1] ?? 0;
      const c = data[p + 2] ?? 0;
      block[0] = (a << 8) | b;
      if (c >= 13 << 2) {
        block.fill(block[0] ?? 0);
        p += 3;
      } else {
        const shift = c >> 2;
        // 15 numbers of 6 bits from the third byte's last two
        let [held, count, q] = [c & 3, 2, p + 3];
        for (const to of ORDER) {
          while (count < 6) {
            held = ((held << 8) | (data[q++] ?? 0)) & 0xffff;
            count += 8;
          }
          count -= 6;
          const from = to % 4 ? to - 1 : to - 4;
          block[to] = (block[from] ?? 0) + (((held >> count) & 63) - 32) * (1 << shift);
        }
        p += 14;
      }
      for (let i = 0; i < 16; i++) {
        const [x, y] = [bx + (i % 4), by + (i >> 2)];
        if (x >= width || y >= height) continue;
        const t = block[i] ?? 0;
        // Written so that they sort as their values do
        const half = t & 0x8000 ? t & 0x7fff : ~t & 0xffff;
        out[y * width + x] = logarithmic ? logged(half) : half;
      }
    }
  return p;
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
/** A float as the nearest half, to even */
export function toHalf(f: number): number {
  f32[0] = f;
  const x = u32[0] ?? 0;
  const sign = (x >>> 16) & 0x8000;
  const a = x & 0x7fffffff;
  if (a >= 0x47800000) return sign | (a > 0x7f800000 ? 0x7e00 : 0x7c00);
  if (a < 0x38800000) {
    f32[0] = Math.abs(f) + 0.5;
    return sign | ((u32[0] ?? 0) - 0x3f000000);
  }
  return sign | ((a + 0xfff + ((a >>> 13) & 1) - 0x38000000) >>> 13);
}
export function fromHalf(v: number): number {
  const [sign, exponent, rest] = [v & 0x8000 ? -1 : 1, (v >> 10) & 31, v & 1023];
  return sign * (exponent === 31 ? (rest ? NaN : Infinity) : exponent ? 2 ** (exponent - 15) * (1 + rest / 1024) : 2 ** -24 * rest);
}

/** A channel kept as exp(x / 8) */
function logged(half: number): number {
  const f = fromHalf(half);
  return f > 0 && f < Infinity ? toHalf(8 * Math.log(f)) : 0;
}
