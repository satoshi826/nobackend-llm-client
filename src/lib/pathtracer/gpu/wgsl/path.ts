// A path, one segment further
import { BALLS, EMITTER, FOG, HEADER, LIGHT_WORDS, MATERIAL, PUNCTUAL } from '../../layout.ts';
import { FEATURE_ANISOTROPY, FEATURE_AREA, FEATURE_BACKGROUND, FEATURE_CACHE, FEATURE_CAUSTICS, FEATURE_CAUSTIC_LAMPS, FEATURE_COAT, FEATURE_COAT_NORMAL, FEATURE_DIFFUSE_TRANSMISSION, FEATURE_DISPERSION, FEATURE_ENVIRONMENT, FEATURE_FOG, FEATURE_IRIDESCENCE, FEATURE_LAYER_MAPS, FEATURE_METAL, FEATURE_NORMALS, FEATURE_PANES, FEATURE_PUNCTUAL, FEATURE_SCATTER, FEATURE_SHEEN, FEATURE_SIDES, FEATURE_SPECULAR, FEATURE_TINT, FEATURE_TRANSMISSION } from '../../prepare.ts';
import { WAVELENGTHS } from '../../spectrum.ts';
import * as rng from '../../rng.ts';
import { MEDIUM_EVENTS } from './media.ts';
import { GATHERED, GATHERING } from './photons.ts';
import { f32, has, u32, vec2f, vec3f, vec4f } from './storage.ts';

/** The most surfaces a path scatters at (RenderOptions.maxBounces): its count has 7 bits of the path's state */
export const MAX_BOUNCES = 127;

/**
 * From a point a ray hit (sp, with its normals ns and ng, and its glass: glass, ior, thin) and the ray's direction:
 * the surface as the lobes take it (surface), its frame (tangent, bitangent, ns) and the direction back along the ray
 * in that frame (wo). Text, not a function: the path's kernel has it in place, and the light's kernel (LIGHT) in a
 * function of its own. `fail` is what to do where the ray came from under the surface.
 */
export const SHADING = (fail: string): string => /* wgsl */ `
  // Where the shading normal is not the triangle's own it may face away from where the path came, or send the path
  // under the true surface. Ending the path there darkens bumpy and smooth surfaces. Instead the normal that faces
  // away is mirrored in the true surface, and so is a direction that goes under it: no light is lost.
  let mitsuba = params.mitsuba != 0u;
  let bent = ${has(FEATURE_NORMALS)} && !mitsuba;
  if (bent && !(dot(-direction, ns) > 0.0)) { ns = ng * (2.0 * dot(ns, ng)) - ns; }
  // Two unit vectors that make a right-handed frame with ns (Duff et al. 2017)
  let sgn = select(-1.0, 1.0, ns.z >= 0.0);
  let fa = -1.0 / (sgn + ns.z);
  let fb = ns.x * ns.y * fa;
  var tangent = vec3f(1.0 + sgn * ns.x * ns.x * fa, sgn * fb, -sgn * ns.x);
  var bitangent = vec3f(fb, sgn + ns.y * ns.y * fa, -ns.y);
  let alpha = max(sp.roughness * sp.roughness, 1e-3);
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
  if (!(wo.z > 0.0)) { ${fail} }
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
    let coatAlpha = max(rough * rough, 1e-3);
    var coatCos = wo.z;
    if (${has(FEATURE_COAT_NORMAL)}) {
      // The coat's own normal in the frame, mirrored in the true surface as ns is where it faces away; no coat
      // where it still does
      var n = sp.coatNormal;
      if (!mitsuba && !(dot(-direction, n) > 0.0)) { n = ng * (2.0 * dot(n, ng)) - n; }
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
  let surface = Surface(sp.base, sp.metallic, alpha, specular, f0, albedo.x, albedo.y, mitsuba, transmission, select(ior, 1.0 / ior, inside), thin, through, coat.x, coat.y, coat.z, coat.w, coatNormal, sheen, sheenAlbedo, mirror, glassFilm, alphaX, albedo.z, reflects, crosses);
`;

