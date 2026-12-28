// Baking: what a material's nodes give on a surface, drawn into the image its active Image Texture node has, by the
// surface's UVs. Light that falls on it is not worked out
import { toSrgb } from './colors';
import { add, at, invert, normalize, scale, transformDir, type Vec3 } from './math';
import { toByte, type Image, type Material, type Obj } from './scene';
import type { MeshData } from './mesh';
import { pixelsOf } from './image-file';
import type { Others } from './bake-from';
import { Evaluation } from './shader/evaluate';
import { tangentSpace, uvAt } from './shader/input';
import { columns, filled, Points, Surface, vecAt, type Column, type Columns } from './shader/points';

export const BAKE_TYPES = ['EMIT', 'DIFFUSE', 'ROUGHNESS', 'NORMAL', 'POSITION', 'UV'] as const;
export type BakeType = (typeof BAKE_TYPES)[number];
export const AXES = ['POS_X', 'POS_Y', 'POS_Z', 'NEG_X', 'NEG_Y', 'NEG_Z'] as const;

export interface BakeOptions {
  type: BakeType;
  /** Whether a pixel whose neighbours differ is worked out at more places than its middle */
  smooth: boolean;
  space: 'TANGENT' | 'OBJECT';
  /** Which way red, green and blue point */
  axes: (typeof AXES)[number][];
  uv: string;
  /** The objects it is baked from, when not from itself */
  others?: Others;
}

/** An object with the image each of its slots is baked into */
export interface Baked {
  object: Obj;
  me: MeshData;
  slots: (Material | null)[];
  images: (Image | undefined)[];
}

/** Points worked out together */
const BATCH = 4096;
/** Where in a pixel its middle is read, as Blender does: a hair off, so that an edge through the middles has one side */
const OFF: [number, number] = [0.001, 0.002];
/** Where else a pixel is read when its neighbours differ (a grid of four turned, so that no two share a row or a column), and the difference that calls for it: of 255 */
const PLACES: [number, number][] = [[-0.125, -0.375], [0.375, -0.125], [0.125, 0.375], [-0.375, 0.125]];
const DIFFERENT = 8;

/** Which triangle covers each pixel of a picture, by its UVs, and where on it the pixel's middle is */
export interface Cover {
  /** The pixels covered */
  pixels(): Iterable<number>;
  /** The triangle of a covered pixel */
  triangle(pixel: number): number;
  /** The points of covered pixels, moved by so much of a pixel */
  points(pixels: Int32Array, middle?: [number, number]): Points;
}
/** taken: whether a triangle goes into the picture */
export function cover(surface: Surface, layer: ArrayLike<number>, w: number, h: number, taken: (tri: number) => boolean): Cover {
  const owner = new Int32Array(w * h).fill(-1);
  /** Pixels at an edge whose middle is off every triangle: how far off the nearest one is */
  const beside = new Map<number, [number, number]>();
  /** A corner's place in pixels */
  const place = (tri: number, k: number): [number, number] => {
    const l = at(surface.corners, tri * 3 + k);
    return [at(layer, l * 2) * w - 0.5 - OFF[0], at(layer, l * 2 + 1) * h - 0.5 - OFF[1]];
  };
  /** How much of a triangle the second and the third corner have: at pixel 0, 0, and what a pixel right and a pixel up add */
  const shares = new Float64Array(surface.faceOf.length * 6);
  surface.faceOf.forEach((_, tri) => {
    if (!taken(tri)) return;
    const [[ax, ay], [bx, by], [cx, cy]] = [place(tri, 0), place(tri, 1), place(tri, 2)];
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (!area) return;
    const s = [(cx * ay - ax * cy) / area, (cy - ay) / area, (ax - cx) / area, (ax * by - bx * ay) / area, (ay - by) / area, (bx - ax) / area] as const;
    shares.set(s, tri * 6);
    for (let y = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5)); y <= Math.min(h - 1, Math.floor(Math.max(ay, by, cy) + 0.5)); y++)
      for (let x = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5)); x <= Math.min(w - 1, Math.floor(Math.max(ax, bx, cx) + 0.5)); x++) {
        const b = s[0] + s[1] * x + s[2] * y;
        const c = s[3] + s[4] * x + s[5] * y;
        const p = y * w + x;
        if (b >= 0 && c >= 0 && b + c <= 1) {
          owner[p] = tri;
          beside.delete(p);
        } else if ((owner[p] ?? -1) < 0 || beside.has(p)) {
          const off = toEdge(x, y, [[ax, ay], [bx, by], [cx, cy]]);
          const have = beside.get(p);
          // Of faces that lie on each other the last one shows
          if (!off || (have && Math.hypot(...have) < Math.hypot(...off))) continue;
          owner[p] = tri;
          beside.set(p, off);
        }
      }
  });

  const points = (pixels: Int32Array, middle: [number, number] = [0, 0]): Points => {
    const { n, tri, b, c, step } = { n: pixels.length, tri: new Int32Array(pixels.length), b: filled(pixels.length, 0), c: filled(pixels.length, 0), step: { bx: filled(pixels.length, 0), cx: filled(pixels.length, 0), by: filled(pixels.length, 0), cy: filled(pixels.length, 0) } };
    for (let i = 0; i < n; i++) {
      const p = pixels[i] ?? 0;
      const [dx, dy] = beside.get(p) ?? middle;
      const [x, y] = [(p % w) + dx, Math.floor(p / w) + dy];
      const t = (tri[i] = owner[p] ?? 0) * 6;
      b[i] = (shares[t] ?? 0) + (step.bx[i] = shares[t + 1] ?? 0) * x + (step.by[i] = shares[t + 2] ?? 0) * y;
      c[i] = (shares[t + 3] ?? 0) + (step.cx[i] = shares[t + 4] ?? 0) * x + (step.cy[i] = shares[t + 5] ?? 0) * y;
    }
    return new Points(surface, tri, b, c, step);
  };
  return { pixels: () => covered(owner), triangle: (p) => owner[p] ?? 0, points };
}

