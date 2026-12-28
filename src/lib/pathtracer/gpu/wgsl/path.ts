// A path, one segment further
import { BALLS, EMITTER, FOG, HEADER, LIGHT_WORDS, MATERIAL } from '../../layout.ts';
import { FEATURE_WITHIN, FEATURE_AREA, FEATURE_BACKGROUND, FEATURE_CAUSTICS, FEATURE_CAUSTIC_LAMPS, FEATURE_COAT, FEATURE_DIFFUSE_TRANSMISSION, FEATURE_DISPERSION, FEATURE_ENVIRONMENT, FEATURE_FOG, FEATURE_PANES, FEATURE_PUNCTUAL, FEATURE_SCATTER, FEATURE_SIDES, FEATURE_TRANSMISSION } from '../../prepare.ts';
import { WAVELENGTHS } from '../../spectrum.ts';
import * as rng from '../../rng.ts';
import { MEDIUM_EVENTS } from './media.ts';
import { GATHERED, GATHERING } from './photons.ts';
import { RENDER, f32, has, renders, u32, vec3f, vec4f } from './storage.ts';

/** The most surfaces a path scatters at (RenderOptions.maxBounces): its count has 7 bits of the path's state */
export const MAX_BOUNCES = 127;

export const PATH = /* wgsl */ `
// Where a path that meets a pane first goes both ways (RENDER.twice), how far its pixel's sample is: 0, no such pane
// met yet; 1, the path has crossed one, and its twin is to follow; 2, the path is the twin, which starts as the
// first did; 3, the twin has met the pane and was reflected. shade (kernels.ts) keeps it between the kernels, in
// quarters of the pixel's count of samples.
var<private> paneStage: u32 = 0u;
// Takes the path over the surface its ray has hit. lamps: the ways to a light from there (lit() looks along them):
// to a point on a light, in the sky or on an emitting triangle, and to a light without a size. False when the path
// has ended; what lit() finds along the ways still joins its radiance.
fn advance(path: ptr<function, Path>, key: u32, index: u32, hit: Hit, lamps: ptr<function, array<Shadow, 2>>, kept: ptr<function, Kept>) -> bool {
  let origin = (*path).origin;
  let direction = (*path).direction;
  let bounce = scatterings((*path).status);
  // The solid the path is within (FEATURE_WITHIN)
  let solid = within((*path).instance);
  var share = shareOf((*path).status);
  if (${has(FEATURE_CAUSTICS)} && bounce == 0u && params.alone != 0u) { share = ALONE; }
  var link = false;
  // The beam the path left its last link with (glintBeam): that link looked on its own for the lamps smaller than it,
  // so the path's ray finds none of them
  var beam = 0.0;
  if (${has(FEATURE_CAUSTICS)}) { beam = glintBeam((*path).status, index); }
  // This segment's ray, and after it (+ 1, 2, 3) the shadow rays from its end
  let segmentKey = hash32(key ^ hash32(index + bounce * 0x9e3779b9u)) & 0xfffffffcu;
  // Fog: inside its box, and not inside solid glass, the path may scatter on the way at 'reach' instead of meeting
  // what it hit. It is free to go every way alike; what arrives there is looked for as at a surface.
  var reach = hit.t;
  var fogged = false;
  if (${has(FEATURE_FOG)}) {
    let f = tableWord(${HEADER.fog}u) >> 2u;
    let span = fogSpan(f, origin, direction);
    if (span.x < min(span.y, hit.t) && solid == 0u && !insideGlass(hit, direction)) {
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
    if (${has(FEATURE_PANES)} && leaving((*path).instance) == PANE) { start = bitcast<f32>((*path).triangle); }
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
      var status = (*path).status;
      if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)} && sideAt < t) { status = sharing(status, ALONE); }
      if (beam * lightPdf > 1.0) { continue; }
      let own = causticOwn(status, origin + direction * t, -direction, dot(normalize(cross(e1, e2)), direction), luminance(emission));
      (*path).radiance += (*path).throughput * emission * (own * powerHeuristic((*path).lastPdf, lightPdf));
    }
  }
  // A segment that passed a surface with one side: what the path finds from here on is its own alone (FOGGED where
  // the fog has scattered the path: it was so already, or this segment leaves the fog)
  if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)} && sideAt < reach) {
    share = select(ALONE, FOGGED, ${has(FEATURE_FOG)} && (share == FOGGED || (leaving((*path).instance) == NONE && (*path).lastPdf >= 0.0)));
    (*path).status = sharing((*path).status, share);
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
    (*path).instance = leavingWithin(NONE, solid);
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
      let picked = punctualPick(pos, vec3f(0.0), true, random(key, index, dim + ${rng.DIM_LIGHT_V}u));
      if (picked.scale > 0.0) {
        let seen = lampSeen(picked, random(key, index, dim + ${rng.DIM_LIGHT}u), random(key, index, dim + ${rng.DIM_LIGHT_U}u));
        var wi = seen.xyz;
        var amount = picked.scale;
        if (picked.disc > 0.0) {
          // A sun with a size: a direction in its disc, weighed against finding it by the next direction (sunsSeen)
          wi = sunPoint(wi, picked.disc, random(key, index, dim + ${rng.DIM_LIGHT}u), random(key, index, dim + ${rng.DIM_LIGHT_U}u));
          amount *= 2.0 / (2.0 - picked.disc) * powerHeuristic(0.5 / (PI * picked.disc), phase);
        }
        (*lamps)[1] = Shadow(wi, seen.w * (1.0 - 1e-4), (*path).throughput * phase * picked.light.irradiance * amount, segmentKey + 3u);
      }
    }
    (*path).direction = everyWay(random(key, index, dim + ${rng.DIM_BSDF_U}u), random(key, index, dim + ${rng.DIM_BSDF_V}u));
    (*path).lastPdf = phase;
    // A scattering: it counts against maxBounces; not a link, and no longer seeing the background. To the light's
    // kernel it is a rough surface: the camera's first sets the density its share is weighed against. The fog gathers
    // no photons, so a path that gathers them is from here on the eye's alone: FOGGED, as every such path the fog
    // scatters.
    if (${has(FEATURE_CAUSTICS)}) {
      if (share >= FOGGED) { share = FOGGED; } else if (bounce == 0u) { share = eyeBits(pos, phase); }
    }
    (*path).status = pathStatus(bounce + 1u, waveOf((*path).status), false, share, false);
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
    if (${has(FEATURE_BACKGROUND)}) { backdrop = tableWord(${HEADER.backdrop}u) != 0u && (bounce == 0u || seesBackground((*path).status)); }
    if (backdrop) { arriving = backgroundAt(direction); }
    if (${has(FEATURE_ENVIRONMENT)} && sky != 0u) {
      let toSky = skyward(direction);
      if (!backdrop) { arriving *= skyRadiance(sky, toSky); }
      if ((*path).lastPdf >= 0.0) { arriving *= powerHeuristic((*path).lastPdf, skyPdf(sky, toSky) * skyShare); }
      if (${has(FEATURE_CAUSTICS)}) { arriving *= causticSkyOwn((*path).status, sky, origin, direction); }
    }
    (*path).radiance += (*path).throughput * arriving;
    if (${has(FEATURE_PUNCTUAL)}) { (*path).radiance += (*path).throughput * sunsSeen((*path).status, (*path).lastPdf, origin, direction, beam); }
    return false;
  }
  var sp = surfaceAt(hit, direction);
  // A surface turned inside out is lit from behind (SurfacePoint.turned): the path goes on as though it had met the
  // far side, at the mirrored angle
  var seen = direction;
  if (${has(FEATURE_SIDES)} && sp.turned) {
    sp.ng = -sp.ng;
    sp.ns = -sp.ns;
    sp.coatNormal = -sp.coatNormal;
    seen = reflect(direction, sp.ng);
  }
  let ng = sp.ng;
  if (solid != 0u) {
    // Beyond a pane the path crossed: up to it was taken then
    var already = 0.0;
    if (${has(FEATURE_PANES)} && leaving((*path).instance) == PANE) { already = bitcast<f32>((*path).triangle); }
    (*path).throughput *= leftWithin(solid, hit.t - already);
  }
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
        (*path).instance = leavingWithin(NONE, solid);
        (*path).triangle = NONE;
        (*path).lastPdf = -3.0 - f32(events);
        // Not a surface: the count of those stays (at least 1, since 0 is a path not started); not a link, and no
        // longer seeing the background
        (*path).status = pathStatus(max(bounce, 1u), waveOf((*path).status), false, shareOf((*path).status), false);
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
      let lightPdf = power * hit.t * hit.t / (totalPower * -dot(ng, seen));
      weight = select(powerHeuristic((*path).lastPdf, lightPdf), 0.0, beam * lightPdf > 1.0);
    }
    (*path).radiance += (*path).throughput * sp.emission * (weight * causticOwn((*path).status, origin + direction * hit.t, -seen, dot(ng, seen), power));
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
    if (glass.w > 0.0 && !thin && !sp.front && !scattering && solid == 0u) { (*path).throughput *= exp(-glass.xyz * hit.t); }
  }
  // A pane (FEATURE_PANES): the path crosses it as though it were not there, with the chance it lets light through,
  // and goes on from where it came, beyond it (nearest); else it meets only what the pane reflects. A status of 0 would
  // start the path again: at the first segment it says the path has only gone through glass.
  var pane = false;
  if (${has(FEATURE_PANES)} && ${u32('sp.material', MATERIAL.thin)} == 2u) {
    let cosine = abs(dot(direction, ng));
    let chance = paneThrough(sp.material, vec3f(1.0), cosine).x;
    var crosses = independent(hash32(key ^ hash32(hit.triangle + hit.instance * 0x9e3779b9u)), index, bounce) < chance;
    var share = select(1.0 - chance, chance, crosses);
    // The first pane a camera's ray meets is crossed by the sample's first path and reflects its twin, each with
    // all it carries (RENDER.twice): the choice by chance gives what a window reflects one sample in twenty
    if (${renders(RENDER.twice)} && bounce == 0u && (paneStage & 1u) == 0u) {
      crosses = paneStage == 0u;
      share = 1.0;
      paneStage += 1u;
    }
    if (crosses) {
      (*path).throughput *= paneThrough(sp.material, sp.base, cosine) / share;
      (*path).instance = leavingWithin(PANE, solid);
      (*path).triangle = bitcast<u32>(hit.t);
      if (bounce == 0u) { (*path).status = seeingBackground((*path).status); }
      return true;
    }
    (*path).throughput /= share;
    pane = true;
  }
  if (${has(FEATURE_DISPERSION)} && !(${renders(RENDER.whole)})) {
    // Glass that bends colours apart: from the first such glass on, the path carries one wavelength, a row of
    // WAVELENGTHS picked alike, and takes its weight; each such glass bends it by its index there
    let spread = ${f32('sp.material', MATERIAL.dispersionSpread)};
    if (glass.w > 0.0 && !thin && spread > 0.0) {
      var wave = waveOf((*path).status);
      if (wave == 0u) {
        wave = 1u + min(u32(random(key, index, ${rng.DIM_BOUNCE}u + bounce * ${rng.DIMS_PER_BOUNCE}u + ${rng.DIM_CHANNEL}u) * ${WAVELENGTHS.length}.0), ${WAVELENGTHS.length - 1}u);
        (*path).throughput *= WAVELENGTHS[wave - 1u].xyz;
        (*path).status = carrying((*path).status, wave);
      }
      ior = max(ior + 2.0 * spread * WAVELENGTHS[wave - 1u].w, 1.0001);
    }
  }
  if (${renders(RENDER.cache)} && cacheEnds(path, kept, index, bounce, origin + direction * hit.t, ng, hit.t, sp.roughness, sp.metallic < 0.5 && glass.w == 0.0 && !(emits && power > 0.0) && !(${has(FEATURE_COAT)} && ${f32('sp.material', MATERIAL.clearcoat)} > 0.0))) { return false; }
  if (bounce >= params.maxBounces) { return false; }
  if (${has(FEATURE_CAUSTICS)} && bounce >= 1u) {
    link = causticLink(sp.material);
  }

  var shading = shadingAt(sp, glass, ior, thin, seen);
  if (!shading.ok) { return false; }
  let pos = origin + direction * hit.t;
  let dim = ${rng.DIM_BOUNCE}u + bounce * ${rng.DIMS_PER_BOUNCE}u;
  // Where the path is now, whether it goes on or not: the ways to a light start here too
  (*path).origin = pos;
  (*path).instance = leavingWithin(hit.instance, solid);
  (*path).triangle = hit.triangle;
  // Whether light from the far side of the surface counts: glass lets it through, and so may the diffuse part
  var farSide = ${has(FEATURE_TRANSMISSION)} && glass.w > 0.0;
  if (${has(FEATURE_DIFFUSE_TRANSMISSION)}) { farSide = farSide || luminance(shading.surface.crosses) > 0.0; }
  if (${has(FEATURE_PANES)} && pane) { farSide = false; }

  // A rough surface the path saw through links only, and every rough surface after it: the light that came to it from
  // a lamp through links is the photons' (gathered), and so is what the path finds from here through links only to a
  // lamp they cover.
  if (${has(FEATURE_CAUSTICS)} && !link && (share == ${GATHERING}u || share == ${GATHERED}u)) {
    (*path).radiance += (*path).throughput * gathered(pos, &shading, waveOf((*path).status), bounce, (*path).throughput);
    share = ${GATHERED}u;
  }

  // The way the path goes on, drawn before the lamps are looked for: the beam of a path that fog has scattered lies
  // along it from a link
  let on = onward(&shading, random(key, index, dim + ${rng.DIM_LOBE}u), random(key, index, dim + ${rng.DIM_BSDF_U}u), random(key, index, dim + ${rng.DIM_BSDF_V}u), !(${has(FEATURE_PANES)} && pane));
  beam = 0.0;
  if (${has(FEATURE_CAUSTICS)} && on.bsdf.pdf > 0.0) { beam = glintBeam(pathStatus(0u, 0u, false, share, link), index); }

  // A point on a light: in the sky or on an emitting triangle
  var u = random(key, index, dim + ${rng.DIM_LIGHT}u);
  if (${has(FEATURE_ENVIRONMENT)} && u < skyShare) {
    let picked = skySample(sky, random(key, index, dim + ${rng.DIM_LIGHT_U}u), random(key, index, dim + ${rng.DIM_LIGHT_V}u));
    let wi = fromSky(picked.xyz);
    if (picked.w > 0.0 && (dot(wi, ng) > 0.0 || farSide)) {
      let bsdf = scatter(&shading, wi);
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
  } else if (tableWord(${HEADER.lightCount}u) > 0u) {
    if (${has(FEATURE_ENVIRONMENT)}) { u = (u - skyShare) / (1.0 - skyShare); }
    let lamp = lampPoint(u, random(key, index, dim + ${rng.DIM_LIGHT_U}u), random(key, index, dim + ${rng.DIM_LIGHT_V}u), pos);
    if (beam * lamp.pdf > 1.0) {
      // A lamp smaller than the beam counts as wide as the beam and as much dimmer: looked for here it is weighed as
      // against a lamp that wide, and the way on finds it where it is within the beam
      var found = vec3f(0.0);
      if (dot(lamp.wi, ng) > 0.0 || farSide) {
        let bsdf = scatter(&shading, lamp.wi);
        if (bsdf.pdf > 0.0) { found = bsdf.value * (powerHeuristic(1.0 / beam, bsdf.pdf) / lamp.pdf); }
      }
      if (dot(lamp.wi, on.wi) > 1.0 - beam / (2.0 * PI) && dot(lamp.wi, ng) * dot(on.wi, ng) > 0.0) {
        found += on.bsdf.value * (powerHeuristic(on.bsdf.pdf, 1.0 / beam) / (on.bsdf.pdf * beam * lamp.pdf));
      }
      if (any(found > vec3f(0.0))) { (*lamps)[0] = Shadow(lamp.wi, lamp.dist * (1.0 - 1e-4), (*path).throughput * found * lamp.radiance, segmentKey + 2u); }
    } else if (lamp.pdf > 0.0 && (dot(lamp.wi, ng) > 0.0 || farSide)) {
      let bsdf = scatter(&shading, lamp.wi);
      // After a link the light's kernel has a share of an emitting triangle, where it covers those
      var ownSurface = 1.0;
      if (${has(FEATURE_CAUSTIC_LAMPS)} && link) { ownSurface = select(1.0 - causticWeight(share, lampDensity(lamp.on, -lamp.wi, lamp.cosine, lamp.emitted)), 0.0, share == ${GATHERED}u); }
      if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)}) {
        lampOwns.x = ownSurface;
        ownSurface = 1.0;
      }
      if (bsdf.pdf > 0.0 && ownSurface > 0.0) {
        (*lamps)[0] = Shadow(lamp.wi, lamp.dist * (1.0 - 1e-4), (*path).throughput * bsdf.value * lamp.radiance * (ownSurface * powerHeuristic(lamp.pdf, bsdf.pdf) / lamp.pdf), segmentKey + 2u);
      }
    }
  }

  // A point, spot or directional light. Nothing scatters into a light without a size, so the whole weight is here; a
  // sun with a size shares it with the path's next direction (sunsSeen).
  if (${has(FEATURE_PUNCTUAL)}) {
    var picked = punctualPick(pos, ng, farSide, random(key, index, dim + ${rng.DIM_LIGHT_V}u));
    // (a lamp with a size: towards a point of it)
    let seen = lampSeen(picked, random(key, index, dim + ${rng.DIM_LIGHT}u), random(key, index, dim + ${rng.DIM_LIGHT_U}u));
    var wi = seen.xyz;
    picked.light.dist = seen.w;
    if (picked.disc > 0.0) { wi = sunPoint(wi, picked.disc, random(key, index, dim + ${rng.DIM_LIGHT}u), random(key, index, dim + ${rng.DIM_LIGHT_U}u)); }
    if ((picked.disc > 0.0 || picked.radius > 0.0) && !farSide && !(dot(wi, ng) > 0.0)) { picked.scale = 0.0; }
    if (picked.disc > 0.0 && beam * 0.5 / (PI * picked.disc) > 1.0) {
      // A sun smaller than the beam, as the emitting triangle above
      if (picked.scale > 0.0) {
        var found = vec3f(0.0);
        let bsdf = scatter(&shading, wi);
        if (bsdf.pdf > 0.0) { found = bsdf.value * powerHeuristic(1.0 / beam, bsdf.pdf); }
        if (dot(wi, on.wi) > 1.0 - beam / (2.0 * PI) && dot(wi, ng) * dot(on.wi, ng) > 0.0) { found += on.bsdf.value * (powerHeuristic(on.bsdf.pdf, 1.0 / beam) / (on.bsdf.pdf * beam)); }
        if (any(found > vec3f(0.0))) { (*lamps)[1] = Shadow(wi, picked.light.dist * (1.0 - 1e-4), (*path).throughput * found * picked.light.irradiance * (picked.scale * 2.0 / (2.0 - picked.disc)), segmentKey + 3u); }
      }
    } else if (picked.scale > 0.0) {
      let bsdf = scatter(&shading, wi);
      var amount = picked.scale;
      if (picked.disc > 0.0) { amount *= 2.0 / (2.0 - picked.disc) * powerHeuristic(0.5 / (PI * picked.disc), bsdf.pdf); }
      // After a link the light's kernel has a share of it
      var own = 1.0;
      if (link) {
        var lamp = bsdf.pdf * punctualDensity(pos, wi, picked.light.dist);
        if (picked.disc > 0.0) { lamp = sizedSunDensity(picked.at, pos, -wi); }
        own = select(1.0 - causticWeight(share, lamp), 0.0, share == ${GATHERED}u);
      }
      if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)}) {
        lampOwns.y = own;
        own = 1.0;
      }
      if (bsdf.pdf > 0.0 && own > 0.0) {
        (*lamps)[1] = Shadow(wi, picked.light.dist * (1.0 - 1e-4), (*path).throughput * bsdf.value * picked.light.irradiance * (amount * own), segmentKey + 3u);
      }
    }
  }

  // A lamp on this side, within the same solid: the solid takes from its light on the way here
  if (solid != 0u) {
    for (var way = 0u; way < 2u; way++) {
      if ((*lamps)[way].dist < INF && dot((*lamps)[way].wi, ng) > 0.0) { (*lamps)[way].brings *= leftWithin(solid, (*lamps)[way].dist); }
    }
  }

  // The path goes on its way
  if (!(on.bsdf.pdf > 0.0)) { return false; }
  (*path).throughput *= on.bsdf.value / on.bsdf.pdf;
  // The density the light's kernel's share of what is found after a link is weighed against; after a link, that the
  // path has met only links
  if (${has(FEATURE_CAUSTICS)} && bounce == 0u && share != ALONE) { share = select(eyeBits(pos, on.bsdf.pdf), ${GATHERING}u, causticLink(sp.material)); }
  // A path that goes on through glass from the camera, or from glass it reached so, still sees the background
  let sees = ${has(FEATURE_BACKGROUND)} && on.local.z < 0.0 && (bounce == 0u || seesBackground((*path).status));
  (*path).status = pathStatus(bounce + 1u, waveOf((*path).status), sees, share, link);
  if (bounce + 1u >= params.rrStart) {
    let t = (*path).throughput;
    // Inside solid glass radiance is larger by the square of the index and the weight smaller: the roulette judges
    // the weight as it will be outside again
    var outside = 1.0;
    if (${has(FEATURE_TRANSMISSION)} && glass.w > 0.0 && !thin && (sp.front == (on.local.z < 0.0))) { outside = ior * ior; }
    let survive = min(sqrt(max(max(t.x, t.y), t.z) * outside), 0.95);
    if (!(random(key, index, dim + ${rng.DIM_ROULETTE}u) < survive)) { return false; }
    (*path).throughput = t / survive;
  }
  if (${has(FEATURE_WITHIN)} && on.local.z < 0.0 && ${u32('sp.material', MATERIAL.thin)} == 0u) { (*path).instance = leavingWithin(hit.instance, across(solid, sp.material, sp.front)); }
  (*path).direction = on.wi;
  (*path).lastPdf = on.bsdf.pdf;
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
      open = through((*path).origin, lamp.wi, lamp.dist, leaving((*path).instance), (*path).triangle);
    } else if (occluded((*path).origin, lamp.wi, lamp.dist, leaving((*path).instance), (*path).triangle)) {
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
