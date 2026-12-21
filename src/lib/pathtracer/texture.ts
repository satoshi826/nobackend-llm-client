// Reading textures on the CPU: four pixels and the weights between them, with sRGB decoded before the weighing.
// gpu/wgsl/textures.ts does the same with textureLoad, so the two agree and no optional GPU feature is needed.
import { ATTRIBUTE, ATTRIBUTE_WORDS, EXTRA, EXTRA_WORDS, MATERIAL, TEXTURE, TEXTURE_WORDS } from './layout.ts';
import type { PreparedScene, Tables } from './prepare.ts';
import { at } from './vec.ts';

const DECODE = Float32Array.from({ length: 256 }, (_, byte) => {
  const c = byte / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
});

/** The pixel a coordinate lands on, by the texture's way of going on outside its edges (TEXTURE.wrapU) */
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
  const width = at(tables.words, record + TEXTURE.width);
  const height = at(tables.words, record + TEXTURE.height);
  const m = (k: number): number => at(tables.floats, record + TEXTURE.transform + k);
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
    const px = wrap(x0 + (corner & 1), width, at(tables.words, record + TEXTURE.wrapU));
    const py = wrap(y0 + (corner >> 1), height, at(tables.words, record + TEXTURE.wrapV));
    const weight = (corner & 1 ? fx : 1 - fx) * (corner >> 1 ? fy : 1 - fy);
    const p = ((layer + py) * scene.textures.width + px) * 4;
    for (let k = 0; k < 3; k++) out[k] = (out[k] ?? 0) + weight * (numbers ? at(data, p + k) / 255 : at(DECODE, at(data, p + k)));
    out[3] += (weight * at(data, p + 3)) / 255;
  }
  return out;
}

/** The corners' uvs (u0, v0, u1, v1, u2, v2: where each is from `base` on) weighed at a point of the triangle */
function weighed(from: ArrayLike<number>, base: number, uvs: readonly [number, number, number, number, number, number], u: number, v: number): [number, number] {
  const w = 1 - u - v;
  return [at(from, base + uvs[0]) * w + at(from, base + uvs[2]) * u + at(from, base + uvs[4]) * v, at(from, base + uvs[1]) * w + at(from, base + uvs[3]) * u + at(from, base + uvs[5]) * v];
}

/** Where a point of a triangle is in the textures (u, v: the weights of its second and third corners) */
export function uvAt(scene: PreparedScene, triangle: number, u: number, v: number): [number, number] {
  return weighed(scene.attributes, triangle * ATTRIBUTE_WORDS, ATTRIBUTE.uvs, u, v);
}

/** Where a point of a triangle is in a texture: by the set of uvs the texture is read with */
export function uvFor(scene: PreparedScene, tables: Tables, texture: number, triangle: number, u: number, v: number): [number, number] {
  if (tables.extras === 0 || at(tables.words, tables.textures + texture * TEXTURE_WORDS + TEXTURE.set) === 0) return uvAt(scene, triangle, u, v);
  return weighed(tables.floats, tables.extras + triangle * EXTRA_WORDS, EXTRA.uvs, u, v);
}

/** A material's base color and alpha at a point of a triangle (u, v: the weights of its second and third corners) */
export function baseColorAt(scene: PreparedScene, tables: Tables, material: number, triangle: number, u: number, v: number): [number, number, number, number] {
  const f = tables.floats;
  const texture = at(tables.words, material + MATERIAL.baseColorTexture);
  const color = material + MATERIAL.baseColor;
  const out: [number, number, number, number] = [at(f, color), at(f, color + 1), at(f, color + 2), at(f, material + MATERIAL.alpha)];
  if (tables.extras > 0) {
    // The colours of the triangle's corners
    const b = tables.extras + triangle * EXTRA_WORDS;
    for (let k = 0; k < 4; k++) out[k] = (out[k] ?? 0) * (at(f, b + EXTRA.colors[0] + k) * (1 - u - v) + at(f, b + EXTRA.colors[1] + k) * u + at(f, b + EXTRA.colors[2] + k) * v);
  }
  if (texture === 0) return out;
  const [tu, tv] = uvFor(scene, tables, texture - 1, triangle, u, v);
  const sampled = sampleTexture(scene, tables, texture - 1, tu, tv);
  return [out[0] * sampled[0], out[1] * sampled[1], out[2] * sampled[2], out[3] * sampled[3]];
}
