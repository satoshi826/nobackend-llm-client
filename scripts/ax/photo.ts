// The photo of the scene photo-album: drawn here, as the repository holds no photo and a tester must see what is in it.
// A lighthouse stands to the right, a small boat to the left, under a gradient sky with some grain.
import { encodeJpeg } from '../../sandbox/jpeg';

export const PHOTO = { width: 1600, height: 1200 };
/** Where the lighthouse stands in it: its middle, and how high it reaches */
export const LIGHTHOUSE = { x: 1140, top: 300, bottom: 820 };

export function harbourPhoto(): Uint8Array {
  const { width, height } = PHOTO;
  let seed = 7;
  const grain = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 10;
  const colour = (x: number, y: number): [number, number, number] => {
    const { x: lx, top, bottom } = LIGHTHOUSE;
    const half = 42 + ((y - top) / (bottom - top)) * 38;
    if (y > top + 70 && y < bottom && Math.abs(x - lx) < half) {
      const lit = 1 - (0.35 * (x - lx + half)) / (2 * half);
      return Math.floor((y - top - 70) / 90) % 2 ? [240 * lit, 238 * lit, 230 * lit] : [200 * lit, 45 * lit, 40 * lit];
    }
    if (y > top + 20 && y <= top + 70 && Math.abs(x - lx) < 34) return [255, 226, 130];
    if (y > top - 20 && y <= top + 20 && Math.abs(x - lx) < y - top + 24) return [70, 60, 65];
    if (((x - lx) / 330) ** 2 + ((y - 860) / 90) ** 2 < 1) return [92 + (x % 17), 100, 84];
    if (y > 730 && y < 775 && Math.abs(x - 380) < 95 - (y - 730) * 0.7) return [55, 75, 110];
    if (y > 610 && y < 725 && x > 385 && x - 385 < (y - 610) * 0.7) return [250, 248, 240];
    if (y > 700) return [40 + (y - 700) * 0.03, 105 + 14 * Math.sin(y / 7 + x / 60), 135 + (y - 700) * 0.04];
    return [120 + y * 0.16, 165 + y * 0.08, 215 + y * 0.02];
  };
  const read = (from: number, rows: number) => {
    const out = new Uint8ClampedArray(width * rows * 4);
    for (let i = 0; i < width * rows; i++) {
      const n = grain();
      const [r, g, b] = colour(i % width, from + Math.floor(i / width));
      out.set([r + n, g + n, b + n, 255], i * 4);
    }
    return out;
  };
  return encodeJpeg(read, width, height, 0.85, true);
}
