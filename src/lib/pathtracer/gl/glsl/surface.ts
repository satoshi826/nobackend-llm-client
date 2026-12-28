// The point a ray hit, as shading takes it (gpu/wgsl/surface.ts)
import { ATTRIBUTE, ATTRIBUTE_WORDS, HEADER, INSTANCE, MATERIAL, TEXTURE, TEXTURE_WORDS, TRIANGLE, TRIANGLE_WORDS } from '../../layout.ts';
import { FEATURE_ANISOTROPY, FEATURE_COAT_NORMAL, FEATURE_LAYER_MAPS, FEATURE_MAPS, FEATURE_PANES, FEATURE_SIDES, FEATURE_UV2, FEATURE_UV_TRANSFORM } from '../../prepare.ts';
import { f32, has, u32, vec3f, vec4f, vec4u } from './storage.ts';

export const SURFACE = /* glsl */ `
vec3 normalMapped(uint map, float scale, vec3 n, vec3 e1, vec3 e2, Hit hit);

// What shading knows of the point a ray hit. Only this function knows how the buffers hold it.
struct SurfacePoint {
  vec3 ng;
  vec3 ns;
  bool front;
  // Where the material's record starts in the tables, in vec4s
  uint material;
  vec3 base;
  float metallic;
  float roughness;
  // Radiance the point emits
  vec3 emission;
  // Along the texture's u on the surface (not of length 1; all zero where the material has no anisotropy)
  vec3 along;
  // The clear coat's normal (FEATURE_COAT_NORMAL; else all zero)
  vec3 coatNormal;
  // The triangle, and where the point is on it (the weights of its second and third corners)
  uint triangle;
  vec2 on;
  // The surface has one side and its normals face the other (a mesh wound inside out): lit from behind, as three.js
  // lights it (gpu/wgsl/surface.ts)
  bool turned;
};

// One of the textures of a material's layers (its number + 1) at a surface point
vec4 layerAt(uint map, SurfacePoint sp, bool numbers) {
  return sampleTexture(map - 1u, uvFor(map - 1u, sp.triangle, sp.on.x, sp.on.y), numbers);
}

// What a point's material has of glass: what it takes from light for each unit of length, and its transmission
vec4 glassOf(SurfacePoint sp) {
  vec4 glass = ${vec4f('sp.material', MATERIAL.attenuation)};
  if (${has(FEATURE_LAYER_MAPS)}) {
    uint map = ${u32('sp.material', MATERIAL.transmissionTexture)};
    if (map != 0u) { glass.w *= layerAt(map, sp, true).r; }
  }
  return glass;
}

SurfacePoint surfaceAt(Hit hit, vec3 direction) {
  uint ib = instanceAt(hit.instance);
  uint tb = hit.triangle * ${TRIANGLE_WORDS / 4}u;
  uint ab = hit.triangle * ${ATTRIBUTE_WORDS / 4}u;
  vec4 r0 = ${vec4f('ib', INSTANCE.toWorld[0])};
  vec4 r1 = ${vec4f('ib', INSTANCE.toWorld[1])};
  vec4 r2 = ${vec4f('ib', INSTANCE.toWorld[2])};
  vec3 a = ${vec3f('tb', TRIANGLE.corners[0], 'triangles')};
  vec3 b = ${vec3f('tb', TRIANGLE.corners[1], 'triangles')};
  vec3 c = ${vec3f('tb', TRIANGLE.corners[2], 'triangles')};
  vec3 p0 = vec3(dot(r0.xyz, a) + r0.w, dot(r1.xyz, a) + r1.w, dot(r2.xyz, a) + r2.w);
  vec3 e1 = vec3(dot(r0.xyz, b) + r0.w, dot(r1.xyz, b) + r1.w, dot(r2.xyz, b) + r2.w) - p0;
  vec3 e2 = vec3(dot(r0.xyz, c) + r0.w, dot(r1.xyz, c) + r1.w, dot(r2.xyz, c) + r2.w) - p0;
  vec3 face = cross(e1, e2);
  bool front = dot(face, direction) < 0.0;
  vec3 ng = normalize(face) * (front ? 1.0 : -1.0);
  vec3 nLocal = ${vec3f('ab', ATTRIBUTE.normals[0], 'attributes')} * (1.0 - hit.u - hit.v) + ${vec3f('ab', ATTRIBUTE.normals[1], 'attributes')} * hit.u + ${vec3f('ab', ATTRIBUTE.normals[2], 'attributes')} * hit.v;
  // To world space by the transpose of world-to-object
  vec3 ns = normalize(${vec4f('ib', INSTANCE.toObject[0])}.xyz * nLocal.x + ${vec4f('ib', INSTANCE.toObject[1])}.xyz * nLocal.y + ${vec4f('ib', INSTANCE.toObject[2])}.xyz * nLocal.z);
  uint material = materialAt(ib, hit.triangle);
  bool turned = false;
  if (${has(FEATURE_SIDES)}) { turned = ${f32('material', MATERIAL.side)} != 0.0 && dot(ns, face) < 0.0; }
  if (dot(ns, ng) < 0.0) { ns = -ns; }
  vec3 unbent = ns;
  float metallic = ${f32('material', MATERIAL.metallic)};
  float roughness = ${f32('material', MATERIAL.roughness)};
  if (${has(FEATURE_MAPS)}) {
    // The numbers + 1 of the normal and the metallic-roughness texture
    uvec2 maps = ${vec4u('material', MATERIAL.normalTexture)}.xy;
    if (maps.x != 0u || maps.y != 0u) {
      if (maps.y != 0u) {
        vec4 sampled = sampleTexture(maps.y - 1u, uvFor(maps.y - 1u, hit.triangle, hit.u, hit.v), true);
        roughness *= sampled.g;
        // (but for a texture of roughness alone)
        bool alone = false;
        if (${has(FEATURE_LAYER_MAPS)}) { alone = ${u32('material', MATERIAL.roughnessAlone)} != 0u; }
        if (!alone) { metallic *= sampled.b; }
      }
      if (maps.x != 0u) { ns = normalMapped(maps.x - 1u, ${f32('material', MATERIAL.normalScale)}, ns, e1, e2, hit); }
    }
  }
  vec3 coatNormal = vec3(0.0);
  if (${has(FEATURE_COAT_NORMAL)}) {
    coatNormal = unbent;
    uint coatMap = ${u32('material', MATERIAL.clearcoatNormalTexture)};
    if (coatMap != 0u) { coatNormal = normalMapped(coatMap - 1u, ${f32('material', MATERIAL.clearcoatNormalScale)}, unbent, e1, e2, hit); }
  }
  if (${has(FEATURE_LAYER_MAPS)}) {
    uint own = ${u32('material', MATERIAL.metallicTexture)};
    if (own != 0u) { metallic *= sampleTexture(own - 1u, uvFor(own - 1u, hit.triangle, hit.u, hit.v), true).b; }
  }
  vec3 along = vec3(0.0);
  if (${has(FEATURE_ANISOTROPY)}) {
    if (${f32('material', MATERIAL.anisotropy)} > 0.0) {
      vec4 last = ${vec4f('ab', ATTRIBUTE.uvs[3], 'attributes')};
      vec2 uv0 = vec2(${f32('ab', ATTRIBUTE.uvs[0], 'attributes')}, ${f32('ab', ATTRIBUTE.uvs[1], 'attributes')});
      along = e1 * (last.z - uv0.y) - e2 * (last.x - uv0.y);
    }
  }
  return SurfacePoint(ng, ns, front, material, baseColorAt(material, hit.triangle, hit.u, hit.v).rgb, metallic, roughness, emissionAt(material, hit.triangle, hit.u, hit.v), along, coatNormal, hit.triangle, vec2(hit.u, hit.v), turned);
}

// A normal texture's normal at a hit, the texture's x and y scaled: in the frame of the texture on the triangle
// (edges e1, e2), along u and up the image (against v), both made square to n; n where the triangle has no such frame
vec3 normalMapped(uint map, float scale, vec3 n, vec3 e1, vec3 e2, Hit hit) {
  vec2 d1;
  vec2 d2;
  if (${has(FEATURE_UV2)}) {
    Corners corners = cornersFor(map, hit.triangle);
    d1 = corners.b - corners.a;
    d2 = corners.c - corners.a;
  } else {
    uint ab = hit.triangle * ${ATTRIBUTE_WORDS / 4}u;
    vec4 last = ${vec4f('ab', ATTRIBUTE.uvs[3], 'attributes')};
    vec2 uv0 = vec2(${f32('ab', ATTRIBUTE.uvs[0], 'attributes')}, ${f32('ab', ATTRIBUTE.uvs[1], 'attributes')});
    d1 = vec2(${f32('ab', ATTRIBUTE.uvs[2], 'attributes')}, last.x) - uv0;
    d2 = last.yz - uv0;
  }
  if (${has(FEATURE_UV_TRANSFORM)}) {
    // In the texture's own u and v: its transform turns and stretches the triangle's
    uint rb = (tableWord(${HEADER.textures}u) + map * ${TEXTURE_WORDS}u) >> 2u;
    vec4 m = ${vec4f('rb', TEXTURE.transform)};
    float e = ${f32('rb', TEXTURE.transform + 4)};
    d1 = vec2(m.x * d1.x + m.y * d1.y, m.w * d1.x + e * d1.y);
    d2 = vec2(m.x * d2.x + m.y * d2.y, m.w * d2.x + e * d2.y);
  }
  vec3 alongU = e1 * d2.y - e2 * d1.y;
  vec3 alongV = e2 * d1.x - e1 * d2.x;
  float side = (d1.x * d2.y - d2.x * d1.y < 0.0 ? -1.0 : 1.0);
  vec3 t = alongU - n * dot(alongU, n);
  if (!(dot(t, t) > 0.0)) { return n; }
  vec3 tangent = normalize(t) * side;
  vec3 across = cross(n, tangent);
  vec3 bitangent = across * (dot(across, alongV) * side > 0.0 ? -1.0 : 1.0);
  vec3 sampled = sampleTexture(map, uvFor(map, hit.triangle, hit.u, hit.v), true).xyz * 2.0 - 1.0;
  return normalize(tangent * (sampled.x * scale) + bitangent * (sampled.y * scale) + n * sampled.z);
}

// The nearest hit of the path's ray
Hit nearest(Path path, uint key, uint index) {
  rayKey = hash32(key ^ hash32(index + scatterings(path.status) * 0x9e3779b9u)) & 0xfffffffcu;
  // A path that crossed a pane goes on beyond it, from where it came
  if (${has(FEATURE_PANES)} && leaving(path.instance) == PANE) { rayStart = uintBitsToFloat(path.triangle) * 1.00001; }
  Hit hit = closest(path.origin, path.direction, INF, leaving(path.instance), path.triangle);
  rayStart = 0.0;
  return hit;
}
`;
