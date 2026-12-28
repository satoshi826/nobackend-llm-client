// A path, one segment further (gpu/wgsl/path.ts)
import { EMITTER, FOG, HEADER, LIGHT_WORDS, MATERIAL, PUNCTUAL } from '../../layout.ts';
import { FEATURE_WITHIN, FEATURE_AREA, FEATURE_BACKGROUND, FEATURE_DIFFUSE_TRANSMISSION, FEATURE_ENVIRONMENT, FEATURE_FOG, FEATURE_PANES, FEATURE_PUNCTUAL, FEATURE_SCATTER, FEATURE_SIDES, FEATURE_TRANSMISSION } from '../../prepare.ts';
import * as rng from '../../rng.ts';
import { MEDIUM_EVENTS } from './media.ts';
import { RENDER, renders, f32, has, u32, vec3f, vec4f, vec4u } from './storage.ts';

/** The most surfaces a path scatters at (RenderOptions.maxBounces): its count has 7 bits of the path's state */
export const MAX_BOUNCES = 127;

export const PATH = /* glsl */ `
// What a sample's first surface is, for the filter that takes the noise out: its colour, whether it is a lamp, its
// shading normal and how far along the path it is. A smooth mirror or glass is looked through, as the WebGPU
// renderer's pass for it does (gpu/guides.ts beyond); here the path itself notes it. Set anew before each sample.
const float GUIDE_ROUGHNESS = 0.1;
bool looking;      // the sample has not yet met the surface it notes
vec3 lookTint;     // what the surfaces looked through so far tint it by
float lookReach;   // how far the path has come
vec4 seenColor;    // rgb: the colour; a: 1 where it is a lamp
vec4 seenNormal;   // xyz: the shading normal; w: how far along the path

// Whether a direction is in a cone: by the sine, which keeps its digits in a narrow one (gpu/wgsl/caustics.ts)
bool inCone(vec3 direction, vec4 cone) {
  vec3 across = cross(direction, cone.xyz);
  return cone.w >= 2.0 || (dot(direction, cone.xyz) > 0.0 && dot(across, across) <= cone.w * (2.0 - cone.w));
}

// The light a path came upon by itself (a lamp, the sky or a sun's disc met by its next direction), weighed by the
// path. After a rough surface (RENDER.clear) it is held to params.most: a path that reaches a small bright light that
// way, by a mirror or through glass, is one in very many, and its light a white dot the samples do not even out.
// The lights' own paths, which this renderer leaves out, are what finds that light.
vec3 cameUpon(uint status, vec3 light) {
  if (${renders(RENDER.clear)} && (status & ROUGH) != 0u && params.most > 0.0) {
    float brightest = max(light.x, max(light.y, light.z));
    if (brightest > params.most) { light *= params.most / brightest; }
  }
  return light;
}

// What the suns with a size send along a ray that goes 'direction' and meets nothing. Each is weighed against looking
// for it from the ray's start in its disc as though it were the light always picked: the two weights still add up to
// 1, since a disc that rises above a surface is always among the lights picked there (the chance itself counts in
// that way's light only) (gpu/wgsl/caustics.ts)
vec3 sunsSeen(float lastPdf, vec3 direction) {
  uint first = (tableWord(${HEADER.lights}u) >> 2u) + tableWord(${HEADER.lightCount}u) * ${LIGHT_WORDS / 4}u;
  vec3 sum = vec3(0.0);
  for (uint i = 0u; i < tableWord(${HEADER.punctualCount}u); i++) {
    uint lb = first + i * ${LIGHT_WORDS / 4}u;
    float w = ${f32('lb', PUNCTUAL.disc)};
    if (${u32('lb', PUNCTUAL.kind)} != 2u || !(w > 0.0) || !inCone(direction, vec4(-${vec3f('lb', PUNCTUAL.direction)}, w))) { continue; }
    float weight = 1.0;
    if (lastPdf >= 0.0) { weight = powerHeuristic(lastPdf, 0.5 / (PI * w)); }
    // Its radiance: what arrives on a surface that faces it over π sin² of the half angle
    sum += ${vec3f('lb', PUNCTUAL.intensity)} * (weight / (PI * w * (2.0 - w)));
  }
  return sum;
}

// Takes the path over the surface its ray has hit. lamps: the ways to a light from there (lit() looks along them):
// to a point on a light, in the sky or on an emitting triangle, and to a light without a size. False when the path
// has ended; what lit() finds along the ways still joins its radiance.
bool advance(inout Path path, uint key, uint index, Hit hit, inout Shadow[2] lamps) {
  vec3 origin = path.origin;
  vec3 direction = path.direction;
  uint bounce = scatterings(path.status);
  // The solid the path is within (FEATURE_WITHIN)
  uint solid = within(path.instance);
  // This segment's ray, and after it (+ 1, 2, 3) the shadow rays from its end
  uint segmentKey = hash32(key ^ hash32(index + bounce * 0x9e3779b9u)) & 0xfffffffcu;
  // Fog: inside its box, and not inside solid glass, the path may scatter on the way at 'reach' instead of meeting
  // what it hit. It is free to go every way alike; what arrives there is looked for as at a surface.
  float reach = hit.t;
  bool fogged = false;
  if (${has(FEATURE_FOG)}) {
    uint f = tableWord(${HEADER.fog}u) >> 2u;
    vec2 span = fogSpan(f, origin, direction);
    if (span.x < min(span.y, hit.t) && solid == 0u && !insideGlass(hit, direction)) {
      float meet = span.x - log(1.0 - independent(hash32(key ^ 0x666f6721u), index, bounce)) / ${f32('f', FOG.density)};
      if (meet < min(span.y, hit.t)) {
        reach = meet;
        fogged = true;
      }
    }
  }
  // The rectangles of light the ray crosses before its hit, from the side they shine to: no surface, so the ray goes
  // on, and the camera's own ray does not see them. Weighed against finding the same point from the path's last
  // point, as a hit on an emitting triangle is.
  if (${has(FEATURE_AREA)} && path.lastPdf >= 0.0) {
    // Beyond a pane the path crossed: those before it were found then
    float start = 0.0;
    if (${has(FEATURE_PANES)} && leaving(path.instance) == PANE) { start = uintBitsToFloat(path.triangle); }
    uint first = (tableWord(${HEADER.lights}u) >> 2u) + (tableWord(${HEADER.lightCount}u) - 2u * tableWord(${HEADER.areaCount}u)) * ${LIGHT_WORDS / 4}u;
    for (uint i = 0u; i < 2u * tableWord(${HEADER.areaCount}u); i++) {
      uint lb = first + i * ${LIGHT_WORDS / 4}u;
      vec3 e1 = ${vec3f('lb', EMITTER.edge1)};
      vec3 e2 = ${vec3f('lb', EMITTER.edge2)};
      vec3 pv = cross(direction, e2);
      float det = dot(e1, pv);
      if (!(det > 0.0)) { continue; }
      vec3 s = origin - ${vec3f('lb', EMITTER.corner)};
      float u = dot(s, pv) / det;
      vec3 q = cross(s, e1);
      float v = dot(direction, q) / det;
      float t = dot(e2, q) / det;
      if (!(u >= 0.0 && v >= 0.0 && u + v <= 1.0 && t > start && t < reach)) { continue; }
      vec3 emission = ${vec3f('lb', EMITTER.emission)};
      float lightPdf = luminance(emission) * t * t / (${f32('', HEADER.totalPower)} * -dot(normalize(cross(e1, e2)), direction));
      path.radiance += cameUpon(path.status, path.throughput * emission * powerHeuristic(path.lastPdf, lightPdf));
    }
  }
  // The environment map, where the scene has one: a point on a light is looked for there with the chance skyShare
  uint sky = 0u;
  float skyShare = 0.0;
  if (${has(FEATURE_ENVIRONMENT)}) {
    sky = tableWord(${HEADER.sky}u);
    skyShare = ${f32('', HEADER.skyChance)};
  }
  if (${has(FEATURE_FOG)} && fogged) {
    if (looking) {
      seenColor = vec4(lookTint, 0.0);
      seenNormal = vec4(0.0, 0.0, 0.0, lookReach + reach);
      looking = false;
    }
    // The fog passes on its colour; it sends light every way alike (1 / 4π for each unit of solid angle), and it
    // takes this bounce's numbers, since no surface is met at it
    if (bounce >= params.maxBounces) { return false; }
    vec3 pos = origin + direction * reach;
    uint f = tableWord(${HEADER.fog}u) >> 2u;
    path.throughput *= ${vec3f('f', FOG.color)};
    float phase = 0.25 / PI;
    uint dim = ${rng.DIM_BOUNCE}u + bounce * ${rng.DIMS_PER_BOUNCE}u;
    path.origin = pos;
    path.instance = leavingWithin(NONE, solid);
    path.triangle = NONE;
    float u = random(key, index, dim + ${rng.DIM_LIGHT}u);
    if (${has(FEATURE_ENVIRONMENT)} && u < skyShare) {
      vec4 picked = skySample(sky, random(key, index, dim + ${rng.DIM_LIGHT_U}u), random(key, index, dim + ${rng.DIM_LIGHT_V}u));
      float lightPdf = picked.w * skyShare;
      if (picked.w > 0.0) {
        lamps[0] = Shadow(fromSky(picked.xyz), INF, path.throughput * phase * ${vec3f('', HEADER.environment)} * skyRadiance(sky, picked.xyz) * (powerHeuristic(lightPdf, phase) / lightPdf), segmentKey + 1u);
      }
    } else if (tableWord(${HEADER.lightCount}u) > 0u) {
      if (${has(FEATURE_ENVIRONMENT)}) { u = (u - skyShare) / (1.0 - skyShare); }
      LampPoint lamp = lampPoint(u, random(key, index, dim + ${rng.DIM_LIGHT_U}u), random(key, index, dim + ${rng.DIM_LIGHT_V}u), pos);
      if (lamp.pdf > 0.0) {
        lamps[0] = Shadow(lamp.wi, lamp.dist * (1.0 - 1e-4), path.throughput * phase * lamp.radiance * (powerHeuristic(lamp.pdf, phase) / lamp.pdf), segmentKey + 2u);
      }
    }
    if (${has(FEATURE_PUNCTUAL)}) {
      PunctualPick picked = punctualPick(pos, vec3(0.0), true, random(key, index, dim + ${rng.DIM_LIGHT_V}u));
      if (picked.scale > 0.0) {
        vec4 seen = lampSeen(picked, random(key, index, dim + ${rng.DIM_LIGHT}u), random(key, index, dim + ${rng.DIM_LIGHT_U}u));
        vec3 wi = seen.xyz;
        float amount = picked.scale;
        if (picked.disc > 0.0) {
          // A sun with a size: a direction in its disc, weighed against finding it by the next direction (sunsSeen)
          wi = sunPoint(wi, picked.disc, random(key, index, dim + ${rng.DIM_LIGHT}u), random(key, index, dim + ${rng.DIM_LIGHT_U}u));
          amount *= 2.0 / (2.0 - picked.disc) * powerHeuristic(0.5 / (PI * picked.disc), phase);
        }
        lamps[1] = Shadow(wi, seen.w * (1.0 - 1e-4), path.throughput * phase * picked.light.irradiance * amount, segmentKey + 3u);
      }
    }
    path.direction = everyWay(random(key, index, dim + ${rng.DIM_BSDF_U}u), random(key, index, dim + ${rng.DIM_BSDF_V}u));
    path.lastPdf = phase;
    // A scattering: it counts against maxBounces; no longer seeing the background
    path.status = pathStatus(bounce + 1u, false);
    if (${renders(RENDER.clear)}) { path.status |= ROUGH; }
    if (bounce + 1u >= params.rrStart) {
      vec3 t = path.throughput;
      float survive = min(sqrt(max(max(t.x, t.y), t.z)), 0.95);
      if (!(random(key, index, dim + ${rng.DIM_ROULETTE}u) < survive)) { return false; }
      path.throughput = t / survive;
    }
    return true;
  }
  if (hit.instance == NONE) {
    vec3 arriving = ${vec3f('', HEADER.environment)};
    // The camera's rays, and those that have only gone through glass since, see the background where there is one
    bool backdrop = false;
    if (${has(FEATURE_BACKGROUND)}) { backdrop = tableWord(${HEADER.backdrop}u) != 0u && (bounce == 0u || seesBackground(path.status)); }
    if (backdrop) { arriving = backgroundAt(direction); }
    // As it is before it is weighed against the light's density
    vec3 unweighed = arriving;
    if (${has(FEATURE_ENVIRONMENT)} && sky != 0u) {
      vec3 toSky = skyward(direction);
      if (!backdrop) { arriving *= skyRadiance(sky, toSky); }
      unweighed = arriving;
      if (path.lastPdf >= 0.0) { arriving *= powerHeuristic(path.lastPdf, skyPdf(sky, toSky) * skyShare); }
    }
    if (looking) {
      seenColor = vec4(lookTint * min(unweighed, vec3(1.0)), 0.0);
      looking = false;
    }
    path.radiance += cameUpon(path.status, path.throughput * arriving);
    // (RENDER.clear: not the sun that lit a rough surface through a clear thing, which the way from there has counted)
    if (${has(FEATURE_PUNCTUAL)} && !(${renders(RENDER.clear)} && (path.status & (ROUGH | THROUGH)) == (ROUGH | THROUGH))) { path.radiance += cameUpon(path.status, path.throughput * sunsSeen(path.lastPdf, direction)); }
    return false;
  }
  SurfacePoint sp = surfaceAt(hit, direction);
  // A surface turned inside out is lit from behind (SurfacePoint.turned): the path goes on as though it had met the
  // far side, at the mirrored angle
  vec3 seen = direction;
  if (${has(FEATURE_SIDES)} && sp.turned) {
    sp.ng = -sp.ng;
    sp.ns = -sp.ns;
    sp.coatNormal = -sp.coatNormal;
    seen = reflect(direction, sp.ng);
  }
  vec3 ng = sp.ng;
  if (solid != 0u) {
    // Beyond a pane the path crossed: up to it was taken then
    float already = 0.0;
    if (${has(FEATURE_PANES)} && leaving(path.instance) == PANE) { already = uintBitsToFloat(path.triangle); }
    path.throughput *= leftWithin(solid, hit.t - already);
  }
  // A segment that ends on the back of a solid that scatters inside ran inside it (FEATURE_SCATTER): the path may
  // scatter on the way instead of meeting the surface. Light is not looked for where it scatters (the solid's own
  // surface would hide it); the surface finds it where the path meets it from inside.
  bool scattering = false;
  if (${has(FEATURE_SCATTER)} && !sp.front) {
    vec4 medium = ${vec4f('sp.material', MATERIAL.scatterColor)};
    // What the solid takes from light for each unit of length, scattered or not (the volume's attenuation)
    vec3 sigma = ${vec3f('sp.material', MATERIAL.attenuation)};
    scattering = medium.w > 0.0 && ${f32('sp.material', MATERIAL.transmission)} > 0.0 && ${u32('sp.material', MATERIAL.thin)} == 0u && max(sigma.x, max(sigma.y, sigma.z)) > 0.0;
    if (scattering) {
      vec3 albedo = medium.xyz * medium.w;
      uvec4 maps = ${vec4u('sp.material', MATERIAL.diffuseTransmissionTexture)};
      if (maps.z != 0u) { albedo *= layerAt(maps.z, sp, false).rgb; }
      if (maps.w != 0u) { albedo *= layerAt(maps.w, sp, true).a; }
      float g = ${f32('sp.material', MATERIAL.scatterAnisotropy)};
      // The scatterings in a row so far: lastPdf is -2 - their number after one (a choice no lamp's light is weighed
      // against, as a camera's ray is). Each draws numbers of its own.
      uint events = 0u;
      if (path.lastPdf < -1.5) { events = uint(-path.lastPdf - 1.5); }
      uint mkey = hash32(key ^ 0x6d656469u);
      uint first = ((bounce << 12u) | events) * 8u;
      // A distance by one channel's density, the channel picked by the weight: weighed by the density of the three
      vec3 t = path.throughput;
      if (!(t.x + t.y + t.z > 0.0)) { return false; }
      vec3 chance = t / (t.x + t.y + t.z);
      float u = independent(mkey, index, first);
      uint c = 2u;
      if (u < chance.x) { c = 0u; } else if (u < chance.x + chance.y) { c = 1u; }
      float far = -log(1.0 - independent(mkey, index, first + 1u)) / sigma[c];
      if (far < hit.t) {
        if (looking) {
          seenColor = vec4(lookTint, 0.0);
          seenNormal = vec4(0.0, 0.0, 0.0, lookReach + far);
          looking = false;
        }
        vec3 fall = exp(-sigma * far);
        vec3 weight = t * singleScatter(albedo, g) * sigma * fall / dot(chance, sigma * fall);
        // Roulette by the weight as it will be outside again (radiance inside is larger by the index squared), with no
        // limit below 1: a path in a dense solid scatters hundreds of times
        float ior = ${f32('sp.material', MATERIAL.ior)};
        float survive = min(max(weight.x, max(weight.y, weight.z)) * ior * ior, 1.0);
        if (events + 1u >= ${MEDIUM_EVENTS}u || !(independent(mkey, index, first + 4u) < survive)) { return false; }
        path.throughput = weight / survive;
        path.origin = origin + direction * far;
        path.direction = phaseSample(direction, g, independent(mkey, index, first + 2u), independent(mkey, index, first + 3u));
        path.instance = leavingWithin(NONE, solid);
        path.triangle = NONE;
        path.lastPdf = -3.0 - float(events);
        // Not a surface: the count of those stays (at least 1, since 0 is a path not started); no longer seeing the
        // background
        path.status = pathStatus(max(bounce, 1u), false);
        if (${renders(RENDER.clear)}) { path.status |= ROUGH; }
        return true;
      }
      vec3 fall = exp(-sigma * hit.t);
      path.throughput = t * fall / dot(chance, fall);
    }
  }
  // A light is chosen by what its material emits without the texture, so that is what its density is made of
  float power = luminance(${vec3f('sp.material', MATERIAL.emission)});
  float totalPower = ${f32('', HEADER.totalPower)};

  bool emits = sp.front;
  if (${has(FEATURE_SIDES)}) { emits = (${u32('sp.material', MATERIAL.emittingSides)} & (sp.front ? 1u : 2u)) != 0u; }
  if (emits && power > 0.0) {
    float weight = 1.0;
    if (path.lastPdf >= 0.0) {
      float lightPdf = power * hit.t * hit.t / (totalPower * -dot(ng, seen));
      weight = powerHeuristic(path.lastPdf, lightPdf);
    }
    path.radiance += cameUpon(path.status, path.throughput * sp.emission * weight);
  }
  // Solid glass takes from the light that crosses it, by the length of the way inside (Beer's law). A ray that meets
  // the glass from behind has come that way.
  vec4 glass = vec4(0.0);
  float ior = 1.5;
  bool thin = true;
  if (${has(FEATURE_TRANSMISSION)}) {
    glass = glassOf(sp);
    ior = ${f32('sp.material', MATERIAL.ior)};
    thin = ${u32('sp.material', MATERIAL.thin)} != 0u;
    if (glass.w > 0.0 && !thin && !sp.front && !scattering && solid == 0u) { path.throughput *= exp(-glass.xyz * hit.t); }
  }
  // A pane (FEATURE_PANES): the path crosses it as though it were not there, with the chance it lets light through,
  // and goes on from where it came, beyond it (nearest); else it meets only what the pane reflects. A status of 0 would
  // start the path again: at the first segment it says the path has only gone through glass.
  bool pane = false;
  if (${has(FEATURE_PANES)} && ${u32('sp.material', MATERIAL.thin)} == 2u) {
    float cosine = abs(dot(direction, ng));
    float chance = paneThrough(sp.material, vec3(1.0), cosine).x;
    if (independent(hash32(key ^ hash32(hit.triangle + hit.instance * 0x9e3779b9u)), index, bounce) < chance) {
      // (lookReach stays: the path's origin does too, so the next hit's t has the way up to the pane in it)
      path.throughput *= paneThrough(sp.material, sp.base, cosine) / chance;
      path.instance = leavingWithin(PANE, solid);
      path.triangle = floatBitsToUint(hit.t);
      if (bounce == 0u) { path.status = seeingBackground(path.status); }
      return true;
    }
    path.throughput /= 1.0 - chance;
    pane = true;
  }
  if (looking) {
    lookReach += hit.t;
    if (sp.roughness < GUIDE_ROUGHNESS && (sp.metallic > 0.5 || glass.w > 0.5) && bounce < 7u) {
      lookTint *= sp.base;
    } else {
      seenColor = vec4(lookTint * min(sp.base + sp.emission, vec3(1.0)), (emits && power > 0.0) ? 1.0 : 0.0);
      seenNormal = vec4(sp.ns, lookReach);
      looking = false;
    }
  }
  if (bounce >= params.maxBounces) { return false; }

  Shading shading = shadingAt(sp, glass, ior, thin, seen);
  if (!shading.ok) { return false; }
  vec3 pos = origin + direction * hit.t;
  uint dim = ${rng.DIM_BOUNCE}u + bounce * ${rng.DIMS_PER_BOUNCE}u;
  // Where the path is now, whether it goes on or not: the ways to a light start here too
  path.origin = pos;
  path.instance = leavingWithin(hit.instance, solid);
  path.triangle = hit.triangle;
  // Whether light from the far side of the surface counts: glass lets it through, and so may the diffuse part
  bool farSide = ${has(FEATURE_TRANSMISSION)} && glass.w > 0.0;
  if (${has(FEATURE_DIFFUSE_TRANSMISSION)}) { farSide = farSide || luminance(shading.surface.crosses) > 0.0; }
  if (${has(FEATURE_PANES)} && pane) { farSide = false; }

  // The way the path goes on
  Onward on = onward(shading, random(key, index, dim + ${rng.DIM_LOBE}u), random(key, index, dim + ${rng.DIM_BSDF_U}u), random(key, index, dim + ${rng.DIM_BSDF_V}u), !(${has(FEATURE_PANES)} && pane));

  // A point on a light: in the sky or on an emitting triangle
  float u = random(key, index, dim + ${rng.DIM_LIGHT}u);
  if (${has(FEATURE_ENVIRONMENT)} && u < skyShare) {
    vec4 picked = skySample(sky, random(key, index, dim + ${rng.DIM_LIGHT_U}u), random(key, index, dim + ${rng.DIM_LIGHT_V}u));
    vec3 wi = fromSky(picked.xyz);
    if (picked.w > 0.0 && (dot(wi, ng) > 0.0 || farSide)) {
      Bsdf bsdf = scatter(shading, wi);
      float lightPdf = picked.w * skyShare;
      if (bsdf.pdf > 0.0) {
        lamps[0] = Shadow(wi, INF, path.throughput * bsdf.value * ${vec3f('', HEADER.environment)} * skyRadiance(sky, picked.xyz) * (powerHeuristic(lightPdf, bsdf.pdf) / lightPdf), segmentKey + 1u);
      }
    }
  } else if (tableWord(${HEADER.lightCount}u) > 0u) {
    if (${has(FEATURE_ENVIRONMENT)}) { u = (u - skyShare) / (1.0 - skyShare); }
    LampPoint lamp = lampPoint(u, random(key, index, dim + ${rng.DIM_LIGHT_U}u), random(key, index, dim + ${rng.DIM_LIGHT_V}u), pos);
    if (lamp.pdf > 0.0 && (dot(lamp.wi, ng) > 0.0 || farSide)) {
      Bsdf bsdf = scatter(shading, lamp.wi);
      if (bsdf.pdf > 0.0) {
        lamps[0] = Shadow(lamp.wi, lamp.dist * (1.0 - 1e-4), path.throughput * bsdf.value * lamp.radiance * (powerHeuristic(lamp.pdf, bsdf.pdf) / lamp.pdf), segmentKey + 2u);
      }
    }
  }

  // A point, spot or directional light. Nothing scatters into a light without a size, so the whole weight is here; a
  // sun with a size shares it with the path's next direction (sunsSeen).
  if (${has(FEATURE_PUNCTUAL)}) {
    PunctualPick picked = punctualPick(pos, ng, farSide, random(key, index, dim + ${rng.DIM_LIGHT_V}u));
    // (a lamp with a size: towards a point of it)
    vec4 seen = lampSeen(picked, random(key, index, dim + ${rng.DIM_LIGHT}u), random(key, index, dim + ${rng.DIM_LIGHT_U}u));
    vec3 wi = seen.xyz;
    picked.light.dist = seen.w;
    if (picked.disc > 0.0) { wi = sunPoint(wi, picked.disc, random(key, index, dim + ${rng.DIM_LIGHT}u), random(key, index, dim + ${rng.DIM_LIGHT_U}u)); }
    if ((picked.disc > 0.0 || picked.radius > 0.0) && !farSide && !(dot(wi, ng) > 0.0)) { picked.scale = 0.0; }
    if (picked.scale > 0.0) {
      Bsdf bsdf = scatter(shading, wi);
      float amount = picked.scale;
      if (picked.disc > 0.0) { amount *= 2.0 / (2.0 - picked.disc) * powerHeuristic(0.5 / (PI * picked.disc), bsdf.pdf); }
      if (bsdf.pdf > 0.0) {
        lamps[1] = Shadow(wi, picked.light.dist * (1.0 - 1e-4), path.throughput * bsdf.value * picked.light.irradiance * amount, segmentKey + 3u);
      }
    }
  }

  // A lamp on this side, within the same solid: the solid takes from its light on the way here
  if (solid != 0u) {
    for (uint way = 0u; way < 2u; way++) {
      if (lamps[way].dist < INF && dot(lamps[way].wi, ng) > 0.0) { lamps[way].brings *= leftWithin(solid, lamps[way].dist); }
    }
  }

  // The path goes on its way
  if (!(on.bsdf.pdf > 0.0)) { return false; }
  path.throughput *= on.bsdf.value / on.bsdf.pdf;
  // A path that goes on through glass from the camera, or from glass it reached so, still sees the background
  bool sees = ${has(FEATURE_BACKGROUND)} && on.local.z < 0.0 && (bounce == 0u || seesBackground(path.status));
  uint before = path.status;
  path.status = pathStatus(bounce + 1u, sees);
  if (${renders(RENDER.clear)}) {
    // Rough once the path has left a surface that is not a clear thing or a mirror; through, where it left this one through it
    bool clear = clearThing(sp.material);
    bool mirror = sp.metallic > 0.5 && sp.roughness < 0.1;
    path.status |= (before & ROUGH) | ((clear || mirror) ? 0u : ROUGH) | ((clear && on.local.z < 0.0) ? THROUGH : 0u);
  }
  if (bounce + 1u >= params.rrStart) {
    vec3 t = path.throughput;
    // Inside solid glass radiance is larger by the square of the index and the weight smaller: the roulette judges
    // the weight as it will be outside again
    float outside = 1.0;
    if (${has(FEATURE_TRANSMISSION)} && glass.w > 0.0 && !thin && (sp.front == (on.local.z < 0.0))) { outside = ior * ior; }
    float survive = min(sqrt(max(max(t.x, t.y), t.z) * outside), 0.95);
    if (!(random(key, index, dim + ${rng.DIM_ROULETTE}u) < survive)) { return false; }
    path.throughput = t / survive;
  }
  if (${has(FEATURE_WITHIN)} && on.local.z < 0.0 && ${u32('sp.material', MATERIAL.thin)} == 0u) { path.instance = leavingWithin(hit.instance, across(solid, sp.material, sp.front)); }
  path.direction = on.wi;
  path.lastPdf = on.bsdf.pdf;
  return true;
}

// Adds what the ways to a light bring where nothing is in the way, from where advance() has left the path
void lit(inout Path path, Shadow[2] lamps) {
  uint ways = 1u;
  if (${has(FEATURE_PUNCTUAL)}) { ways = 2u; }
  for (uint way = 0u; way < ways; way++) {
    Shadow lamp = lamps[way];
    if (lamp.key == 0u) { continue; }
    rayKey = lamp.key;
    vec3 brings = lamp.brings;
    if (${has(FEATURE_FOG)}) { brings *= fogThrough(path.origin, lamp.wi, lamp.dist); }
    vec3 open = vec3(1.0);
    // (RENDER.clear: the way to a light without an area goes on through clear things)
    passClear = ${renders(RENDER.clear)} && way == 1u;
    bool partly = ${has(FEATURE_PANES)} || passClear;
    if (partly) {
      open = through(path.origin, lamp.wi, lamp.dist, leaving(path.instance), path.triangle);
    } else if (occluded(path.origin, lamp.wi, lamp.dist, leaving(path.instance), path.triangle)) {
      open = vec3(0.0);
    }
    passClear = false;
    if (partly) { path.radiance += brings * open; } else if (open.x > 0.0) { path.radiance += brings; }
  }
}

bool finite(vec3 v) {
  return all(notEqual(floatBitsToUint(v) & uvec3(0x7f800000u), uvec3(0x7f800000u)));
}
`;
