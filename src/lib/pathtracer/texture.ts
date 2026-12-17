// Reading textures on the CPU: four pixels and the weights between them, with sRGB decoded before the weighing.
// gpu/wgsl/textures.ts does the same with textureLoad, so the two agree and no optional GPU feature is needed.
import { ATTRIBUTE_WORDS, EXTRA_WORDS, TEXTURE_WORDS, UV_WORDS, type PreparedScene, type Tables } from './prepare.ts';
import { at } from './vec.ts';

const DECODE = Float32Array.from({ length: 256 }, (_, byte) => {
  const c = byte / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
});

/** The pixel a coordinate lands on, by the texture's way of going on outside its edges (prepare.ts) */
function wrap(i: number, n: number, mode: number): number {
  if (mode === 1) return Math.min(Math.max(i, 0), n - 1);
  if (mode === 2) {
    const m = ((i % (2 * n)) + 2 * n) % (2 * n);
    return m >= n ? 2 * n - 1 - m : m;
  }
  return ((i % n) + n) % n;
}

/** r, g, b and alpha of a texture at (u, v): linear colour, or with `numbers` the stored values from 0 to 1 as they are */
export function sampleTexture(scene: PreparedScene, tables: Tables, texture: number, u: number, v: number, numbers = false): [number, number, number, number] {
  const record = tables.textures + texture * TEXTURE_WORDS;
  const width = at(tables.words, record);
  const height = at(tables.words, record + 1);
  const m = (k: number): number => at(tables.floats, record + 4 + k);
  const tu = Math.fround(Math.fround(Math.fround(m(0) * u) + Math.fround(m(1) * v)) + m(2));
  const tv = Math.fround(Math.fround(Math.fround(m(3) * u) + Math.fround(m(4) * v)) + m(5));
  const x = Math.fround(Math.fround(tu * width) - 0.5);
  const y = Math.fround(Math.fround(tv * height) - 0.5);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = Math.fround(x - x0);
  const fy = Math.fround(y - y0);
  const { data } = scene.textures;
  const layer = texture * scene.textures.height;
  const out: [number, number, number, number] = [0, 0, 0, 0];
  for (let corner = 0; corner < 4; corner++) {
    const px = wrap(x0 + (corner & 1), width, at(tables.words, record + 2));
    const py = wrap(y0 + (corner >> 1), height, at(tables.words, record + 3));
    const weight = (corner & 1 ? fx : 1 - fx) * (corner >> 1 ? fy : 1 - fy);
    const p = ((layer + py) * scene.textures.width + px) * 4;
    for (let k = 0; k < 3; k++) out[k] = (out[k] ?? 0) + weight * (numbers ? at(data, p + k) / 255 : at(DECODE, at(data, p + k)));
    out[3] += (weight * at(data, p + 3)) / 255;
  }
  return out;
}

/** Where a point of a triangle is in the textures (u, v: the weights of its second and third corners) */
export function uvAt(scene: PreparedScene, triangle: number, u: number, v: number): [number, number] {
  const a = scene.attributes;
  const b = triangle * ATTRIBUTE_WORDS;
  const w = 1 - u - v;
  return [at(a, b + UV_WORDS[0]) * w + at(a, b + UV_WORDS[2]) * u + at(a, b + UV_WORDS[4]) * v, at(a, b + UV_WORDS[1]) * w + at(a, b + UV_WORDS[3]) * u + at(a, b + UV_WORDS[5]) * v];
}

/** Where a point of a triangle is in a texture: by the set of uvs the texture is read with */
export function uvFor(scene: PreparedScene, tables: Tables, texture: number, triangle: number, u: number, v: number): [number, number] {
  if (tables.extras === 0 || at(tables.words, tables.textures + texture * TEXTURE_WORDS + 10) === 0) return uvAt(scene, triangle, u, v);
  const f = tables.floats;
  const b = tables.extras + triangle * EXTRA_WORDS;
  const w = 1 - u - v;
  return [at(f, b) * w + at(f, b + 2) * u + at(f, b + 4) * v, at(f, b + 1) * w + at(f, b + 3) * u + at(f, b + 5) * v];
}

/** A material's base color and alpha at a point of a triangle (u, v: the weights of its second and third corners) */
export function baseColorAt(scene: PreparedScene, tables: Tables, material: number, triangle: number, u: number, v: number): [number, number, number, number] {
  const f = tables.floats;
  const texture = at(tables.words, material + 8);
  const out: [number, number, number, number] = [at(f, material), at(f, material + 1), at(f, material + 2), at(f, material + 10)];
  if (tables.extras > 0) {
    // The colours of the triangle's corners
    const b = tables.extras + triangle * EXTRA_WORDS + 8;
    for (let k = 0; k < 4; k++) out[k] = (out[k] ?? 0) * (at(f, b + k) * (1 - u - v) + at(f, b + 4 + k) * u + at(f, b + 8 + k) * v);
  }
  if (texture === 0) return out;
  const [tu, tv] = uvFor(scene, tables, texture - 1, triangle, u, v);
  const sampled = sampleTexture(scene, tables, texture - 1, tu, tv);
  return [out[0] * sampled[0], out[1] * sampled[1], out[2] * sampled[2], out[3] * sampled[3]];
}
