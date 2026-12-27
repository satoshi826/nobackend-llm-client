// A surface where a ray met it, in the world: the lobes of bsdf.ts in a frame around its normal (gpu/wgsl/shading.ts)
import { MATERIAL } from '../../layout.ts';
import { LEAST_ALPHA, FEATURE_ANISOTROPY, FEATURE_COAT, FEATURE_COAT_NORMAL, FEATURE_DIFFUSE_TRANSMISSION, FEATURE_IRIDESCENCE, FEATURE_LAYER_MAPS, FEATURE_METAL, FEATURE_NORMALS, FEATURE_SCATTER, FEATURE_SHEEN, FEATURE_SPECULAR, FEATURE_TINT, FEATURE_TRANSMISSION } from '../../prepare.ts';
import { f32, has, u32, vec2f, vec3f, vec4f, vec4u } from './storage.ts';

export const SHADING = /* glsl */ `
// Two unit vectors that make a right-handed frame with the unit vector n (Duff et al. 2017)
struct Frame { vec3 tangent; vec3 bitangent; };
Frame frameOf(vec3 n) {
  float sgn = (n.z >= 0.0 ? 1.0 : -1.0);
  float fa = -1.0 / (sgn + n.z);
  float fb = n.x * n.y * fa;
  return Frame(vec3(1.0 + sgn * n.x * n.x * fa, sgn * fb, -sgn * n.x), vec3(fb, sgn + n.y * n.y * fa, -n.y));
}

// The vector with the coordinates 'local' in that frame around n
vec3 around(vec3 n, vec3 local) {
  Frame frame = frameOf(n);
  return frame.tangent * local.x + frame.bitangent * local.y + n * local.z;
}

// A surface point for a ray that arrived along a direction: the surface as the lobes take it, its frame (tangent,
// bitangent, ns), the triangle's own normal (ng) and the direction back along the ray in that frame (wo). bent: a
// direction on the other side of the true surface counts as its mirror image. ok: false where the ray came from under
// the surface; then only ng is set.
struct Shading {
  bool ok;
  Surface surface;
  vec3 tangent;
  vec3 bitangent;
  vec3 ns;
  vec3 ng;
  vec3 wo;
  bool bent;
};

Bsdf scatter(inout Shading a, vec3 wi);

// The shading of a point a ray hit (sp) with its glass (glassOf), its index of refraction and whether it is a thin wall
Shading shadingAt(SurfacePoint sp, vec4 glass, float ior, bool thin, vec3 direction) {
  vec3 ng = sp.ng;
  vec3 ns = sp.ns;
  // Where the shading normal is not the triangle's own it may face away from where the path came, or send the path
  // under the true surface. Ending the path there darkens bumpy and smooth surfaces. Instead the normal that faces
  // away is mirrored in the true surface, and so is a direction that goes under it: no light is lost.
  bool bent = ${has(FEATURE_NORMALS)};
  if (bent && !(dot(-direction, ns) > 0.0)) { ns = ng * (2.0 * dot(ns, ng)) - ns; }
  Frame frame = frameOf(ns);
  vec3 tangent = frame.tangent;
  vec3 bitangent = frame.bitangent;
  float alpha = max(sp.roughness * sp.roughness, ${LEAST_ALPHA});
  float alphaX = alpha;
  // The roughness the tables are read at: with two alphas, the one whose alpha squared is the mean of their squares
  float rough = sqrt(alpha);
  if (${has(FEATURE_ANISOTROPY)}) {
    float strength = ${f32('sp.material', MATERIAL.anisotropy)};
    float angle = ${f32('sp.material', MATERIAL.anisotropyRotation)};
    if (${has(FEATURE_LAYER_MAPS)}) {
      uint map = ${u32('sp.material', MATERIAL.anisotropyTexture)};
      if (map != 0u) {
        vec3 sampled = layerAt(map, sp, true).rgb;
        strength *= sampled.b;
        angle += atan(sampled.g * 2.0 - 1.0, sampled.r * 2.0 - 1.0);
      }
    }
    vec3 t = sp.along - ns * dot(sp.along, ns);
    if (strength > 0.0 && dot(t, t) > 0.0) {
      // The frame's x along the direction the facets are rougher in: the texture's u turned by the material's angle
      vec3 u = normalize(t);
      tangent = u * cos(angle) + cross(ns, u) * sin(angle);
      bitangent = cross(ns, tangent);
      alphaX = mix(alpha, 1.0, strength * strength);
      rough = sqrt(sqrt(0.5 * (alphaX * alphaX + alpha * alpha)));
    }
  }
  vec3 wo = vec3(dot(-direction, tangent), dot(-direction, bitangent), dot(-direction, ns));
  if (!(wo.z > 0.0)) {
    Shading under;
    under.ok = false;
    under.ng = ng;
    return under;
  }
  // once, edge and mean
  vec3 albedo = vec3(1.0, 0.0, 1.0);
  if (${has(FEATURE_SPECULAR | FEATURE_METAL | FEATURE_TRANSMISSION)}) { albedo = entriesAt(wo.z, rough).xyw; }
  bool inside = !thin && !sp.front;
  float through = albedo.x;
  if (${has(FEATURE_TRANSMISSION)} && glass.w > 0.0) {
    if (thin) { through = albedoAt(wo.z, sqrt(thinAlpha(alpha, ior))).x; } else { through = glassAt(wo.z, rough, ior, inside); }
  }
  float specular = ${f32('sp.material', MATERIAL.specular)};
  vec3 tint = vec3(1.0);
  // The numbers + 1 of the layers' textures
  uvec4 coatMaps = uvec4(0u);
  uvec4 layerMaps = uvec4(0u);
  if (${has(FEATURE_LAYER_MAPS)}) {
    coatMaps = ${vec4u('sp.material', MATERIAL.clearcoatTexture)};
    layerMaps = ${vec4u('sp.material', MATERIAL.specularTexture)};
    if (layerMaps.x != 0u) { specular *= layerAt(layerMaps.x, sp, true).a; }
    if (layerMaps.y != 0u) { tint = layerAt(layerMaps.y, sp, false).rgb; }
  }
  vec3 f0 = vec3(0.04 * specular);
  if (${has(FEATURE_TINT)}) {
    float head = (${f32('sp.material', MATERIAL.ior)} - 1.0) / (${f32('sp.material', MATERIAL.ior)} + 1.0);
    f0 = min(${vec3f('sp.material', MATERIAL.specularColor)} * tint * (head * head), vec3(1.0)) * specular;
  }
  vec4 coat = vec4(0.0, 1.0, 1.0, 0.0);
  vec3 coatNormal = vec3(0.0, 0.0, 1.0);
  if (${has(FEATURE_COAT)}) {
    float strength = ${f32('sp.material', MATERIAL.clearcoat)};
    float rough = ${f32('sp.material', MATERIAL.clearcoatRoughness)};
    if (coatMaps.x != 0u) { strength *= layerAt(coatMaps.x, sp, true).r; }
    if (coatMaps.y != 0u) { rough *= layerAt(coatMaps.y, sp, true).g; }
    float coatAlpha = max(rough * rough, ${LEAST_ALPHA});
    float coatCos = wo.z;
    if (${has(FEATURE_COAT_NORMAL)}) {
      // The coat's own normal in the frame, mirrored in the true surface as ns is where it faces away; no coat
      // where it still does
      vec3 n = sp.coatNormal;
      if (!(dot(-direction, n) > 0.0)) { n = ng * (2.0 * dot(n, ng)) - n; }
      coatNormal = vec3(dot(n, tangent), dot(n, bitangent), dot(n, ns));
      coatCos = dot(wo, coatNormal);
      if (!(coatCos > 0.0)) {
        strength = 0.0;
        coatCos = 1.0;
      }
    }
    coat = vec4(strength, coatAlpha, albedoAt(coatCos, sqrt(coatAlpha)));
  }
  vec3 mirror = sp.base;
  vec4 glassFilm = vec4(0.0);
  if (${has(FEATURE_IRIDESCENCE)}) {
    vec2 film = ${vec2f('sp.material', MATERIAL.iridescence)};
    if (layerMaps.w != 0u) { film.x *= layerAt(layerMaps.w, sp, true).r; }
    if (film.x > 0.0) {
      float thickness = ${f32('sp.material', MATERIAL.iridescenceThickness)};
      if (${has(FEATURE_LAYER_MAPS)}) {
        uint map = ${u32('sp.material', MATERIAL.iridescenceThicknessTexture)};
        if (map != 0u) { thickness = mix(${f32('sp.material', MATERIAL.iridescenceThicknessMinimum)}, thickness, layerAt(map, sp, true).g); }
      }
      if (sp.metallic < 1.0) { f0 = mix(f0, filmF0(wo.z, f0, film.y, thickness), film.x); }
      if (sp.metallic > 0.0) { mirror = mix(mirror, filmF0(wo.z, mirror, film.y, thickness), film.x); }
      // Over glass, seen from outside: what the glass reflects head-on, made over by the film
      if (${has(FEATURE_TRANSMISSION)} && glass.w > 0.0 && sp.metallic < 1.0 && !inside) {
        float head = (ior - 1.0) / (ior + 1.0);
        glassFilm = vec4(filmF0(wo.z, vec3(head * head), film.y, thickness), film.x);
      }
    }
  }
  vec4 sheen = vec4(0.0);
  float sheenAlbedo = 0.0;
  if (${has(FEATURE_SHEEN)}) {
    sheen = vec4(${vec3f('sp.material', MATERIAL.sheenColor)}, ${f32('sp.material', MATERIAL.sheenRoughness)});
    if (coatMaps.z != 0u) { sheen = vec4(sheen.rgb * layerAt(coatMaps.z, sp, false).rgb, sheen.w); }
    if (coatMaps.w != 0u) { sheen.w *= layerAt(coatMaps.w, sp, true).a; }
    sheenAlbedo = entriesAt(wo.z, max(sheen.w, 0.07)).z;
  }
  vec3 reflects = sp.base;
  vec3 crosses = vec3(0.0);
  if (${has(FEATURE_DIFFUSE_TRANSMISSION)}) {
    // The share of the diffuse part that leaves on the far side, and its colour
    float share = ${f32('sp.material', MATERIAL.diffuseTransmission)};
    vec3 colour = ${vec3f('sp.material', MATERIAL.diffuseTransmissionColor)};
    uvec4 maps = ${vec4u('sp.material', MATERIAL.diffuseTransmissionTexture)};
    if (maps.x != 0u) { share *= layerAt(maps.x, sp, true).a; }
    if (maps.y != 0u) { colour *= layerAt(maps.y, sp, false).rgb; }
    reflects = sp.base * (1.0 - share);
    crosses = colour * share;
  }
  float transmission = glass.w;
  if (${has(FEATURE_SCATTER)}) {
    vec4 medium = ${vec4f('sp.material', MATERIAL.scatterColor)};
    if (thin && glass.w > 0.0 && medium.w > 0.0) {
      // A thin wall that scatters: the share 'strength' of its glass sends light on as the diffuse part does, in the
      // colour after many scatterings, the share (1 + g) / 2 of it to the far side
      float strength = medium.w;
      vec3 colour = medium.xyz;
      uvec4 maps = ${vec4u('sp.material', MATERIAL.diffuseTransmissionTexture)};
      if (maps.z != 0u) { colour *= layerAt(maps.z, sp, false).rgb; }
      if (maps.w != 0u) { strength *= layerAt(maps.w, sp, true).a; }
      float g = ${f32('sp.material', MATERIAL.scatterAnisotropy)};
      float moved = glass.w * strength;
      transmission = glass.w - moved;
      // What the diffuse part had, and what it gets, over all it has now
      float opaque = 1.0 - transmission;
      if (opaque > 0.0) {
        reflects = (reflects * (1.0 - glass.w) + colour * (moved * 0.5 * (1.0 - g))) / opaque;
        crosses = (crosses * (1.0 - glass.w) + colour * (moved * 0.5 * (1.0 + g))) / opaque;
      }
    }
  }
  return Shading(true, Surface(sp.base, sp.metallic, alpha, specular, f0, albedo.x, albedo.y, transmission, (inside ? 1.0 / ior : ior), thin, through, coat.x, coat.y, coat.z, coat.w, coatNormal, sheen, sheenAlbedo, mirror, glassFilm, alphaX, albedo.z, reflects, crosses), tangent, bitangent, ns, ng, wo, bent);
}

// The way a path goes on from a surface, drawn by three numbers: in the world and in the surface's frame, and what
// the surface sends that way with the way's density (0: the path ends). crossing: whether it may cross the surface.
struct Onward {
  vec3 wi;
  vec3 local;
  Bsdf bsdf;
};
Onward onward(inout Shading a, float uLobe, float u1, float u2, bool crossing) {
  Onward none = Onward(vec3(0.0), vec3(0.0), Bsdf(vec3(0.0), 0.0));
  vec3 local = sampleBsdf(a.surface, a.wo, uLobe, u1, u2);
  if (local.z == 0.0 || (!crossing && local.z < 0.0)) { return none; }
  vec3 wi = a.tangent * local.x + a.bitangent * local.y + a.ns * local.z;
  // A reflected direction leaves above the true surface, one through glass below it
  float above = dot(wi, a.ng);
  if (!(above * local.z > 0.0)) {
    if (!(a.bent && above != 0.0)) { return none; }
    wi -= a.ng * (2.0 * above);
  }
  Bsdf bsdf = scatter(a, wi);
  if (!(bsdf.pdf > 0.0)) { return none; }
  return Onward(wi, local, bsdf);
}

// What the surface sends towards wo of the light from wi (in world space), and the density of wi. A direction counts
// where it leaves on wi's side of the true surface; with 'bent', the direction on the other side that is mirrored to
// wi counts too. The shading is inout where the WGSL has a pointer (there, passed by value, it is copied at every
// call, which took 3 to 8% of a sample's time in some scenes); nothing here changes it.
Bsdf scatter(inout Shading a, vec3 wi) {
  float side = dot(wi, a.ng);
  vec3 local = vec3(dot(wi, a.tangent), dot(wi, a.bitangent), dot(wi, a.ns));
  Bsdf bsdf = Bsdf(vec3(0.0), 0.0);
  if (local.z * side > 0.0) { bsdf = evalBsdf(a.surface, a.wo, local); }
  if (${has(FEATURE_NORMALS)} && a.bent) {
    vec3 across = wi - a.ng * (2.0 * side);
    vec3 other = vec3(dot(across, a.tangent), dot(across, a.bitangent), dot(across, a.ns));
    if (other.z * side > 0.0) {
      Bsdf mirrored = evalBsdf(a.surface, a.wo, other);
      bsdf = Bsdf(bsdf.value + mirrored.value, bsdf.pdf + mirrored.pdf);
    }
  }
  return bsdf;
}
`;