export const PATH = /* wgsl */ `
// Takes the path over the surface its ray has hit. lamps: the ways to a light from there (lit() looks along them):
// to a point on a light, in the sky or on an emitting triangle, and to a light without a size.
fn advance(path: ptr<function, Path>, key: u32, index: u32, hit: Hit, lamps: ptr<function, array<Shadow, 2>>, kept: ptr<function, Kept>) -> bool {
  let origin = (*path).origin;
  let direction = (*path).direction;
  // This segment's ray, and after it (+ 1, 2, 3) the shadow rays from its end
  // The scatterings so far (7 bits, MAX_BOUNCES); above them the wavelength the path carries (bits 7 to 14: its row
  // of WAVELENGTHS + 1; 0 all; FEATURE_DISPERSION), and whether the path has only gone through glass since the camera
  // (bit 15, FEATURE_BACKGROUND). Above those, where the light's kernel works too (FEATURE_CAUSTICS): the density with which
  // the path saw its first surface and left it (eyeBits), and in the top bit whether the surface the path is leaving
  // is a link
  let bounce = (*path).bounce & 0x7fu;
  var share = ((*path).bounce >> 16u) & 0x7fffu;
  var link = false;
  let segmentKey = hash32(key ^ hash32(index + bounce * 0x9e3779b9u)) & 0xfffffffcu;
  // Fog: inside its box, and not inside solid glass, the path may scatter on the way at 'reach' instead of meeting
  // what it hit. It is free to go every way alike; what arrives there is looked for as at a surface.
  var reach = hit.t;
  var fogged = false;
  if (${has(FEATURE_FOG)}) {
    let f = tableWord(${HEADER.fog}u) >> 2u;
    let span = fogSpan(f, origin, direction);
    if (span.x < min(span.y, hit.t) && !insideGlass(hit, direction)) {
      let meet = span.x - log(1.0 - independent(hash32(key ^ 0x666f6721u), index, bounce)) / ${f32('f', FOG.density)};
      if (meet < min(span.y, hit.t)) {
        reach = meet;
        fogged = true;
      }
    }
  }
  // The rectangles of light the ray crosses before its hit, from the side they shine to: no surface, so the ray goes
  // on, and the camera's own ray does not see them. Weighed against finding the same point from the path's last
  // point, as a hit on an emitting triangle is.
  if (${has(FEATURE_AREA)} && (*path).lastPdf >= 0.0) {
    // Beyond a pane the path crossed: those before it were found then
    var start = 0.0;
    if (${has(FEATURE_PANES)} && (*path).instance == PANE) { start = bitcast<f32>((*path).triangle); }
    let first = (tableWord(${HEADER.lights}u) >> 2u) + (tableWord(${HEADER.lightCount}u) - 2u * tableWord(${HEADER.areaCount}u)) * ${LIGHT_WORDS / 4}u;
    for (var i = 0u; i < 2u * tableWord(${HEADER.areaCount}u); i++) {
      let lb = first + i * ${LIGHT_WORDS / 4}u;
      let e1 = ${vec3f('lb', EMITTER.edge1)};
      let e2 = ${vec3f('lb', EMITTER.edge2)};
      let pv = cross(direction, e2);
      let det = dot(e1, pv);
      if (!(det > 0.0)) { continue; }
      let s = origin - ${vec3f('lb', EMITTER.corner)};
      let u = dot(s, pv) / det;
      let q = cross(s, e1);
      let v = dot(direction, q) / det;
      let t = dot(e2, q) / det;
      if (!(u >= 0.0 && v >= 0.0 && u + v <= 1.0 && t > start && t < reach)) { continue; }
      let emission = ${vec3f('lb', EMITTER.emission)};
      let lightPdf = luminance(emission) * t * t / (${f32('', HEADER.totalPower)} * -dot(normalize(cross(e1, e2)), direction));
      var word = (*path).bounce;
      if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)} && sideAt < t) { word |= 0x7fff0000u; }
      let own = causticOwn(word, origin + direction * t, -direction, dot(normalize(cross(e1, e2)), direction), luminance(emission));
      (*path).radiance += (*path).throughput * emission * (own * powerHeuristic((*path).lastPdf, lightPdf));
    }
  }
  // A segment that passed a surface with one side: what the path finds from here on is its own alone
  if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)} && sideAt < reach) {
    (*path).bounce |= 0x7fff0000u;
    share = 0x7fffu;
  }
  lampOwns = vec2f(1.0);
  // The environment map, where the scene has one: a point on a light is looked for there with the chance skyShare
  var sky = 0u;
  var skyShare = 0.0;
  if (${has(FEATURE_ENVIRONMENT)}) {
    sky = tableWord(${HEADER.sky}u);
    skyShare = ${f32('', HEADER.skyChance)};
  }
  if (${has(FEATURE_FOG)} && fogged) {
    // The fog passes on its colour; it sends light every way alike (1 / 4π for each unit of solid angle), and it
    // takes this bounce's numbers, since no surface is met at it
    if (bounce >= params.maxBounces) { return false; }
    let pos = origin + direction * reach;
    let f = tableWord(${HEADER.fog}u) >> 2u;
    (*path).throughput *= ${vec3f('f', FOG.color)};
    let phase = 0.25 / PI;
    let dim = ${rng.DIM_BOUNCE}u + bounce * ${rng.DIMS_PER_BOUNCE}u;
    (*path).origin = pos;
    (*path).instance = NONE;
    (*path).triangle = NONE;
    var u = random(key, index, dim + ${rng.DIM_LIGHT}u);
    if (${has(FEATURE_ENVIRONMENT)} && u < skyShare) {
      let picked = skySample(sky, random(key, index, dim + ${rng.DIM_LIGHT_U}u), random(key, index, dim + ${rng.DIM_LIGHT_V}u));
      let lightPdf = picked.w * skyShare;
      if (picked.w > 0.0) {
        (*lamps)[0] = Shadow(fromSky(picked.xyz), INF, (*path).throughput * phase * ${vec3f('', HEADER.environment)} * skyRadiance(sky, picked.xyz) * (powerHeuristic(lightPdf, phase) / lightPdf), segmentKey + 1u);
      }
    } else if (tableWord(${HEADER.lightCount}u) > 0u) {
      if (${has(FEATURE_ENVIRONMENT)}) { u = (u - skyShare) / (1.0 - skyShare); }
      let lamp = lampPoint(u, random(key, index, dim + ${rng.DIM_LIGHT_U}u), random(key, index, dim + ${rng.DIM_LIGHT_V}u), pos);
      if (lamp.pdf > 0.0) {
        (*lamps)[0] = Shadow(lamp.wi, lamp.dist * (1.0 - 1e-4), (*path).throughput * phase * lamp.radiance * (powerHeuristic(lamp.pdf, phase) / lamp.pdf), segmentKey + 2u);
      }
    }
    if (${has(FEATURE_PUNCTUAL)}) {
      let picked = punctualPick(pos, random(key, index, dim + ${rng.DIM_LIGHT_V}u));
      if (picked.scale > 0.0) {
        var wi = picked.light.wi;
        var amount = picked.scale;
        if (picked.disc > 0.0) {
          // A sun with a size: a direction in its disc, weighed against finding it by the next direction (sunsSeen)
          wi = sunPoint(wi, picked.disc, random(key, index, dim + ${rng.DIM_LIGHT}u), random(key, index, dim + ${rng.DIM_LIGHT_U}u));
          amount *= 2.0 / (2.0 - picked.disc) * powerHeuristic(0.5 / (PI * picked.disc), phase);
        }
        (*lamps)[1] = Shadow(wi, picked.light.dist * (1.0 - 1e-4), (*path).throughput * phase * picked.light.irradiance * amount, segmentKey + 3u);
      }
    }
    let z = 1.0 - 2.0 * random(key, index, dim + ${rng.DIM_BSDF_U}u);
    let r = sqrt(max(0.0, 1.0 - z * z));
    let phi = 2.0 * PI * random(key, index, dim + ${rng.DIM_BSDF_V}u);
    (*path).direction = vec3f(r * cos(phi), r * sin(phi), z);
    (*path).lastPdf = phase;
    // A scattering: it counts against maxBounces; not a link, and no longer seeing the background. To the light's
    // kernel it is a rough surface: the camera's first sets the density its share is weighed against. The fog gathers
    // no photons, so a path that gathers them is from here on the eye's alone.
    var word = (bounce + 1u) | ((*path).bounce & 0x7f80u);
    if (${has(FEATURE_CAUSTICS)}) {
      if (share == ${GATHERING}u || share == ${GATHERED}u) { share = 0x7fffu; } else if (bounce == 0u && share != 0x7fffu) { share = eyeBits(pos, phase); }
      word |= share << 16u;
    }
    (*path).bounce = word;
    if (bounce + 1u >= params.rrStart) {
      let t = (*path).throughput;
      let survive = min(sqrt(max(max(t.x, t.y), t.z)), 0.95);
      if (!(random(key, index, dim + ${rng.DIM_ROULETTE}u) < survive)) { return false; }
      (*path).throughput = t / survive;
    }
    return true;
  }
  if (hit.instance == NONE) {
    var arriving = ${vec3f('', HEADER.environment)};
    // The camera's rays, and those that have only gone through glass since, see the background where there is one
    var backdrop = false;
    if (${has(FEATURE_BACKGROUND)}) { backdrop = tableWord(${HEADER.backdrop}u) != 0u && (bounce == 0u || ((*path).bounce & 0x8000u) != 0u); }
    if (backdrop) { arriving = backgroundAt(direction); }
    if (${has(FEATURE_ENVIRONMENT)} && sky != 0u) {
      let toSky = skyward(direction);
      if (!backdrop) { arriving *= skyRadiance(sky, toSky); }
      if ((*path).lastPdf >= 0.0) { arriving *= powerHeuristic((*path).lastPdf, skyPdf(sky, toSky) * skyShare); }
      if (${has(FEATURE_CAUSTICS)}) { arriving *= causticSkyOwn((*path).bounce, sky, origin, direction); }
    }
    (*path).radiance += (*path).throughput * arriving;
    if (${has(FEATURE_PUNCTUAL)}) { (*path).radiance += (*path).throughput * sunsSeen((*path).bounce, (*path).lastPdf, origin, direction); }
    return false;
  }
  let sp = surfaceAt(hit, direction);
  let ng = sp.ng;
  var ns = sp.ns;
  // A segment that ends on the back of a solid that scatters inside ran inside it (FEATURE_SCATTER): the path may
  // scatter on the way instead of meeting the surface. Light is not looked for where it scatters (the solid's own
  // surface would hide it); the surface finds it where the path meets it from inside.
  var scattering = false;
  if (${has(FEATURE_SCATTER)} && !sp.front) {
    let medium = ${vec4f('sp.material', MATERIAL.scatterColor)};
    // What the solid takes from light for each unit of length, scattered or not (the volume's attenuation)
    let sigma = ${vec3f('sp.material', MATERIAL.attenuation)};
    scattering = medium.w > 0.0 && ${f32('sp.material', MATERIAL.transmission)} > 0.0 && ${u32('sp.material', MATERIAL.thin)} == 0u && max(sigma.x, max(sigma.y, sigma.z)) > 0.0;
    if (scattering) {
      var albedo = medium.xyz * medium.w;
      let maps = bitcast<vec4u>(${vec4f('sp.material', MATERIAL.diffuseTransmissionTexture)});
      if (maps.z != 0u) { albedo *= layerAt(maps.z, sp, false).rgb; }
      if (maps.w != 0u) { albedo *= layerAt(maps.w, sp, true).a; }
      let g = ${f32('sp.material', MATERIAL.scatterAnisotropy)};
      // The scatterings in a row so far: lastPdf is -2 - their number after one (a choice no lamp's light is weighed
      // against, as a camera's ray is). Each draws numbers of its own.
      var events = 0u;
      if ((*path).lastPdf < -1.5) { events = u32(-(*path).lastPdf - 1.5); }
      let mkey = hash32(key ^ 0x6d656469u);
      let first = ((bounce << 12u) | events) * 8u;
      // A distance by one channel's density, the channel picked by the weight: weighed by the density of the three
      let t = (*path).throughput;
      if (!(t.x + t.y + t.z > 0.0)) { return false; }
      let chance = t / (t.x + t.y + t.z);
      let u = independent(mkey, index, first);
      var c = 2u;
      if (u < chance.x) { c = 0u; } else if (u < chance.x + chance.y) { c = 1u; }
      let far = -log(1.0 - independent(mkey, index, first + 1u)) / sigma[c];
      if (far < hit.t) {
        let fall = exp(-sigma * far);
        let weight = t * singleScatter(albedo, g) * sigma * fall / dot(chance, sigma * fall);
        // Roulette by the weight as it will be outside again (radiance inside is larger by the index squared), with no
        // limit below 1: a path in a dense solid scatters hundreds of times
        let ior = ${f32('sp.material', MATERIAL.ior)};
        let survive = min(max(weight.x, max(weight.y, weight.z)) * ior * ior, 1.0);
        if (events + 1u >= ${MEDIUM_EVENTS}u || !(independent(mkey, index, first + 4u) < survive)) { return false; }
        (*path).throughput = weight / survive;
        (*path).origin = origin + direction * far;
        (*path).direction = phaseSample(direction, g, independent(mkey, index, first + 2u), independent(mkey, index, first + 3u));
        (*path).instance = NONE;
        (*path).triangle = NONE;
        (*path).lastPdf = -3.0 - f32(events);
        // Not a surface: the count of those stays (at least 1, since 0 is a path not started); not a link, and no
        // longer seeing the background
        (*path).bounce = ((*path).bounce & 0x7fff7f80u) | max(bounce, 1u);
        return true;
      }
      let fall = exp(-sigma * hit.t);
      (*path).throughput = t * fall / dot(chance, fall);
    }
  }
  // A light is chosen by what its material emits without the texture, so that is what its density is made of
  let power = luminance(${vec3f('sp.material', MATERIAL.emission)});
  let totalPower = ${f32('', HEADER.totalPower)};

  var emits = sp.front;
  if (${has(FEATURE_SIDES)}) { emits = (${u32('sp.material', MATERIAL.emittingSides)} & select(2u, 1u, sp.front)) != 0u; }
  if (emits && power > 0.0) {
    var weight = 1.0;
    if ((*path).lastPdf >= 0.0) {
      let lightPdf = power * hit.t * hit.t / (totalPower * -dot(ng, direction));
      weight = powerHeuristic((*path).lastPdf, lightPdf);
    }
    (*path).radiance += (*path).throughput * sp.emission * (weight * causticOwn((*path).bounce, origin + direction * hit.t, -direction, dot(ng, direction), power));
  }
  // Solid glass takes from the light that crosses it, by the length of the way inside (Beer's law). A ray that meets
  // the glass from behind has come that way.
  var glass = vec4f(0.0);
  var ior = 1.5;
  var thin = true;
  if (${has(FEATURE_TRANSMISSION)}) {
    glass = glassOf(sp);
    ior = ${f32('sp.material', MATERIAL.ior)};
    thin = ${u32('sp.material', MATERIAL.thin)} != 0u;
    if (glass.w > 0.0 && !thin && !sp.front && !scattering) { (*path).throughput *= exp(-glass.xyz * hit.t); }
  }
  // A pane (FEATURE_PANES): the path crosses it as though it were not there, with the chance it lets light through,
  // and goes on from where it came, beyond it (nearest); else it meets only what the pane reflects. A word of 0 would
  // start the path again: at the first segment it says the path has only gone through glass.
  var pane = false;
  if (${has(FEATURE_PANES)} && ${u32('sp.material', MATERIAL.thin)} == 2u) {
    let cosine = abs(dot(direction, ng));
    let chance = paneThrough(sp.material, vec3f(1.0), cosine).x;
    if (independent(hash32(key ^ hash32(hit.triangle + hit.instance * 0x9e3779b9u)), index, bounce) < chance) {
      (*path).throughput *= paneThrough(sp.material, sp.base, cosine) / chance;
      (*path).instance = PANE;
      (*path).triangle = bitcast<u32>(hit.t);
      if (bounce == 0u) { (*path).bounce |= 0x8000u; }
      return true;
    }
    (*path).throughput /= 1.0 - chance;
    pane = true;
  }
  if (${has(FEATURE_DISPERSION)}) {
    // Glass that bends colours apart: from the first such glass on, the path carries one wavelength, a row of
    // WAVELENGTHS picked alike, and takes its weight; each such glass bends it by its index there
    let spread = ${f32('sp.material', MATERIAL.dispersionSpread)};
    if (glass.w > 0.0 && !thin && spread > 0.0) {
      var wave = ((*path).bounce >> 7u) & 0xffu;
      if (wave == 0u) {
        wave = 1u + min(u32(random(key, index, ${rng.DIM_BOUNCE}u + bounce * ${rng.DIMS_PER_BOUNCE}u + ${rng.DIM_CHANNEL}u) * ${WAVELENGTHS.length}.0), ${WAVELENGTHS.length - 1}u);
        (*path).throughput *= WAVELENGTHS[wave - 1u].xyz;
        (*path).bounce |= wave << 7u;
      }
      ior = max(ior + 2.0 * spread * WAVELENGTHS[wave - 1u].w, 1.0001);
    }
  }
  if (${has(FEATURE_CACHE)} && cacheEnds(path, kept, index, bounce, origin + direction * hit.t, ng, hit.t, sp.roughness, sp.metallic < 0.5 && glass.w == 0.0 && !(emits && power > 0.0) && !(${has(FEATURE_COAT)} && ${f32('sp.material', MATERIAL.clearcoat)} > 0.0))) { return false; }
  if (bounce >= params.maxBounces) { return false; }
  if (${has(FEATURE_CAUSTICS)} && bounce >= 1u) {
    link = causticLink(sp.material);
  }

${SHADING('return false;')}  let pos = origin + direction * hit.t;
  let dim = ${rng.DIM_BOUNCE}u + bounce * ${rng.DIMS_PER_BOUNCE}u;
  // Where the path is now, whether it goes on or not: the ways to a light start here too
  (*path).origin = pos;
  (*path).instance = hit.instance;
  (*path).triangle = hit.triangle;
  // Whether light from the far side of the surface counts: glass lets it through, and so may the diffuse part
  var farSide = ${has(FEATURE_TRANSMISSION)} && glass.w > 0.0;
  if (${has(FEATURE_DIFFUSE_TRANSMISSION)}) { farSide = farSide || luminance(surface.crosses) > 0.0; }
  if (${has(FEATURE_PANES)} && pane) { farSide = false; }

  // A rough surface the path saw through links only, and every rough surface after it: the light that came to it from
  // a lamp through links is the photons' (gathered), and so is what the path finds from here through links only to a
  // lamp they cover.
  if (${has(FEATURE_CAUSTICS)} && !link && (share == ${GATHERING}u || share == ${GATHERED}u)) {
    (*path).radiance += (*path).throughput * gathered(pos, ng, surface, tangent, bitangent, ns, bent, wo, ((*path).bounce >> 7u) & 0xffu, bounce);
    share = ${GATHERED}u;
  }

  // A point on a light: in the sky or on an emitting triangle
  let lightCount = tableWord(${HEADER.lightCount}u);
  var u = random(key, index, dim + ${rng.DIM_LIGHT}u);
  if (${has(FEATURE_ENVIRONMENT)} && u < skyShare) {
    let picked = skySample(sky, random(key, index, dim + ${rng.DIM_LIGHT_U}u), random(key, index, dim + ${rng.DIM_LIGHT_V}u));
    let wi = fromSky(picked.xyz);
    if (picked.w > 0.0 && (dot(wi, ng) > 0.0 || farSide)) {
      let bsdf = scatter(surface, tangent, bitangent, ns, ng, bent, wo, wi);
      let lightPdf = picked.w * skyShare;
      // After a link the light's kernel has a share of it, where it covers the sky
      var own = 1.0;
      if (${has(FEATURE_CAUSTICS)} && link && ${f32(`tableWord(${HEADER.balls}u) >> 2u`, BALLS.skyPower)} > 0.0) { own = select(1.0 - causticWeight(share, skyLampDensity(sky, pos, -wi)), 1.0 - gatherSkyShare(picked.w), share == ${GATHERED}u); }
      if (bsdf.pdf > 0.0) {
        if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)}) {
          lampOwns.x = own;
          own = 1.0;
        }
        (*lamps)[0] = Shadow(wi, INF, (*path).throughput * bsdf.value * ${vec3f('', HEADER.environment)} * skyRadiance(sky, picked.xyz) * (powerHeuristic(lightPdf, bsdf.pdf) * own / lightPdf), segmentKey + 1u);
      }
    }
  } else if (lightCount > 0u) {
    if (${has(FEATURE_ENVIRONMENT)}) { u = (u - skyShare) / (1.0 - skyShare); }
    let lights = tableWord(${HEADER.lights}u) >> 2u;
    var lo = 0u;
    var hi = lightCount - 1u;
    for (var halving = 0u; halving < 32u && lo < hi; halving++) {
      let mid = (lo + hi) >> 1u;
      if (u < ${f32(`lights + mid * ${LIGHT_WORDS / 4}u`, EMITTER.cdf)}) { hi = mid; } else { lo = mid + 1u; }
    }
    let lb = lights + lo * ${LIGHT_WORDS / 4}u;
    let le1 = ${vec3f('lb', EMITTER.edge1)};
    let le2 = ${vec3f('lb', EMITTER.edge2)};
    let su = sqrt(random(key, index, dim + ${rng.DIM_LIGHT_U}u));
    let sv = random(key, index, dim + ${rng.DIM_LIGHT_V}u);
    let radiance = lampAt(${u32('lb', EMITTER.material)} >> 2u, ${u32('lb', EMITTER.triangle)}, su * (1.0 - sv), su * sv);
    let toLight = ${vec3f('lb', EMITTER.corner)} + le1 * (su * (1.0 - sv)) + le2 * (su * sv) - pos;
    let dist = length(toLight);
    let wi = toLight / dist;
    var cosLight = -dot(normalize(cross(le1, le2)), wi);
    if (${has(FEATURE_SIDES)}) {
      // Seen from behind, a light that emits both ways is as bright; one that does not emit on the side seen is dark
      let sides = ${u32(`(${u32('lb', EMITTER.material)} >> 2u)`, MATERIAL.emittingSides)};
      if (cosLight < 0.0) { cosLight = select(0.0, -cosLight, (sides & 2u) != 0u); } else if ((sides & 1u) == 0u) { cosLight = 0.0; }
    }
    if (cosLight > 0.0 && (dot(wi, ng) > 0.0 || farSide)) {
      let bsdf = scatter(surface, tangent, bitangent, ns, ng, bent, wo, wi);
      let lightPdf = luminance(${vec3f('lb', EMITTER.emission)}) * dist * dist / (totalPower * cosLight);
      // After a link the light's kernel has a share of an emitting triangle, where it covers those
      var ownSurface = 1.0;
      if (${has(FEATURE_CAUSTIC_LAMPS)} && link) { ownSurface = select(1.0 - causticWeight(share, lampDensity(pos + toLight, -wi, cosLight, luminance(${vec3f('lb', EMITTER.emission)}))), 0.0, share == ${GATHERED}u); }
      if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)}) {
        lampOwns.x = ownSurface;
        ownSurface = 1.0;
      }
      if (bsdf.pdf > 0.0 && ownSurface > 0.0) {
        (*lamps)[0] = Shadow(wi, dist * (1.0 - 1e-4), (*path).throughput * bsdf.value * radiance * (ownSurface * powerHeuristic(lightPdf, bsdf.pdf) / lightPdf), segmentKey + 2u);
      }
    }
  }

  // A point, spot or directional light. One is picked by what each sends to this point (a chance by its power alone
  // would seldom pick the lamp that lights the point most). Nothing scatters into a light without a size, so the whole
  // weight is here; a sun with a size shares it with the path's next direction (sunsSeen).
  if (${has(FEATURE_PUNCTUAL)}) {
    let first = (tableWord(${HEADER.lights}u) >> 2u) + lightCount * ${LIGHT_WORDS / 4}u;
    var pick = random(key, index, dim + ${rng.DIM_LIGHT_V}u);
    var total = 0.0;
    var chosen = 0.0;
    var light: Arriving;
    var at = 0u;
    var disc = 0.0;
    for (var i = 0u; i < tableWord(${HEADER.punctualCount}u); i++) {
      let lb = first + i * ${LIGHT_WORDS / 4}u;
      let one = punctualAt(lb, pos);
      // A sun's disc that rises above the surface counts, though its middle may not
      let w = select(0.0, ${f32('lb', PUNCTUAL.disc)}, one.dist == INF);
      var weight = luminance(one.irradiance);
      if (!farSide) { weight *= max(dot(one.wi, ng) + sqrt(w * (2.0 - w)), 0.0); }
      if (!(weight > 0.0)) { continue; }
      total += weight;
      let share = weight / total;
      if (pick < share) {
        light = one;
        chosen = weight;
        at = lb;
        disc = w;
        pick /= share;
      } else {
        pick = (pick - share) / (1.0 - share);
      }
    }
    if (disc > 0.0) {
      light.wi = sunPoint(light.wi, disc, random(key, index, dim + ${rng.DIM_LIGHT}u), random(key, index, dim + ${rng.DIM_LIGHT_U}u));
      if (!farSide && !(dot(light.wi, ng) > 0.0)) { chosen = 0.0; }
    }
    if (chosen > 0.0) {
      let bsdf = scatter(surface, tangent, bitangent, ns, ng, bent, wo, light.wi);
      var amount = total / chosen;
      if (disc > 0.0) { amount *= 2.0 / (2.0 - disc) * powerHeuristic(0.5 / (PI * disc), bsdf.pdf); }
      // After a link the light's kernel has a share of it
      var own = 1.0;
      if (link) {
        var lamp = bsdf.pdf * punctualDensity(pos, light.wi, light.dist);
        if (disc > 0.0) { lamp = sizedSunDensity(at, pos, -light.wi); }
        own = select(1.0 - causticWeight(share, lamp), 0.0, share == ${GATHERED}u);
      }
      if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)}) {
        lampOwns.y = own;
        own = 1.0;
      }
      if (bsdf.pdf > 0.0 && own > 0.0) {
        (*lamps)[1] = Shadow(light.wi, light.dist * (1.0 - 1e-4), (*path).throughput * bsdf.value * light.irradiance * (amount * own), segmentKey + 3u);
      }
    }
  }

  // The direction to go on in
  let wiLocal = sampleBsdf(surface, wo, random(key, index, dim + ${rng.DIM_LOBE}u), random(key, index, dim + ${rng.DIM_BSDF_U}u), random(key, index, dim + ${rng.DIM_BSDF_V}u));
  if (wiLocal.z == 0.0 || (${has(FEATURE_PANES)} && pane && wiLocal.z < 0.0)) { return false; }
  var wi = tangent * wiLocal.x + bitangent * wiLocal.y + ns * wiLocal.z;
  // A reflected direction leaves above the true surface, one through glass below it
  let above = dot(wi, ng);
  if (!(above * wiLocal.z > 0.0)) {
    if (!(bent && above != 0.0)) { return false; }
    wi -= ng * (2.0 * above);
  }
  let bsdf = scatter(surface, tangent, bitangent, ns, ng, bent, wo, wi);
  if (!(bsdf.pdf > 0.0)) { return false; }
  (*path).throughput *= bsdf.value / bsdf.pdf;
  // The density the light's kernel's share of what is found after a link is weighed against; after a link, that the
  // path has met only links
  if (${has(FEATURE_CAUSTICS)} && bounce == 0u && share != 0x7fffu) { share = select(eyeBits(pos, bsdf.pdf), ${GATHERING}u, causticLink(sp.material)); }
  // A path that goes on through glass from the camera, or from glass it reached so, still sees the background
  var seen = 0u;
  if (${has(FEATURE_BACKGROUND)} && wiLocal.z < 0.0 && (bounce == 0u || ((*path).bounce & 0x8000u) != 0u)) { seen = 0x8000u; }
  var colour = 0u;
  if (${has(FEATURE_DISPERSION)}) { colour = (*path).bounce & 0x7f80u; }
  (*path).bounce = (bounce + 1u) | colour | seen | (share << 16u) | (u32(link) << 31u);
  if (bounce + 1u >= params.rrStart) {
    let t = (*path).throughput;
    // Inside solid glass radiance is larger by the square of the index and the weight smaller: the roulette judges
    // the weight as it will be outside again
    var outside = 1.0;
    if (${has(FEATURE_TRANSMISSION)} && glass.w > 0.0 && !thin && (sp.front == (wiLocal.z < 0.0))) { outside = ior * ior; }
    let survive = min(sqrt(max(max(t.x, t.y), t.z) * outside), 0.95);
    if (!(random(key, index, dim + ${rng.DIM_ROULETTE}u) < survive)) { return false; }
    (*path).throughput = t / survive;
  }
  (*path).direction = wi;
  (*path).lastPdf = bsdf.pdf;
  return true;
}

// Adds what the ways to a light bring where nothing is in the way, from where advance() has left the path
fn lit(path: ptr<function, Path>, lamps: array<Shadow, 2>) {
  var ways = 1u;
  if (${has(FEATURE_PUNCTUAL)}) { ways = 2u; }
  for (var way = 0u; way < ways; way++) {
    let lamp = lamps[way];
    if (lamp.key == 0u) { continue; }
    rayKey = lamp.key;
    var brings = lamp.brings;
    if (${has(FEATURE_FOG)}) { brings *= fogThrough((*path).origin, lamp.wi, lamp.dist); }
    var open = vec3f(1.0);
    if (${has(FEATURE_PANES)}) {
      open = through((*path).origin, lamp.wi, lamp.dist, (*path).instance, (*path).triangle);
    } else if (occluded((*path).origin, lamp.wi, lamp.dist, (*path).instance, (*path).triangle)) {
      open = vec3f(0.0);
    }
    if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)} && !(sideAt < lamp.dist)) { brings *= lampOwns[way]; }
    if (${has(FEATURE_PANES)}) { (*path).radiance += brings * open; } else if (open.x > 0.0) { (*path).radiance += brings; }
  }
}

fn finite(v: vec3f) -> bool {
  return all((bitcast<vec3u>(v) & vec3u(0x7f800000u)) != vec3u(0x7f800000u));
}
`;
