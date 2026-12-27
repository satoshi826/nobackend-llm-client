// Truevision TGA: it has no mark at its start, so its header is held to what a TGA's can be
import { broken, sized, viewOf, type Picture } from './picture';

export function readTga(bytes: Uint8Array): Picture | undefined {
  if (bytes.length < 19) return undefined;
  const view = viewOf(bytes);
  const [idLength = 0, mapped = 0, type = 0] = bytes;
  const [mapFirst, mapLength, mapBits] = [view.getUint16(3, true), view.getUint16(5, true), bytes[7] ?? 0];
  const [width, height, bits, about] = [view.getUint16(12, true), view.getUint16(14, true), bytes[16] ?? 0, bytes[17] ?? 0];
  const kind = type & 7;
  const rle = (type & 8) !== 0;
  const fits = kind === 1 ? mapped === 1 && (bits === 8 || bits === 16) && [15, 16, 24, 32].includes(mapBits) : kind === 2 ? [15, 16, 24, 32].includes(bits) : kind === 3 && (bits === 8 || bits === 16);
  if (mapped > 1 || type > 11 || !fits || about & 0xc0 || !sized(width, height)) return undefined;
  const step = (bits + 7) >> 3;
  const colorSize = (mapBits + 7) >> 3;
  const map = 18 + idLength;
  const start = map + (mapped ? mapLength * colorSize : 0);
  // A run of 128 pixels takes a byte and a pixel
  if (bytes.length - start < (rle ? Math.ceil((width * height) / 128) * (step + 1) : width * height * step)) return undefined;
  const colorBits = kind === 1 ? mapBits : bits;
  const gray = kind === 3;
  const alpha = gray ? bits === 16 : colorBits === 32;
  return {
    width,
    height,
    alpha,
    depth: gray ? bits : alpha ? 32 : 24,
    decode() {
      const out = new Uint8Array(width * height * 4);
      const pixel = new Uint8Array(4);
      const take = (p: number): void => {
        if (gray) {
          const v = bytes[p] ?? 0;
          pixel.set([v, v, v, step === 2 ? (bytes[p + 1] ?? 0) : 255]);
          return;
        }
        let size = step;
        if (kind === 1) {
          const i = ((bytes[p] ?? 0) | (step === 2 ? (bytes[p + 1] ?? 0) << 8 : 0)) - mapFirst;
          p = map + i * colorSize;
          size = colorSize;
        }
        if (size === 2) {
          // Five bits a color
          const v = (bytes[p] ?? 0) | ((bytes[p + 1] ?? 0) << 8);
          const five = (n: number): number => (((v >> n) & 31) << 3) | (((v >> n) & 31) >> 2);
          pixel.set([five(10), five(5), five(0), 255]);
        } else pixel.set([bytes[p + 2] ?? 0, bytes[p + 1] ?? 0, bytes[p] ?? 0, size === 4 ? (bytes[p + 3] ?? 0) : 255]);
      };
      let p = start;
      let [run, raw] = [0, 0];
      for (let i = 0; i < width * height; i++) {
        if (rle && !run && !raw) {
          if (p >= bytes.length) broken();
          const head = bytes[p++] ?? 0;
          if (head & 128) {
            run = (head & 127) + 1;
            take(p);
            p += step;
          } else raw = head + 1;
        }
        if (run) run--;
        else {
          take(p);
          p += step;
          if (raw) raw--;
        }
        const [x, y] = [i % width, Math.floor(i / width)];
        out.set(pixel, ((about & 32 ? y : height - 1 - y) * width + (about & 16 ? width - 1 - x : x)) * 4);
      }
      return out;
    }
  };
}
