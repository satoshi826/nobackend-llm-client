// The tables' records and the textures (prepare.ts, texture.ts)
import { ATTRIBUTE, ATTRIBUTE_WORDS, EXTRA, EXTRA_WORDS, HEADER, INSTANCE, INSTANCE_WORDS, MATERIAL, MATERIAL_WORDS, TEXTURE, TEXTURE_WORDS, TRIANGLE, TRIANGLE_WORDS } from '../../layout.ts';
import { FEATURE_COLORS, FEATURE_LIGHT_HOLES, FEATURE_MAPS, FEATURE_UV2, FEATURE_UV_TRANSFORM } from '../../prepare.ts';
import { f32, has, u32, vec2f, vec3f, vec4f } from './storage.ts';

export const TEXTURES = /* wgsl */ `
// ---- the tables (prepare.ts)

fn tableWord(at: u32) -> u32 { return bitcast<u32>(tables[at >> 2u][at & 3u]); }
fn instanceAt(instance: u32) -> u32 { return (tableWord(${HEADER.instances}u) + instance * ${INSTANCE_WORDS}u) >> 2u; }

// Where a triangle's material starts in the tables, in vec4s: its own, or else its instance's
fn materialAt(ib: u32, triangle: u32) -> u32 {
  let own = ${u32(`triangle * ${TRIANGLE_WORDS / 4}u`, TRIANGLE.material, 'triangles')};
  return (tableWord(${HEADER.materials}u) + select(${u32('ib', INSTANCE.material)}, own - 1u, own > 0u) * ${MATERIAL_WORDS}u) >> 2u;
}

// ---- textures (texture.ts)

fn wrapPixel(i: i32, n: i32, mode: u32) -> i32 {
  if (mode == 1u) { return clamp(i, 0, n - 1); }
  if (mode == 2u) {
    let m = ((i % (2 * n)) + 2 * n) % (2 * n);
    return select(m, 2 * n - 1 - m, m >= n);
  }
  return ((i % n) + n) % n;
}

fn pixelAt(texture: u32, x: i32, y: i32, numbers: bool) -> vec4f {
  let p = textureLoad(textures, vec2i(x, y), texture, 0);
  if (numbers) { return p; }
  return vec4f(select(pow((p.rgb + 0.055) / 1.055, vec3f(2.4)), p.rgb / 12.92, p.rgb <= vec3f(0.04045)), p.a);
}

// r, g, b and alpha of a texture at uv: linear colour, or with 'numbers' the stored values as they are
fn sampleTexture(texture: u32, uv: vec2f, numbers: bool) -> vec4f {
  let rb = (tableWord(${HEADER.textures}u) + texture * ${TEXTURE_WORDS}u) >> 2u;
  let record = bitcast<vec4u>(${vec4f('rb', TEXTURE.width)});
  let size = vec2i(record.xy);
  var placed = uv;
  if (${has(FEATURE_UV_TRANSFORM)}) {
    let m = ${vec4f('rb', TEXTURE.transform)};
    placed = vec2f(m.x * uv.x + m.y * uv.y + m.z, m.w * uv.x + ${f32('rb', TEXTURE.transform + 4)} * uv.y + ${f32('rb', TEXTURE.transform + 5)});
  }
  let at = placed * vec2f(size) - 0.5;
  let corner = floor(at);
  let f = at - corner;
  let x0 = wrapPixel(i32(corner.x), size.x, record.z);
  let x1 = wrapPixel(i32(corner.x) + 1, size.x, record.z);
  let y0 = wrapPixel(i32(corner.y), size.y, record.w);
  let y1 = wrapPixel(i32(corner.y) + 1, size.y, record.w);
  return pixelAt(texture, x0, y0, numbers) * ((1.0 - f.x) * (1.0 - f.y)) + pixelAt(texture, x1, y0, numbers) * (f.x * (1.0 - f.y))
    + pixelAt(texture, x0, y1, numbers) * ((1.0 - f.x) * f.y) + pixelAt(texture, x1, y1, numbers) * (f.x * f.y);
}

// Where a point of a triangle is in the textures (u, v: the weights of its second and third corners)
fn uvAt(triangle: u32, u: f32, v: f32) -> vec2f {
  let ab = params.attributes + triangle * ${ATTRIBUTE_WORDS / 4}u;
  let last = ${vec4f('ab', ATTRIBUTE.uvs[3])};
  return vec2f(${f32('ab', ATTRIBUTE.uvs[0])}, ${f32('ab', ATTRIBUTE.uvs[1])}) * (1.0 - u - v) + vec2f(${f32('ab', ATTRIBUTE.uvs[2])}, last.x) * u + last.yz * v;
}

// The places in a texture of a triangle's three corners: by the set of uvs the texture is read with
struct Corners { a: vec2f, b: vec2f, c: vec2f }
fn cornersFor(texture: u32, triangle: u32) -> Corners {
  if (${has(FEATURE_UV2)}) {
    if (${u32(`((tableWord(${HEADER.textures}u) + texture * ${TEXTURE_WORDS}u) >> 2u)`, TEXTURE.set)} != 0u) {
      let eb = (tableWord(${HEADER.extras}u) >> 2u) + triangle * ${EXTRA_WORDS / 4}u;
      return Corners(${vec2f('eb', EXTRA.uvs[0])}, ${vec2f('eb', EXTRA.uvs[2])}, ${vec2f('eb', EXTRA.uvs[4])});
    }
  }
  let ab = params.attributes + triangle * ${ATTRIBUTE_WORDS / 4}u;
  let last = ${vec4f('ab', ATTRIBUTE.uvs[3])};
  return Corners(vec2f(${f32('ab', ATTRIBUTE.uvs[0])}, ${f32('ab', ATTRIBUTE.uvs[1])}), vec2f(${f32('ab', ATTRIBUTE.uvs[2])}, last.x), last.yz);
}

// Where a point of a triangle is in a texture
fn uvFor(texture: u32, triangle: u32, u: f32, v: f32) -> vec2f {
  if (${has(FEATURE_UV2)}) {
    let corners = cornersFor(texture, triangle);
    return corners.a * (1.0 - u - v) + corners.b * u + corners.c * v;
  }
  return uvAt(triangle, u, v);
}

// What a material emits at a point of a triangle
fn emissionAt(material: u32, triangle: u32, u: f32, v: f32) -> vec3f {
  var emission = ${vec3f('material', MATERIAL.emission)};
  if (${has(FEATURE_COLORS)}) {
    // An unlit surface's colour times its corners' (no extras: as baseColorAt)
    let extras = tableWord(${HEADER.extras}u) >> 2u;
    if (extras != 0u && (${u32('material', MATERIAL.emittingSides)} & 4u) != 0u) {
      let eb = extras + triangle * ${EXTRA_WORDS / 4}u;
      emission *= (${vec4f('eb', EXTRA.colors[0])} * (1.0 - u - v) + ${vec4f('eb', EXTRA.colors[1])} * u + ${vec4f('eb', EXTRA.colors[2])} * v).rgb;
    }
  }
  if (${has(FEATURE_MAPS)}) {
    let texture = ${u32('material', MATERIAL.emissiveTexture)};
    if (texture != 0u) { return emission * sampleTexture(texture - 1u, uvFor(texture - 1u, triangle, u, v), false).rgb; }
  }
  return emission;
}

// What a point picked on a light's triangle sends: nothing where the material is not there
fn lampAt(material: u32, triangle: u32, u: f32, v: f32) -> vec3f {
  let emission = emissionAt(material, triangle, u, v);
  if (${has(FEATURE_LIGHT_HOLES)}) {
    let cutoff = ${f32('material', MATERIAL.alphaCutoff)};
    let partly = ${u32('material', MATERIAL.blend)} != 0u;
    if (cutoff > 0.0 || partly) {
      let alpha = baseColorAt(material, triangle, u, v).a;
      if (alpha < cutoff) { return vec3f(0.0); }
      if (partly) { return emission * alpha; }
    }
  }
  return emission;
}

// A material's base color and alpha at a point of a triangle (u, v: the weights of its second and third corners)
fn baseColorAt(material: u32, triangle: u32, u: f32, v: f32) -> vec4f {
  var color = vec4f(${vec3f('material', MATERIAL.baseColor)}, ${f32('material', MATERIAL.alpha)});
  if (${has(FEATURE_COLORS)}) {
    // The colours of the triangle's corners (no extras: the shader was built with every feature for a scene without)
    let extras = tableWord(${HEADER.extras}u) >> 2u;
    if (extras != 0u) {
      let eb = extras + triangle * ${EXTRA_WORDS / 4}u;
      color *= ${vec4f('eb', EXTRA.colors[0])} * (1.0 - u - v) + ${vec4f('eb', EXTRA.colors[1])} * u + ${vec4f('eb', EXTRA.colors[2])} * v;
    }
  }
  let texture = ${u32('material', MATERIAL.baseColorTexture)};
  if (texture == 0u) { return color; }
  return color * sampleTexture(texture - 1u, uvFor(texture - 1u, triangle, u, v), false);
}
`;
