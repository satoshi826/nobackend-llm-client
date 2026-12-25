// The tables' records and the textures (prepare.ts, texture.ts; gpu/wgsl/textures.ts)
import { ATTRIBUTE, ATTRIBUTE_WORDS, EXTRA, EXTRA_WORDS, HEADER, INSTANCE, INSTANCE_WORDS, MATERIAL, MATERIAL_WORDS, TEXTURE, TEXTURE_WORDS, TRIANGLE, TRIANGLE_WORDS } from '../../layout.ts';
import { FEATURE_COLORS, FEATURE_LIGHT_HOLES, FEATURE_MAPS, FEATURE_UV2, FEATURE_UV_TRANSFORM } from '../../prepare.ts';
import { f32, has, u32, vec2f, vec3f, vec4f, vec4u } from './storage.ts';

export const TEXTURES = /* glsl */ `
vec4 baseColorAt(uint material, uint triangle, float u, float v);

// ---- the tables (prepare.ts)

uint tableWord(uint at) { return W(uTables, at >> 2u)[at & 3u]; }
uint instanceAt(uint instance) { return (tableWord(${HEADER.instances}u) + instance * ${INSTANCE_WORDS}u) >> 2u; }

// Where a triangle's material starts in the tables, in texels: its own, or else its instance's
uint materialAt(uint ib, uint triangle) {
  uint own = ${u32(`triangle * ${TRIANGLE_WORDS / 4}u`, TRIANGLE.material, 'triangles')};
  return (tableWord(${HEADER.materials}u) + (own > 0u ? own - 1u : ${u32('ib', INSTANCE.material)}) * ${MATERIAL_WORDS}u) >> 2u;
}

// ---- textures (texture.ts)

// i within 0..n - 1 as it goes round (% is not defined for a number below 0)
int wrapAround(int i, int n) { return i >= 0 ? i % n : n - 1 - (-1 - i) % n; }

int wrapPixel(int i, int n, uint mode) {
  if (mode == 1u) { return clamp(i, 0, n - 1); }
  if (mode == 2u) {
    int m = wrapAround(i, 2 * n);
    return m >= n ? 2 * n - 1 - m : m;
  }
  return wrapAround(i, n);
}

vec4 pixelAt(uint map, int x, int y, bool numbers) {
  vec4 p = texelFetch(uPixels, ivec3(x, y, int(map)), 0);
  if (numbers) { return p; }
  return vec4(mix(pow((p.rgb + 0.055) / 1.055, vec3(2.4)), p.rgb / 12.92, lessThanEqual(p.rgb, vec3(0.04045))), p.a);
}

// r, g, b and alpha of a texture at uv: linear colour, or with 'numbers' the stored values as they are
vec4 sampleTexture(uint map, vec2 uv, bool numbers) {
  uint rb = (tableWord(${HEADER.textures}u) + map * ${TEXTURE_WORDS}u) >> 2u;
  uvec4 record = ${vec4u('rb', TEXTURE.width)};
  ivec2 size = max(ivec2(record.xy) >> uShrink, ivec2(1));
  vec2 placed = uv;
  if (${has(FEATURE_UV_TRANSFORM)}) {
    vec4 m = ${vec4f('rb', TEXTURE.transform)};
    placed = vec2(m.x * uv.x + m.y * uv.y + m.z, m.w * uv.x + ${f32('rb', TEXTURE.transform + 4)} * uv.y + ${f32('rb', TEXTURE.transform + 5)});
  }
  vec2 at = placed * vec2(size) - 0.5;
  vec2 corner = floor(at);
  vec2 f = at - corner;
  int x0 = wrapPixel(int(corner.x), size.x, record.z);
  int x1 = wrapPixel(int(corner.x) + 1, size.x, record.z);
  int y0 = wrapPixel(int(corner.y), size.y, record.w);
  int y1 = wrapPixel(int(corner.y) + 1, size.y, record.w);
  return pixelAt(map, x0, y0, numbers) * ((1.0 - f.x) * (1.0 - f.y)) + pixelAt(map, x1, y0, numbers) * (f.x * (1.0 - f.y))
    + pixelAt(map, x0, y1, numbers) * ((1.0 - f.x) * f.y) + pixelAt(map, x1, y1, numbers) * (f.x * f.y);
}

// Where a point of a triangle is in the textures (u, v: the weights of its second and third corners)
vec2 uvAt(uint triangle, float u, float v) {
  uint ab = triangle * ${ATTRIBUTE_WORDS / 4}u;
  vec4 last = ${vec4f('ab', ATTRIBUTE.uvs[3], 'attributes')};
  return vec2(${f32('ab', ATTRIBUTE.uvs[0], 'attributes')}, ${f32('ab', ATTRIBUTE.uvs[1], 'attributes')}) * (1.0 - u - v) + vec2(${f32('ab', ATTRIBUTE.uvs[2], 'attributes')}, last.x) * u + last.yz * v;
}

// The places in a texture of a triangle's three corners: by the set of uvs the texture is read with
struct Corners { vec2 a; vec2 b; vec2 c; };
Corners cornersFor(uint map, uint triangle) {
  if (${has(FEATURE_UV2)}) {
    if (${u32(`((tableWord(${HEADER.textures}u) + map * ${TEXTURE_WORDS}u) >> 2u)`, TEXTURE.set)} != 0u) {
      uint eb = (tableWord(${HEADER.extras}u) >> 2u) + triangle * ${EXTRA_WORDS / 4}u;
      return Corners(${vec2f('eb', EXTRA.uvs[0])}, ${vec2f('eb', EXTRA.uvs[2])}, ${vec2f('eb', EXTRA.uvs[4])});
    }
  }
  uint ab = triangle * ${ATTRIBUTE_WORDS / 4}u;
  vec4 last = ${vec4f('ab', ATTRIBUTE.uvs[3], 'attributes')};
  return Corners(vec2(${f32('ab', ATTRIBUTE.uvs[0], 'attributes')}, ${f32('ab', ATTRIBUTE.uvs[1], 'attributes')}), vec2(${f32('ab', ATTRIBUTE.uvs[2], 'attributes')}, last.x), last.yz);
}

// Where a point of a triangle is in a texture
vec2 uvFor(uint map, uint triangle, float u, float v) {
  if (${has(FEATURE_UV2)}) {
    Corners corners = cornersFor(map, triangle);
    return corners.a * (1.0 - u - v) + corners.b * u + corners.c * v;
  }
  return uvAt(triangle, u, v);
}

// What a material emits at a point of a triangle
vec3 emissionAt(uint material, uint triangle, float u, float v) {
  vec3 emission = ${vec3f('material', MATERIAL.emission)};
  if (${has(FEATURE_COLORS)}) {
    // An unlit surface's colour times its corners' (no extras: as baseColorAt)
    uint extras = tableWord(${HEADER.extras}u) >> 2u;
    if (extras != 0u && (${u32('material', MATERIAL.emittingSides)} & 4u) != 0u) {
      uint eb = extras + triangle * ${EXTRA_WORDS / 4}u;
      emission *= (${vec4f('eb', EXTRA.colors[0])} * (1.0 - u - v) + ${vec4f('eb', EXTRA.colors[1])} * u + ${vec4f('eb', EXTRA.colors[2])} * v).rgb;
    }
  }
  if (${has(FEATURE_MAPS)}) {
    uint map = ${u32('material', MATERIAL.emissiveTexture)};
    if (map != 0u) { return emission * sampleTexture(map - 1u, uvFor(map - 1u, triangle, u, v), false).rgb; }
  }
  return emission;
}

// What a point picked on a light's triangle sends: nothing where the material is not there
vec3 lampAt(uint material, uint triangle, float u, float v) {
  vec3 emission = emissionAt(material, triangle, u, v);
  if (${has(FEATURE_LIGHT_HOLES)}) {
    float cutoff = ${f32('material', MATERIAL.alphaCutoff)};
    bool partly = ${u32('material', MATERIAL.blend)} != 0u;
    if (cutoff > 0.0 || partly) {
      float alpha = baseColorAt(material, triangle, u, v).a;
      if (alpha < cutoff) { return vec3(0.0); }
      if (partly) { return emission * alpha; }
    }
  }
  return emission;
}

// A material's base color and alpha at a point of a triangle (u, v: the weights of its second and third corners)
vec4 baseColorAt(uint material, uint triangle, float u, float v) {
  vec4 color = vec4(${vec3f('material', MATERIAL.baseColor)}, ${f32('material', MATERIAL.alpha)});
  if (${has(FEATURE_COLORS)}) {
    // The colours of the triangle's corners (no extras: the shader was built with every feature for a scene without)
    uint extras = tableWord(${HEADER.extras}u) >> 2u;
    if (extras != 0u) {
      uint eb = extras + triangle * ${EXTRA_WORDS / 4}u;
      color *= ${vec4f('eb', EXTRA.colors[0])} * (1.0 - u - v) + ${vec4f('eb', EXTRA.colors[1])} * u + ${vec4f('eb', EXTRA.colors[2])} * v;
    }
  }
  uint map = ${u32('material', MATERIAL.baseColorTexture)};
  if (map == 0u) { return color; }
  return color * sampleTexture(map - 1u, uvFor(map - 1u, triangle, u, v), false);
}
`;
