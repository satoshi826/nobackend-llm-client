// An image as a texture of a modifier: what of it lies at a place, and how its pixels are read, as in Blender 5.3
import { floatsOf, pixelsOf } from './image-file';
import type { Vec3 } from './math';
import { Image } from './scene';
import type { Settings } from './settings';

type Pixel = [r: number, g: number, b: number, a: number];
const NOTHING: { intensity: number; rgb: Vec3; alpha: number } = { intensity: 0, rgb: [0, 0, 0], alpha: 0 };

/** Where on the image a place from -1 to 1 is, 0 to 1 over it: undefined where the texture shows nothing */
function placeOf(s: Settings): (p: Vec3) => [number, number] | undefined {
  const extension = s.str('extension');
  const [flipped, repeated] = [s.bool('use_flip_axis'), extension === 'REPEAT'];
  const repeat = (v: number, n: number, mirrored: boolean): number => {
    const tile = Math.floor(v * n);
    const t = v * n - tile;
    return mirrored && tile & 1 ? 1 - t : t;
  };
  const [nx, ny] = [s.num('repeat_x'), s.num('repeat_y')];
  const [mx, my] = [s.bool('use_mirror_x'), s.bool('use_mirror_y')];
  const [x0, y0, x1, y1] = [s.num('crop_min_x'), s.num('crop_min_y'), s.num('crop_max_x'), s.num('crop_max_y')];
  const wide = 1 - s.num('checker_distance');
  return (p) => {
    if (extension === 'CLIP_CUBE' && p.some((c) => Math.abs(c) > 1)) return undefined;
    let [x, y] = [(p[flipped ? 1 : 0] + 1) / 2, (p[flipped ? 0 : 1] + 1) / 2];
    if (repeated && nx > 1) x = repeat(x, nx, mx);
    if (repeated && ny > 1) y = repeat(y, ny, my);
    if (extension === 'CHECKER') {
      const [i, j] = [Math.floor(x), Math.floor(y)];
      if (!s.bool((i + j) & 1 ? 'use_checker_even' : 'use_checker_odd')) return undefined;
      [x, y] = [(x - i - 0.5) / wide + 0.5, (y - j - 0.5) / wide + 0.5];
      if (Math.min(x, y) < 0 || Math.max(x, y) > 1) return undefined;
    }
    return [x0 + x * (x1 - x0), y0 + y * (y1 - y0)];
  };
}

/** The most alpha that is as none: a color is not divided by it */
const NO_ALPHA = 0.0001;

export function imageShade(s: Settings): (p: Vec3) => { intensity: number; rgb: Vec3; alpha: number } {
  const image = s.get('image');
  if (!(image instanceof Image) || !image.width || !image.height) return () => NOTHING;
  const { width: w, height: h } = image;
  // As they are in the file, whatever the color space
  const [pixels, most] = image.float ? [floatsOf(image), 1] : [pixelsOf(image), 255];
  const extension = s.str('extension');
  const [clips, wraps] = [extension === 'CLIP' || extension === 'CLIP_CUBE', extension === 'REPEAT'];
  const [counts, inverted] = [s.bool('use_alpha') && !s.bool('use_calculate_alpha'), s.bool('invert_alpha')];
  const place = placeOf(s);
  const within = (i: number, n: number): number => (wraps ? ((i % n) + n) % n : Math.min(n - 1, Math.max(0, i)));
  /** Adds a pixel's color, darkened by its alpha */
  const take = (into: Pixel, x: number, y: number, share: number): void => {
    if (clips && (x < 0 || y < 0 || x >= w || y >= h)) return;
    const k = (within(y, h) * w + within(x, w)) * 4;
    const a = s.bool('use_alpha') || !image.float ? (pixels[k + 3] ?? 0) / most : 1;
    for (let c = 0; c < 3; c++) into[c] = (into[c] ?? 0) + ((pixels[k + c] ?? 0) / most) * a * share;
    into[3] += a * share;
  };
  // The mean of a square around the place, filter_size pixels wide
  const half = s.bool('use_interpolation') ? s.num('filter_size') / 2 : 0;
  /** The pixels around a place along one side of the image, and how much each counts */
  const shares = (v: number, n: number): [number, number][] => {
    let [from, to] = [v - half, v + half];
    // Where the image goes on as its border is, the square is cut off there: before the last pixel, not after it
    if (extension === 'EXTEND') [from, to] = [Math.max(0, from), Math.min(n - 1, to)];
    if (to <= from) return [[Math.floor(v), 1]];
    return Array.from({ length: Math.ceil(to) - Math.floor(from) }, (_, k) => {
      const i = Math.floor(from) + k;
      return [i, (Math.min(i + 1, to) - Math.max(i, from)) / (to - from)];
    });
  };
  return (p) => {
    const found = place(p);
    if (!found) return NOTHING;
    const [x, y] = [found[0] * w, found[1] * h];
    if (clips && (x < 0 || y < 0 || x >= w || y >= h)) return NOTHING;
    const sum: Pixel = [0, 0, 0, 0];
    const across = shares(x, w);
    for (const [j, tall] of shares(y, h)) for (const [i, share] of across) take(sum, i, j, share * tall);
    const [r, g, b, own] = sum;
    const read = s.bool('use_calculate_alpha') ? Math.max(r, g, b) : s.bool('use_alpha') ? own : 1;
    const alpha = inverted ? 1 - read : read;
    // Its color as it is, unless the alpha counts as darkness
    const by = counts && alpha > NO_ALPHA ? 1 / alpha : 1;
    return { intensity: alpha, rgb: [r * by, g * by, b * by], alpha };
  };
}
