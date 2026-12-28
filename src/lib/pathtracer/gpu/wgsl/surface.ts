// The point a ray hit, as shading takes it
import { ATTRIBUTE, ATTRIBUTE_WORDS, HEADER, INSTANCE, MATERIAL, TEXTURE, TEXTURE_WORDS, TRIANGLE, TRIANGLE_WORDS } from '../../layout.ts';
import { FEATURE_ANISOTROPY, FEATURE_COAT_NORMAL, FEATURE_LAYER_MAPS, FEATURE_MAPS, FEATURE_PANES, FEATURE_SIDES, FEATURE_UV2, FEATURE_UV_TRANSFORM } from '../../prepare.ts';
import { f32, has, u32, vec3f, vec4f } from './storage.ts';

export const SURFACE = /* wgsl */ `
// What shading knows of the point a ray hit. Only this function knows how the buffers hold it.
struct SurfacePoint {
  ng: vec3f,
  ns: vec3f,
  front: bool,
  // Where the material's record starts in the tables, in vec4s
  material: u32,
  base: vec3f,
  metallic: f32,
  roughness: f32,
  // Radiance the point emits
  emission: vec3f,
  // Along the texture's u on the surface (not of length 1; all zero where the material has no anisotropy)
  along: vec3f,
  // The clear coat's normal (FEATURE_COAT_NORMAL; else all zero)
  coatNormal: vec3f,
  // The triangle, and where the point is on it (the weights of its second and third corners)
  triangle: u32,
  on: vec2f,
  // The surface has one side and its normals face the other (a mesh wound inside out): three.js, as glTF says, shows
  // the side the winding says, lit as its normals say, which is from behind. ng and ns are as for any surface, on
  // the side the ray came from; the path's kernel alone follows this (path.ts).
  turned: bool,
}

// One of the textures of a material's layers (its number + 1) at a surface point
fn layerAt(texture: u32, sp: SurfacePoint, numbers: bool) -> vec4f {
  return sampleTexture(texture - 1u, uvFor(texture - 1u, sp.triangle, sp.on.x, sp.on.y), numbers);
}

// What a point's material has of glass: what it takes from light for each unit of length, and its transmission
fn glassOf(sp: SurfacePoint) -> vec4f {
  var glass = ${vec4f('sp.material', MATERIAL.attenuation)};
  if (${has(FEATURE_LAYER_MAPS)}) {
    let texture = ${u32('sp.material', MATERIAL.transmissionTexture)};
    if (texture != 0u) { glass.w *= layerAt(texture, sp, true).r; }
  }
  return glass;
}

fn surfaceAt(hit: Hit, direction: vec3f) -> SurfacePoint {
  let ib = instanceAt(hit.instance);
  let tb = hit.triangle * ${TRIANGLE_WORDS / 4}u;
  let ab = params.attributes + hit.triangle * ${ATTRIBUTE_WORDS / 4}u;
  let r0 = ${vec4f('ib', INSTANCE.toWorld[0])};
  let r1 = ${vec4f('ib', INSTANCE.toWorld[1])};
  let r2 = ${vec4f('ib', INSTANCE.toWorld[2])};
  let a = ${vec3f('tb', TRIANGLE.corners[0], 'triangles')};
  let b = ${vec3f('tb', TRIANGLE.corners[1], 'triangles')};
  let c = ${vec3f('tb', TRIANGLE.corners[2], 'triangles')};
  let p0 = vec3f(dot(r0.xyz, a) + r0.w, dot(r1.xyz, a) + r1.w, dot(r2.xyz, a) + r2.w);
  let e1 = vec3f(dot(r0.xyz, b) + r0.w, dot(r1.xyz, b) + r1.w, dot(r2.xyz, b) + r2.w) - p0;
  let e2 = vec3f(dot(r0.xyz, c) + r0.w, dot(r1.xyz, c) + r1.w, dot(r2.xyz, c) + r2.w) - p0;
  let face = cross(e1, e2);
  let front = dot(face, direction) < 0.0;
  let ng = normalize(face) * select(-1.0, 1.0, front);
  let nLocal = ${vec3f('ab', ATTRIBUTE.normals[0])} * (1.0 - hit.u - hit.v) + ${vec3f('ab', ATTRIBUTE.normals[1])} * hit.u + ${vec3f('ab', ATTRIBUTE.normals[2])} * hit.v;
  // To world space by the transpose of world-to-object
  var ns = normalize(${vec4f('ib', INSTANCE.toObject[0])}.xyz * nLocal.x + ${vec4f('ib', INSTANCE.toObject[1])}.xyz * nLocal.y + ${vec4f('ib', INSTANCE.toObject[2])}.xyz * nLocal.z);
  let material = materialAt(ib, hit.triangle);
  var turned = false;
  if (${has(FEATURE_SIDES)}) { turned = ${f32('material', MATERIAL.side)} != 0.0 && dot(ns, face) < 0.0; }
  if (dot(ns, ng) < 0.0) { ns = -ns; }
  let unbent = ns;
  var metallic = ${f32('material', MATERIAL.metallic)};
  var roughness = ${f32('material', MATERIAL.roughness)};
  if (${has(FEATURE_MAPS)}) {
    // The numbers + 1 of the normal and the metallic-roughness texture
    let maps = bitcast<vec4u>(${vec4f('material', MATERIAL.normalTexture)}).xy;
    if (maps.x != 0u || maps.y != 0u) {
      if (maps.y != 0u) {
        let sampled = sampleTexture(maps.y - 1u, uvFor(maps.y - 1u, hit.triangle, hit.u, hit.v), true);
        roughness *= sampled.g;
        // (but for a texture of roughness alone)
        var alone = false;
        if (${has(FEATURE_LAYER_MAPS)}) { alone = ${u32('material', MATERIAL.roughnessAlone)} != 0u; }
        if (!alone) { metallic *= sampled.b; }
      }
      if (maps.x != 0u) { ns = normalMapped(maps.x - 1u, ${f32('material', MATERIAL.normalScale)}, ns, e1, e2, hit); }
    }
  }
  var coatNormal = vec3f(0.0);
  if (${has(FEATURE_COAT_NORMAL)}) {
    coatNormal = unbent;
    let coatMap = ${u32('material', MATERIAL.clearcoatNormalTexture)};
    if (coatMap != 0u) { coatNormal = normalMapped(coatMap - 1u, ${f32('material', MATERIAL.clearcoatNormalScale)}, unbent, e1, e2, hit); }
  }
  if (${has(FEATURE_LAYER_MAPS)}) {
    let own = ${u32('material', MATERIAL.metallicTexture)};
    if (own != 0u) { metallic *= sampleTexture(own - 1u, uvFor(own - 1u, hit.triangle, hit.u, hit.v), true).b; }
  }
  var along = vec3f(0.0);
  if (${has(FEATURE_ANISOTROPY)}) {
    if (${f32('material', MATERIAL.anisotropy)} > 0.0) {
      let last = ${vec4f('ab', ATTRIBUTE.uvs[3])};
      let uv0 = vec2f(${f32('ab', ATTRIBUTE.uvs[0])}, ${f32('ab', ATTRIBUTE.uvs[1])});
      along = e1 * (last.z - uv0.y) - e2 * (last.x - uv0.y);
    }
  }
  return SurfacePoint(ng, ns, front, material, baseColorAt(material, hit.triangle, hit.u, hit.v).rgb, metallic, roughness, emissionAt(material, hit.triangle, hit.u, hit.v), along, coatNormal, hit.triangle, vec2f(hit.u, hit.v), turned);
}

// A normal texture's normal at a hit, the texture's x and y scaled: in the frame of the texture on the triangle
// (edges e1, e2), along u and up the image (against v), both made square to n; n where the triangle has no such frame
fn normalMapped(texture: u32, scale: f32, n: vec3f, e1: vec3f, e2: vec3f, hit: Hit) -> vec3f {
  var d1: vec2f;
  var d2: vec2f;
  if (${has(FEATURE_UV2)}) {
    let corners = cornersFor(texture, hit.triangle);
    d1 = corners.b - corners.a;
    d2 = corners.c - corners.a;
  } else {
    let ab = params.attributes + hit.triangle * ${ATTRIBUTE_WORDS / 4}u;
    let last = ${vec4f('ab', ATTRIBUTE.uvs[3])};
    let uv0 = vec2f(${f32('ab', ATTRIBUTE.uvs[0])}, ${f32('ab', ATTRIBUTE.uvs[1])});
    d1 = vec2f(${f32('ab', ATTRIBUTE.uvs[2])}, last.x) - uv0;
    d2 = last.yz - uv0;
  }
  if (${has(FEATURE_UV_TRANSFORM)}) {
    // In the texture's own u and v: its transform turns and stretches the triangle's
    let rb = (tableWord(${HEADER.textures}u) + texture * ${TEXTURE_WORDS}u) >> 2u;
    let m = ${vec4f('rb', TEXTURE.transform)};
    let e = ${f32('rb', TEXTURE.transform + 4)};
    d1 = vec2f(m.x * d1.x + m.y * d1.y, m.w * d1.x + e * d1.y);
    d2 = vec2f(m.x * d2.x + m.y * d2.y, m.w * d2.x + e * d2.y);
  }
  let alongU = e1 * d2.y - e2 * d1.y;
  let alongV = e2 * d1.x - e1 * d2.x;
  let side = select(1.0, -1.0, d1.x * d2.y - d2.x * d1.y < 0.0);
  let t = alongU - n * dot(alongU, n);
  if (!(dot(t, t) > 0.0)) { return n; }
  let tangent = normalize(t) * side;
  let across = cross(n, tangent);
  let bitangent = across * select(1.0, -1.0, dot(across, alongV) * side > 0.0);
  let sampled = sampleTexture(texture, uvFor(texture, hit.triangle, hit.u, hit.v), true).xyz * 2.0 - 1.0;
  return normalize(tangent * (sampled.x * scale) + bitangent * (sampled.y * scale) + n * sampled.z);
}

// The nearest hit of the path's ray
fn nearest(path: Path, key: u32, index: u32) -> Hit {
  rayKey = hash32(key ^ hash32(index + scatterings(path.status) * 0x9e3779b9u)) & 0xfffffffcu;
  // A path that crossed a pane goes on beyond it, from where it came
  if (${has(FEATURE_PANES)} && leaving(path.instance) == PANE) { rayStart = bitcast<f32>(path.triangle) * 1.00001; }
  let hit = closest(path.origin, path.direction, INF, leaving(path.instance), path.triangle);
  rayStart = 0.0;
  return hit;
}
`;