/** Bakes an object into an image: which pixels were drawn */
export function bakeInto(image: Image, { object, me, slots, images }: Baked, opt: BakeOptions): Uint8Array {
  const { width: w, height: h } = image;
  const surface = new Surface(object, me);
  const layer = me.uvLayers.find((l) => l.name === opt.uv)?.uv ?? [];
  const slotOf = (tri: number): number => Math.min(slots.length - 1, at(me.materialIndex, at(surface.faceOf, tri)));
  const on = cover(surface, layer, w, h, (tri) => images[slotOf(tri)] === image);
  const drawn = new Uint8Array(w * h);
  /** From others, Blender's rays start at the very middle */
  const pointsOf = (pixels: Int32Array): Points => on.points(pixels, opt.others && OFF);
  /** Works out pixels of one material, some thousand at a time */
  const inBatches = (pixels: Iterable<number>, take: (batch: Int32Array, material: Material) => void): void => {
    const waiting = slots.map(() => ({ at: new Int32Array(BATCH), n: 0 }));
    const flush = (slot: number): void => {
      const wait = waiting[slot];
      const material = slots[slot];
      if (wait?.n && material) take(wait.at.slice(0, wait.n), material);
      if (wait) wait.n = 0;
    };
    for (const p of pixels) {
      const slot = slotOf(on.triangle(p));
      const wait = waiting[slot];
      if (!wait) continue;
      wait.at[wait.n++] = p;
      if (wait.n === BATCH) flush(slot);
    }
    waiting.forEach((_, slot) => flush(slot));
  };

  /** What a bake draws at points of a material, of what they lie on or of the others; and which of them reach one */
  const look = (points: Points, material: Material): Drawing & { hit?: Uint8Array } => {
    if (!opt.others) return valueOf(new Evaluation(material, points), opt, points);
    const [v, alpha, hit] = [columns(points.n, () => [0, 0, 0]), filled(points.n, 1), new Uint8Array(points.n)];
    for (const one of opt.others.reached(points)) {
      const seen = valueOf(new Evaluation(one.material, one.points), opt, points.pick(one.from));
      one.from.forEach((i, k) => {
        for (const c of [0, 1, 2] as const) v[c][i] = seen.v[c][k] ?? 0;
        alpha[i] = seen.alpha?.[k] ?? 1;
        hit[i] = 1;
      });
    }
    return { v, alpha, hit };
  };

  const write = writer(image, opt.type);
  inBatches(on.pixels(), (batch, material) => {
    const { v, alpha, hit } = look(pointsOf(batch), material);
    batch.forEach((p, i) => {
      if (hit && !hit[i]) return;
      drawn[p] = 1;
      write(p, vecAt(v, i), alpha?.[i] ?? 1);
    });
  });
  if (opt.smooth) inBatches(uneven(image, drawn), (batch, material) => {
    const middle = pointsOf(batch);
    const all = PLACES.map(([x, y]) => look(middle.moved(x, y), material));
    batch.forEach((p, i) => {
      const seen = all.filter(({ hit }) => !hit || hit[i]);
      if (seen.length) write(p, scale(seen.reduce<Vec3>((sum, { v }) => add(sum, vecAt(v, i)), [0, 0, 0]), 1 / seen.length), seen.reduce((sum, { alpha }) => sum + (alpha?.[i] ?? 1), 0) / seen.length);
    });
  });
  return drawn;
}

