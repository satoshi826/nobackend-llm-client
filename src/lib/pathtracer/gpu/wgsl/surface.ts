// The point a ray hit, as shading takes it
import { ATTRIBUTE_WORDS, FEATURE_ANISOTROPY, FEATURE_COAT_NORMAL, FEATURE_LAYER_MAPS, FEATURE_MAPS, FEATURE_PANES, FEATURE_UV2, FEATURE_UV_TRANSFORM, TEXTURE_WORDS, TRIANGLE_WORDS } from '../../prepare.ts';
import { has } from './storage.ts';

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
}

// One of the textures of a material's layers (its number + 1) at a surface point
fn layerAt(texture: u32, sp: SurfacePoint, numbers: bool) -> vec4f {
  return sampleTexture(texture - 1u, uvFor(texture - 1u, sp.triangle, sp.on.x, sp.on.y), numbers);
}

// What a point's material has of glass: what it takes from light for each unit of length, and its transmission
fn glassOf(sp: SurfacePoint) -> vec4f {
  var glass = tables[sp.material + 4u];
  if (${has(FEATURE_LAYER_MAPS)}) {
    let texture = bitcast<u32>(tables[sp.material + 11u].z);
    if (texture != 0u) { glass.w *= layerAt(texture, sp, true).r; }
  }
  return glass;
}

fn surfaceAt(hit: Hit, direction: vec3f) -> SurfacePoint {
  let ib = instanceAt(hit.instance);
  let tb = hit.triangle * ${TRIANGLE_WORDS / 4}u;
  let ab = hit.triangle * ${ATTRIBUTE_WORDS / 4}u;
  let r0 = tables[ib + 3u];
  let r1 = tables[ib + 4u];
  let r2 = tables[ib + 5u];
  let a = triangles[tb].xyz;
  let b = triangles[tb + 1u].xyz;
  let c = triangles[tb + 2u].xyz;
  let p0 = vec3f(dot(r0.xyz, a) + r0.w, dot(r1.xyz, a) + r1.w, dot(r2.xyz, a) + r2.w);
  let e1 = vec3f(dot(r0.xyz, b) + r0.w, dot(r1.xyz, b) + r1.w, dot(r2.xyz, b) + r2.w) - p0;
  let e2 = vec3f(dot(r0.xyz, c) + r0.w, dot(r1.xyz, c) + r1.w, dot(r2.xyz, c) + r2.w) - p0;
  let face = cross(e1, e2);
  let front = dot(face, direction) < 0.0;
  let ng = normalize(face) * select(-1.0, 1.0, front);
  let nLocal = attributes[ab].xyz * (1.0 - hit.u - hit.v) + attributes[ab + 1u].xyz * hit.u + attributes[ab + 2u].xyz * hit.v;
  // To world space by the transpose of world-to-object
  var ns = normalize(tables[ib].xyz * nLocal.x + tables[ib + 1u].xyz * nLocal.y + tables[ib + 2u].xyz * nLocal.z);
  if (dot(ns, ng) < 0.0) { ns = -ns; }
  let unbent = ns;
  let material = materialAt(ib, hit.triangle);
  var metallic = tables[material].w;
  var roughness = tables[material + 1u].w;
  if (${has(FEATURE_MAPS)}) {
    // The numbers + 1 of the normal and the metallic-roughness texture
    let maps = bitcast<vec4u>(tables[material + 3u]).xy;
    if (maps.x != 0u || maps.y != 0u) {
      if (maps.y != 0u) {
        let sampled = sampleTexture(maps.y - 1u, uvFor(maps.y - 1u, hit.triangle, hit.u, hit.v), true);
        roughness *= sampled.g;
        // (but for a texture of roughness alone)
        var alone = false;
        if (${has(FEATURE_LAYER_MAPS)}) { alone = bitcast<u32>(tables[material + 13u].x) != 0u; }
        if (!alone) { metallic *= sampled.b; }
      }
      if (maps.x != 0u) { ns = normalMapped(maps.x - 1u, tables[material + 3u].w, ns, e1, e2, hit); }
    }
  }
  var coatNormal = vec3f(0.0);
  if (${has(FEATURE_COAT_NORMAL)}) {
    coatNormal = unbent;
    let coatMap = bitcast<u32>(tables[material + 13u].y);
    if (coatMap != 0u) { coatNormal = normalMapped(coatMap - 1u, tables[material + 13u].z, unbent, e1, e2, hit); }
  }
  if (${has(FEATURE_LAYER_MAPS)}) {
    let own = bitcast<u32>(tables[material + 12u].w);
    if (own != 0u) { metallic *= sampleTexture(own - 1u, uvFor(own - 1u, hit.triangle, hit.u, hit.v), true).b; }
  }
  var along = vec3f(0.0);
  if (${has(FEATURE_ANISOTROPY)}) {
    if (tables[material + 9u].y > 0.0) {
      let last = attributes[ab + 3u];
      let uv0 = vec2f(attributes[ab].w, attributes[ab + 1u].w);
      along = e1 * (last.z - uv0.y) - e2 * (last.x - uv0.y);
    }
  }
  return SurfacePoint(ng, ns, front, material, baseColorAt(material, hit.triangle, hit.u, hit.v).rgb, metallic, roughness, emissionAt(material, hit.triangle, hit.u, hit.v), along, coatNormal, hit.triangle, vec2f(hit.u, hit.v));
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
    let ab = hit.triangle * ${ATTRIBUTE_WORDS / 4}u;
    let last = attributes[ab + 3u];
    let uv0 = vec2f(attributes[ab].w, attributes[ab + 1u].w);
    d1 = vec2f(attributes[ab + 2u].w, last.x) - uv0;
    d2 = last.yz - uv0;
  }
  if (${has(FEATURE_UV_TRANSFORM)}) {
    // In the texture's own u and v: its transform turns and stretches the triangle's
    let rb = (tableWord(12u) + texture * ${TEXTURE_WORDS}u) >> 2u;
    let m = tables[rb + 1u];
    let e = tables[rb + 2u].x;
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

// Takes the path one segment further. False when the path has ended (its radiance is then final).
// The nearest hit of the path's ray
fn nearest(path: Path, key: u32, index: u32) -> Hit {
  rayKey = hash32(key ^ hash32(index + (path.bounce & 0x7fu) * 0x9e3779b9u)) & 0xfffffffcu;
  // A path that crossed a pane goes on beyond it, from where it came
  if (${has(FEATURE_PANES)} && path.instance == PANE) { rayStart = bitcast<f32>(path.triangle) + tables[1].y; }
  let hit = closest(path.origin, path.direction, INF, path.instance, path.triangle);
  rayStart = 0.0;
  return hit;
}
`;
