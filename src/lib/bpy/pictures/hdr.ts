// Radiance's picture of light (.hdr): a byte for red, green, blue and the exponent they share, in rows that may be
// run-length coded
import { broken, sized, type Picture } from './picture';

export function readHdr(bytes: Uint8Array): Picture | undefined {
  const start = String.fromCharCode(...bytes.subarray(0, 4096));
  if (!start.startsWith('#?')) return undefined;
  const found = /\n\n([-+])Y (\d+) ([-+])X (\d+)\n/.exec(start);
  if (!found || start.includes('FORMAT=32-bit_rle_xyze')) return undefined;
  const [height, width] = [Number(found[2]), Number(found[4])];
  if (!sized(width, height)) return undefined;
  return {
    width,
    height,
    alpha: true,
    depth: 128,
    decode() {
      const out = new Float32Array(width * height * 4);
      const row = new Uint8Array(width * 4);
      let p = found.index + found[0].length;
      const next = (): number => (p < bytes.length ? (bytes[p++] ?? 0) : broken());
      for (let y = 0; y < height; y++) {
        if (width >= 8 && width < 32768 && bytes[p] === 2 && bytes[p + 1] === 2 && (((bytes[p + 2] ?? 0) << 8) | (bytes[p + 3] ?? 0)) === width) {
          p += 4;
          // Each of the four by itself
          for (let c = 0; c < 4; c++)
            for (let x = 0; x < width; ) {
              const n = next();
              const run = n > 128;
              const count = run ? n - 128 : n;
              if (!count || x + count > width) broken();
              const same = run ? next() : 0;
              for (let i = 0; i < count; i++, x++) row[x * 4 + c] = run ? same : next();
            }
        } else {
          // Pixels as they are; 1, 1, 1 and a count says the last one again
          let shift = 0;
          for (let x = 0; x < width; ) {
            const pixel = [next(), next(), next(), next()];
            if (x && pixel[0] === 1 && pixel[1] === 1 && pixel[2] === 1) {
              const count = (pixel[3] ?? 0) * 2 ** shift;
              if (x + count > width) broken();
              for (let i = 0; i < count; i++, x++) row.copyWithin(x * 4, x * 4 - 4, x * 4);
              shift += 8;
            } else {
              row.set(pixel, x++ * 4);
              shift = 0;
            }
          }
        }
        const top = found[1] === '-' ? y : height - 1 - y;
        for (let x = 0; x < width; x++) {
          const scale = row[x * 4 + 3] ? 2 ** ((row[x * 4 + 3] ?? 0) - 136) : 0;
          const to = (top * width + (found[3] === '+' ? x : width - 1 - x)) * 4;
          for (let c = 0; c < 3; c++) out[to + c] = (row[x * 4 + c] ?? 0) * scale;
          out[to + 3] = 1;
        }
      }
      return out;
    }
  };
}
