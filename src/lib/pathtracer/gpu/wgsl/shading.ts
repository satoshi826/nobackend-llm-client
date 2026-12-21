// A surface where a ray met it, in the world: the lobes of bsdf.ts in a frame around its normal
import { MATERIAL } from '../../layout.ts';
import { LEAST_ALPHA, FEATURE_ANISOTROPY, FEATURE_COAT, FEATURE_COAT_NORMAL, FEATURE_DIFFUSE_TRANSMISSION, FEATURE_IRIDESCENCE, FEATURE_LAYER_MAPS, FEATURE_METAL, FEATURE_NORMALS, FEATURE_SCATTER, FEATURE_SHEEN, FEATURE_SPECULAR, FEATURE_TINT, FEATURE_TRANSMISSION } from '../../prepare.ts';
import { MITSUBA, f32, has, u32, vec2f, vec3f, vec4f } from './storage.ts';

export const SHADING = /* wgsl */ `
// Two unit vectors that make a right-handed frame with the unit vector n (Duff et al. 2017)
struct Frame { tangent: vec3f, bitangent: vec3f }
fn frameOf(n: vec3f) -> Frame {
  let sgn = select(-1.0, 1.0, n.z >= 0.0);
  let fa = -1.0 / (sgn + n.z);
  let fb = n.x * n.y * fa;
  return Frame(vec3f(1.0 + sgn * n.x * n.x * fa, sgn * fb, -sgn * n.x), vec3f(fb, sgn + n.y * n.y * fa, -n.y));
}

// The vector with the coordinates 'local' in that frame around n
fn around(n: vec3f, local: vec3f) -> vec3f {
  let frame = frameOf(n);
  return frame.tangent * local.x + frame.bitangent * local.y + n * local.z;
}

// A surface point for a ray that arrived along a direction: the surface as the lobes take it, its frame (tangent,
// bitangent, ns), the triangle's own normal (ng) and the direction back along the ray in that frame (wo). bent: a
// direction on the other side of the true surface counts as its mirror image. ok: false where the ray came from under
// the surface; then only ng is set.
struct Shading {
  ok: bool,
  surface: Surface,
  tangent: vec3f,
  bitangent: vec3f,
  ns: vec3f,
  ng: vec3f,
  wo: vec3f,
  bent: bool,
}

// The shading of a point a ray hit (sp) with its glass (glassOf), its index of refraction and whether it is a thin wall
fn shadingAt(sp: SurfacePoint, glass: vec4f, ior: f32, thin: bool, direction: vec3f) -> Shading {
  let ng = sp.ng;
  var ns = sp.ns;
  // Where the shading normal is not the triangle's own it may face away from where the path came, or send the path
  // under the true surface. Ending the path there darkens bumpy and smooth surfaces. Instead the normal that faces
  // away is mirrored in the true surface, and so is a direction that goes under it: no light is lost.
  let bent = ${has(FEATURE_NORMALS)} && !${MITSUBA};
  if (bent && !(dot(-direction, ns) > 0.0)) { ns = ng * (2.0 * dot(ns, ng)) - ns; }
  let frame = frameOf(ns);
  var tangent = frame.tangent;
  var bitangent = frame.bitangent;
  let alpha = max(sp.roughness * sp.roughness, ${LEAST_ALPHA});
  var alphaX = alpha;
  // The roughness the tables are read at: with two alphas, the one whose alpha squared is the mean of their squares
  var rough = sqrt(alpha);
  if (${has(FEATURE_ANISOTROPY)}) {
    var strength = ${f32('sp.material', MATERIAL.anisotropy)};
    var angle = ${f32('sp.material', MATERIAL.anisotropyRotation)};
    if (${has(FEATURE_LAYER_MAPS)}) {
      let texture = ${u32('sp.material', MATERIAL.anisotropyTexture)};
      if (texture != 0u) {
        let sampled = layerAt(texture, sp, true).rgb;
        strength *= sampled.b;
        angle += atan2(sampled.g * 2.0 - 1.0, sampled.r * 2.0 - 1.0);
      }
    }
    let t = sp.along - ns * dot(sp.along, ns);
    if (strength > 0.0 && dot(t, t) > 0.0) {
      // The frame's x along the direction the facets are rougher in: the texture's u turned by the material's angle
      let u = normalize(t);
      tangent = u * cos(angle) + cross(ns, u) * sin(angle);
      bitangent = cross(ns, tangent);
      alphaX = mix(alpha, 1.0, strength * strength);
      rough = sqrt(sqrt(0.5 * (alphaX * alphaX + alpha * alpha)));
    }
  }
  let wo = vec3f(dot(-direction, tangent), dot(-direction, bitangent), dot(-direction, ns));
  if (!(wo.z > 0.0)) {
    var under: Shading;
    under.ng = ng;
    return under;
  }
  // once, edge and mean
  var albedo = vec3f(1.0, 0.0, 1.0);
  if (${has(FEATURE_SPECULAR | FEATURE_METAL | FEATURE_TRANSMISSION)}) { albedo = entriesAt(wo.z, rough).xyw; }
  let inside = !thin && !sp.front;
  var through = albedo.x;
  if (${has(FEATURE_TRANSMISSION)} && glass.w > 0.0) {
    if (thin) { through = albedoAt(wo.z, sqrt(thinAlpha(alpha, ior))).x; } else { through = glassAt(wo.z, rough, ior, inside); }
  }
  var specular = ${f32('sp.material', MATERIAL.specular)};
  var tint = vec3f(1.0);
  // The numbers + 1 of the layers' textures
  var coatMaps = vec4u(0u);
  var layerMaps = vec4u(0u);
  if (${has(FEATURE_LAYER_MAPS)}) {
    coatMaps = bitcast<vec4u>(${vec4f('sp.material', MATERIAL.clearcoatTexture)});
    layerMaps = bitcast<vec4u>(${vec4f('sp.material', MATERIAL.specularTexture)});
    if (layerMaps.x != 0u) { specular *= layerAt(layerMaps.x, sp, true).a; }
    if (layerMaps.y != 0u) { tint = layerAt(layerMaps.y, sp, false).rgb; }
  }
  var f0 = vec3f(0.04 * specular);
  if (${has(FEATURE_TINT)}) {
    let head = (${f32('sp.material', MATERIAL.ior)} - 1.0) / (${f32('sp.material', MATERIAL.ior)} + 1.0);
    f0 = min(${vec3f('sp.material', MATERIAL.specularColor)} * tint * (head * head), vec3f(1.0)) * specular;
  }
  var coat = vec4f(0.0, 1.0, 1.0, 0.0);
  var coatNormal = vec3f(0.0, 0.0, 1.0);
  if (${has(FEATURE_COAT)}) {
    var strength = ${f32('sp.material', MATERIAL.clearcoat)};
    var rough = ${f32('sp.material', MATERIAL.clearcoatRoughness)};
    if (coatMaps.x != 0u) { strength *= layerAt(coatMaps.x, sp, true).r; }
    if (coatMaps.y != 0u) { rough *= layerAt(coatMaps.y, sp, true).g; }
    let coatAlpha = max(rough * rough, ${LEAST_ALPHA});
    var coatCos = wo.z;
    if (${has(FEATURE_COAT_NORMAL)}) {
      // The coat's own normal in the frame, mirrored in the true surface as ns is where it faces away; no coat
      // where it still does
      var n = sp.coatNormal;
      if (!${MITSUBA} && !(dot(-direction, n) > 0.0)) { n = ng * (2.0 * dot(n, ng)) - n; }
      coatNormal = vec3f(dot(n, tangent), dot(n, bitangent), dot(n, ns));
      coatCos = dot(wo, coatNormal);
      if (!(coatCos > 0.0)) {
        strength = 0.0;
        coatCos = 1.0;
      }
    }
    coat = vec4f(strength, coatAlpha, albedoAt(coatCos, sqrt(coatAlpha)));
  }
  var mirror = sp.base;
  var glassFilm = vec4f(0.0);
  if (${has(FEATURE_IRIDESCENCE)}) {
    var film = ${vec2f('sp.material', MATERIAL.iridescence)};
    if (layerMaps.w != 0u) { film.x *= layerAt(layerMaps.w, sp, true).r; }
    if (film.x > 0.0) {
      var thickness = ${f32('sp.material', MATERIAL.iridescenceThickness)};
      if (${has(FEATURE_LAYER_MAPS)}) {
        let texture = ${u32('sp.material', MATERIAL.iridescenceThicknessTexture)};
        if (texture != 0u) { thickness = mix(${f32('sp.material', MATERIAL.iridescenceThicknessMinimum)}, thickness, layerAt(texture, sp, true).g); }
      }
      if (sp.metallic < 1.0) { f0 = mix(f0, filmF0(wo.z, f0, film.y, thickness), film.x); }
      if (sp.metallic > 0.0) { mirror = mix(mirror, filmF0(wo.z, mirror, film.y, thickness), film.x); }
      // Over glass, seen from outside: what the glass reflects head-on, made over by the film
      if (${has(FEATURE_TRANSMISSION)} && glass.w > 0.0 && sp.metallic < 1.0 && !inside) {
        let head = (ior - 1.0) / (ior + 1.0);
        glassFilm = vec4f(filmF0(wo.z, vec3f(head * head), film.y, thickness), film.x);
      }
    }
  }
  var sheen = vec4f(0.0);
  var sheenAlbedo = 0.0;
  if (${has(FEATURE_SHEEN)}) {
    sheen = vec4f(${vec3f('sp.material', MATERIAL.sheenColor)}, ${f32('sp.material', MATERIAL.sheenRoughness)});
    if (coatMaps.z != 0u) { sheen = vec4f(sheen.rgb * layerAt(coatMaps.z, sp, false).rgb, sheen.w); }
    if (coatMaps.w != 0u) { sheen.w *= layerAt(coatMaps.w, sp, true).a; }
    sheenAlbedo = entriesAt(wo.z, max(sheen.w, 0.07)).z;
  }
  var reflects = sp.base;
  var crosses = vec3f(0.0);
  if (${has(FEATURE_DIFFUSE_TRANSMISSION)}) {
    // The share of the diffuse part that leaves on the far side, and its colour
    var share = ${f32('sp.material', MATERIAL.diffuseTransmission)};
    var colour = ${vec3f('sp.material', MATERIAL.diffuseTransmissionColor)};
    let maps = bitcast<vec4u>(${vec4f('sp.material', MATERIAL.diffuseTransmissionTexture)});
    if (maps.x != 0u) { share *= layerAt(maps.x, sp, true).a; }
    if (maps.y != 0u) { colour *= layerAt(maps.y, sp, false).rgb; }
    reflects = sp.base * (1.0 - share);
    crosses = colour * share;
  }
  var transmission = glass.w;
  if (${has(FEATURE_SCATTER)}) {
    let medium = ${vec4f('sp.material', MATERIAL.scatterColor)};
    if (thin && glass.w > 0.0 && medium.w > 0.0) {
      // A thin wall that scatters: the share 'strength' of its glass sends light on as the diffuse part does, in the
      // colour after many scatterings, the share (1 + g) / 2 of it to the far side
      var strength = medium.w;
      var colour = medium.xyz;
      let maps = bitcast<vec4u>(${vec4f('sp.material', MATERIAL.diffuseTransmissionTexture)});
      if (maps.z != 0u) { colour *= layerAt(maps.z, sp, false).rgb; }
      if (maps.w != 0u) { strength *= layerAt(maps.w, sp, true).a; }
      let g = ${f32('sp.material', MATERIAL.scatterAnisotropy)};
      let moved = glass.w * strength;
      transmission = glass.w - moved;
      // What the diffuse part had, and what it gets, over all it has now
      let opaque = 1.0 - transmission;
      if (opaque > 0.0) {
        reflects = (reflects * (1.0 - glass.w) + colour * (moved * 0.5 * (1.0 - g))) / opaque;
        crosses = (crosses * (1.0 - glass.w) + colour * (moved * 0.5 * (1.0 + g))) / opaque;
      }
    }
  }
  return Shading(true, Surface(sp.base, sp.metallic, alpha, specular, f0, albedo.x, albedo.y, transmission, select(ior, 1.0 / ior, inside), thin, through, coat.x, coat.y, coat.z, coat.w, coatNormal, sheen, sheenAlbedo, mirror, glassFilm, alphaX, albedo.z, reflects, crosses), tangent, bitangent, ns, ng, wo, bent);
}

// The way a path goes on from a surface, drawn by three numbers: in the world and in the surface's frame, and what
// the surface sends that way with the way's density (0: the path ends). crossing: whether it may cross the surface.
struct Onward {
  wi: vec3f,
  local: vec3f,
  bsdf: Bsdf,
}
fn onward(a: ptr<function, Shading>, uLobe: f32, u1: f32, u2: f32, crossing: bool) -> Onward {
  var none: Onward;
  let local = sampleBsdf((*a).surface, (*a).wo, uLobe, u1, u2);
  if (local.z == 0.0 || (!crossing && local.z < 0.0)) { return none; }
  var wi = (*a).tangent * local.x + (*a).bitangent * local.y + (*a).ns * local.z;
  // A reflected direction leaves above the true surface, one through glass below it
  let above = dot(wi, (*a).ng);
  if (!(above * local.z > 0.0)) {
    if (!((*a).bent && above != 0.0)) { return none; }
    wi -= (*a).ng * (2.0 * above);
  }
  let bsdf = scatter(a, wi);
  if (!(bsdf.pdf > 0.0)) { return none; }
  return Onward(wi, local, bsdf);
}

// What the surface sends towards wo of the light from wi (in world space), and the density of wi. A direction counts
// where it leaves on wi's side of the true surface; with 'bent', the direction on the other side that is mirrored to
// wi counts too. The shading comes by pointer: passed by value it is copied at every call, which took 3 to 8% of a
// sample's time in the scenes with lights without a size or with caustics (scoreboard.md, "Tried and not kept").
fn scatter(a: ptr<function, Shading>, wi: vec3f) -> Bsdf {
  let side = dot(wi, (*a).ng);
  let local = vec3f(dot(wi, (*a).tangent), dot(wi, (*a).bitangent), dot(wi, (*a).ns));
  var bsdf = Bsdf(vec3f(0.0), 0.0);
  if (local.z * side > 0.0) { bsdf = evalBsdf((*a).surface, (*a).wo, local); }
  if (${has(FEATURE_NORMALS)} && (*a).bent) {
    let across = wi - (*a).ng * (2.0 * side);
    let other = vec3f(dot(across, (*a).tangent), dot(across, (*a).bitangent), dot(across, (*a).ns));
    if (other.z * side > 0.0) {
      let mirrored = evalBsdf((*a).surface, (*a).wo, other);
      bsdf = Bsdf(bsdf.value + mirrored.value, bsdf.pdf + mirrored.pdf);
    }
  }
  return bsdf;
}
`;