/** How far the nearest point of a triangle's sides is from a pixel's middle, of those within the pixel */
function toEdge(x: number, y: number, corners: [number, number][]): [number, number] | undefined {
  let best: [number, number] | undefined;
  corners.forEach(([ax, ay], k) => {
    const [bx, by] = corners[(k + 1) % 3] ?? [ax, ay];
    const [ex, ey] = [bx - ax, by - ay];
    // The part of the side that is within the pixel, from 0 to 1 along it
    let [from, to] = [0, 1];
    for (const [a, e, p] of [[ax, ex, x], [ay, ey, y]] as const) {
      const [s, t] = e ? [(p - 0.5 - a) / e, (p + 0.5 - a) / e] : Math.abs(a - p) <= 0.5 ? [0, 1] : [1, 0];
      from = Math.max(from, e < 0 ? t : s);
      to = Math.min(to, e < 0 ? s : t);
    }
    if (from > to) return;
    const t = Math.min(to, Math.max(from, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1)));
    const off: [number, number] = [ax + ex * t - x, ay + ey * t - y];
    if (!best || Math.hypot(...off) < Math.hypot(...best)) best = off;
  });
  return best;
}

/** The pixels a triangle covers */
function* covered(owner: Int32Array): Iterable<number> {
  for (let p = 0; p < owner.length; p++) if ((owner[p] ?? -1) >= 0) yield p;
}
/** The drawn pixels that differ from the one to the right or above, and that one */
function uneven({ pixels, width, float }: Image, drawn: Uint8Array): Int32Array {
  const most = float ? DIFFERENT / 255 : DIFFERENT;
  const flags = new Uint8Array(drawn.length);
  const compare = (p: number, q: number): void => {
    if (!drawn[p] || !drawn[q]) return;
    for (let k = 0; k < 3; k++) if (Math.abs((pixels[p * 4 + k] ?? 0) - (pixels[q * 4 + k] ?? 0)) > most) flags[p] = flags[q] = 1;
  };
  for (let p = 0; p < drawn.length; p++) {
    if ((p + 1) % width) compare(p, p + 1);
    if (p + width < drawn.length) compare(p, p + width);
  }
  return Int32Array.from(flags.keys()).filter((p) => flags[p]);
}

/** Types whose numbers are no colors: they go into an image as they are, whatever its color space */
const NUMBERS = new Set<BakeType>(['NORMAL', 'POSITION', 'UV']);
/** Writes what a bake gives, linear, into an image in the image's own color space */
function writer(image: Image, type: BakeType): (pixel: number, v: Vec3, alpha: number) => void {
  const srgb = image.colorspace === 'sRGB' && !NUMBERS.has(type);
  const { pixels, float } = image;
  return (p, v, alpha) => {
    for (let k = 0; k < 3; k++) {
      const x = srgb ? toSrgb(v[k] ?? 0) : (v[k] ?? 0);
      pixels[p * 4 + k] = float ? x : toByte(x);
    }
    pixels[p * 4 + 3] = float ? alpha : toByte(alpha);
  };
}

/** What is drawn at some points, and how much of it shows, when that is not all */
interface Drawing {
  v: Columns;
  alpha?: Column;
}
/** What a bake of a type draws of the points worked out, for the points of the object baked: the same ones, or those the rays came from */
function valueOf(e: Evaluation, opt: BakeOptions, base: Points): Drawing {
  const { points: p } = e;
  const none = (v: number): Columns => columns(p.n, () => [v, v, v]);
  if (opt.type === 'POSITION') return { v: p.worldPlaces() };
  if (opt.type === 'UV') {
    const [u, v] = uvAt(base, opt.uv);
    return { v: [u, v, filled(p.n, 1)] };
  }
  const shading = e.surface();
  if (opt.type === 'EMIT') return { v: shading?.emission?.() ?? none(0) };
  if (opt.type === 'NORMAL') return { v: normalColor(p, shading?.normal?.(), opt, base) };
  const clear = shading?.clear?.();
  if (opt.type === 'DIFFUSE') return { v: shading?.diffuse?.() ?? none(0), ...(clear && { alpha: clear.map((x) => 1 - x) }) };
  const rough = shading?.rough?.();
  // Of what is more clear than not, Blender gives none
  const v = filled(p.n, 1).map((_, i) => ((clear?.[i] ?? 0) > 0.5 ? 0 : (rough?.weight[i] ?? 0) > 0 ? (rough?.sum[i] ?? 0) / (rough?.weight[i] ?? 1) : 1));
  return { v: [v, v, v] };
}

