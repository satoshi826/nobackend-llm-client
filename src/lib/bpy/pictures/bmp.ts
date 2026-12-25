// Windows BMP: rows from the bottom unless the height is below zero, blue first
import { broken, sized, viewOf, type Picture } from './picture';

const [PLAIN, FIELDS] = [0, 3];

export function readBmp(bytes: Uint8Array): Picture | undefined {
  if (bytes.length < 30 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) return undefined;
  const view = viewOf(bytes);
  const size = view.getUint32(14, true);
  const old = size === 12;
  if (!old && (size < 40 || bytes.length < 14 + size)) return undefined;
  const width = old ? view.getUint16(18, true) : view.getInt32(18, true);
  const tall = old ? view.getUint16(20, true) : view.getInt32(22, true);
  const height = Math.abs(tall);
  const bits = view.getUint16(old ? 24 : 28, true);
  const compression = old ? PLAIN : view.getUint32(30, true);
  if (!sized(width, height) || ![1, 4, 8, 16, 24, 32].includes(bits) || (compression !== PLAIN && compression !== FIELDS)) return undefined;
  const start = view.getUint32(10, true);
  const stride = Math.ceil((width * bits) / 32) * 4;
  if (start + stride * height > bytes.length) return undefined;
  // Where each color is in a pixel of 16 or 32 bits
  const usual = bits === 16 ? [0x7c00, 0x3e0, 0x1f, 0] : [0xff0000, 0xff00, 0xff, 0xff000000];
  const masks = usual.map((m, c) => (compression === FIELDS && (c < 3 || size >= 56) && 58 + c * 4 <= bytes.length ? view.getUint32(54 + c * 4, true) : compression === FIELDS ? 0 : m));
  const alpha = bits === 32 && masks[3] !== 0;
  return {
    width,
    height,
    alpha,
    depth: alpha ? 32 : 24,
    decode() {
      const out = new Uint8Array(width * height * 4);
      const entry = old ? 3 : 4;
      const colors = 14 + size + (compression === FIELDS && size === 40 ? 12 : 0);
      for (let y = 0; y < height; y++) {
        const from = start + (tall < 0 ? y : height - 1 - y) * stride;
        for (let x = 0; x < width; x++) {
          const to = (y * width + x) * 4;
          if (bits <= 8) {
            const i = ((bytes[from + ((x * bits) >> 3)] ?? 0) >> (8 - bits - ((x * bits) & 7))) & ((1 << bits) - 1);
            const p = colors + i * entry;
            if (p + 3 > start) broken();
            out.set([bytes[p + 2] ?? 0, bytes[p + 1] ?? 0, bytes[p] ?? 0, 255], to);
          } else if (bits === 24) out.set([bytes[from + x * 3 + 2] ?? 0, bytes[from + x * 3 + 1] ?? 0, bytes[from + x * 3] ?? 0, 255], to);
          else {
            const v = bits === 16 ? view.getUint16(from + x * 2, true) : view.getUint32(from + x * 4, true);
            masks.forEach((m, c) => {
              out[to + c] = m ? eight(v, m >>> 0) : 255;
            });
          }
        }
      }
      return out;
    }
  };
}

/** The bits of a mask as a byte: repeated to fill it, or the highest eight */
function eight(v: number, mask: number): number {
  const low = (mask & -mask) >>> 0;
  let x = ((v & mask) >>> 0) / low;
  let n = 32 - Math.clz32(mask / low);
  for (; n < 8; n *= 2) x = x * 2 ** n + x;
  return Math.floor(x / 2 ** (n - 8));
}