/** A normal as a normal map has it: in the space of the UVs, or of the object baked */
function normalColor(p: Points, given: Columns | undefined, { space, axes, uv }: BakeOptions, base: Points): Columns {
  const own = p.normals();
  // Blender turns it into the object's space as a direction, so that a scale bends it
  const back = invert(base.on.world);
  const tangent = space === 'TANGENT' ? tangentSpace(base, uv) : undefined;
  const ways = axes.map((a) => ({ axis: 'XYZ'.indexOf(a.slice(4)), sign: a.startsWith('NEG') ? -1 : 1 }));
  /** A color of the direction v: how far it goes the way that color points */
  const turned = (v: Vec3, color: number): number => {
    const { axis = 0, sign = 1 } = ways[color] ?? {};
    return ((v[axis] ?? 0) * sign + 1) / 2;
  };
  return columns(p.n, (i) => {
    const sum: Vec3 = given ? vecAt(given, i) : [0, 0, 0];
    const n = sum.some(Boolean) ? normalize(sum) : vecAt(own, i);
    const v = tangent ? tangent.into(i, n) : normalize(transformDir(back, n));
    return [turned(v, 0), turned(v, 1), turned(v, 2)];
  });
}

/** Makes an image ready to be drawn in: cleared, it is black and nothing shows, or a normal map that is flat; else it has the pixels it had */
export function open(image: Image, flat: boolean, clears: boolean): void {
  const n = image.width * image.height * 4;
  if (clears) {
    image.pixels = image.float ? new Float32Array(n) : new Uint8Array(n);
    const up = image.float ? [0.5, 0.5, 1, 1] : [128, 128, 255, 255];
    if (flat) image.pixels.forEach((_, i, pixels) => (pixels[i] = up[i % 4] ?? 0));
  }
  else if (!image.pixels.length) image.pixels = pixelsOf(image).slice();
  image.dirty = true;
}

/** Spreads the drawn pixels over the empty ones around them, so many pixels far: from side to side or, round, also across corners. An image without alpha shows whole then */
export function spread(image: Image, drawn: Uint8Array, far: number, round: boolean): void {
  const { width: w, height: h, pixels, float } = image;
  const done = drawn.slice();
  let edge: number[] = [];
  const near = (p: number, f: (q: number, corner: boolean) => void): void => {
    const x = p % w;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const q = p + dy * w + dx;
      if ((dx || dy) && x + dx >= 0 && x + dx < w && q >= 0 && q < w * h) f(q, dx !== 0 && dy !== 0);
    }
  };
  const queued = new Uint8Array(w * h);
  const queue = (p: number): void => near(p, (q, corner) => {
    if (done[q] || queued[q] || (corner && !round)) return;
    queued[q] = 1;
    edge.push(q);
  });
  for (const p of done.keys()) if (done[p]) queue(p);
  for (let i = 0; i < far && edge.length; i++) {
    const now = edge;
    edge = [];
    const colors = now.map((p) => {
      const sum = [0, 0, 0, 0];
      let shares = 0;
      near(p, (q, corner) => {
        if (!done[q]) return;
        const share = corner ? 1 : 2;
        for (let k = 0; k < 4; k++) sum[k] = at(sum, k) + (pixels[q * 4 + k] ?? 0) * share;
        shares += share;
      });
      return sum.map((x) => x / shares);
    });
    now.forEach((p, j) => {
      const v = colors[j] ?? [];
      pixels.set(float ? v : v.map(Math.round), p * 4);
    });
    for (const p of now) done[p] = 1;
    for (const p of now) queue(p);
  }
  if (!image.alpha) for (let p = 3; p < pixels.length; p += 4) pixels[p] = float ? 1 : 255;
}
