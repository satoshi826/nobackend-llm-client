import { CAUSTIC_BALLS, FEATURE_CAUSTIC_LAMPS, FEATURE_DISPERSION, FEATURE_ENVIRONMENT, FEATURE_FOG, FEATURE_LENS, FEATURE_PANES, FEATURE_PUNCTUAL, FEATURE_SIDES, FEATURE_TRANSMISSION, LIGHT_WORDS } from '../../prepare.ts';
import { WAVELENGTHS } from '../../spectrum.ts';
import { SHADING } from './path.ts';
import { GATHER_CELLS } from './photons.ts';
import { GROUP, has } from './storage.ts';

/** Units of the light's kernel's sums to a unit of radiance */
export const SPLAT_UNIT = 1024;

/**
 * The light's kernel: a path from a lamp towards the links (mirrors and clear glass); every surface it meets after
 * the first link is joined to the eye and added to the pixel it shows in. The sums are whole numbers (SPLAT_UNIT to a
 * unit of radiance, rounded up or down by chance so that nothing is lost, 64 bits for each colour), added atomically:
 * the order paths arrive in does not change them, so the image is the same bits every time.
 *
 * At the first rough surface after links it leaves a photon (leavePhoton), which the paths of the eye gather. A round
 * is aim.paths paths; a stretch of rounds (GATHER_PHOTONS) goes before the samples with their numbers, which gather
 * its photons, and the photons' grid is emptied for each.
 *
 * Of the uniform block, firstRound is the stretch's first round and sliceStart the dispatch's first path, counted
 * from the stretch's.
 */
export const LIGHT = /* wgsl */ `
struct Aim {
  paths: u32,
}
@group(1) @binding(0) var<storage, read_write> splats: array<atomic<u32>>;
@group(1) @binding(1) var<uniform> aim: Aim;
const SPLAT_UNIT = ${SPLAT_UNIT}.0;

// A direction as octahedral coordinates, two 16-bit numbers
fn octOf(direction: vec3f) -> u32 {
  var e = direction.xy / (abs(direction.x) + abs(direction.y) + abs(direction.z));
  if (direction.z < 0.0) { e = (1.0 - abs(e.yx)) * select(vec2f(-1.0), vec2f(1.0), e >= vec2f(0.0)); }
  return pack2x16snorm(e);
}

// The cells' buffer word by word, for the photons (GATHER_CELLS): the words of a cell are high, low, count, owner, red,
// green, blue, unused, sum
@group(1) @binding(2) var<storage, read_write> cellWords: array<atomic<u32>>;

// Leaves the photon of the stretch's path 'nth' at a rough surface (gathered), after 'links' links: in the slot of its
// cube, with a key that is the same for none of the stretch's others, and in its own cell. Where a path lands has
// nothing to do with its number, so each photon in a slot is as likely as another to have the largest key.
fn leavePhoton(nth: u32, pos: vec3f, toLight: vec3f, ng: vec3f, flux: vec3f, links: u32) {
  let slot = gatherSlot(vec3i(floor(pos / params.radius)));
  let cell = (params.gridBase + slot / 3u) * 12u;
  // The slot's two words: sum.xy, sum.zw, or owner and unused
  var pair = vec2u(8u, 9u);
  if (slot % 3u == 1u) { pair = vec2u(10u, 11u); } else if (slot % 3u == 2u) { pair = vec2u(3u, 7u); }
  atomicMax(&cellWords[cell + pair.x], hash32(nth));
  atomicAdd(&cellWords[cell + pair.y], 1u);
  let at = (params.gridBase + ${GATHER_CELLS}u + nth) * 12u;
  atomicStore(&cellWords[at + 3u], octOf(toLight));
  atomicStore(&cellWords[at + 4u], bitcast<u32>(flux.x));
  atomicStore(&cellWords[at + 5u], bitcast<u32>(flux.y));
  atomicStore(&cellWords[at + 6u], bitcast<u32>(flux.z));
  atomicStore(&cellWords[at + 7u], octOf(ng));
  atomicStore(&cellWords[at + 8u], bitcast<u32>(pos.x));
  atomicStore(&cellWords[at + 9u], bitcast<u32>(pos.y));
  atomicStore(&cellWords[at + 10u], bitcast<u32>(pos.z));
  atomicStore(&cellWords[at + 11u], lightWave | (links << 8u));
}

// A direction from a point towards the links: a ball picked by the solid angle it fills and a direction in its cone,
// each as likely as another. The direction's density is the number of cones it is in over the sum of their solid
// angles; solid is 1 over that.
struct Aimed {
  direction: vec3f,
  solid: f32,
}
fn aimFrom(start: vec3f, pick: f32, u1: f32, u2: f32) -> Aimed {
  let balls = linkBalls();
  var cones: array<vec4f, ${CAUSTIC_BALLS}>;
  var sum = 0.0;
  for (var i = 0u; i < balls.x; i++) {
    cones[i] = coneTo(start, tables[balls.y + i]);
    sum += cones[i].w;
  }
  var left = pick * sum;
  var picked = 0u;
  for (; picked + 1u < balls.x; picked++) {
    if (left < cones[picked].w) { break; }
    left -= cones[picked].w;
  }
  let cone = cones[picked];
  let z = 1.0 - u1 * cone.w;
  let ring = sqrt(max(0.0, 1.0 - z * z));
  let direction = around(cone.xyz, vec3f(ring * cos(2.0 * PI * u2), ring * sin(2.0 * PI * u2), z));
  var count = 0u;
  for (var i = 0u; i < balls.x; i++) { count += u32(i == picked || inCone(direction, cones[i])); }
  return Aimed(direction, 2.0 * PI * sum / f32(count));
}

// A surface as the path's kernel would have it for a ray that arrived along 'direction'
struct Shaded {
  ok: bool,
  surface: Surface,
  tangent: vec3f,
  bitangent: vec3f,
  ns: vec3f,
  ng: vec3f,
  wo: vec3f,
  bent: bool,
  link: bool,
  glass: vec4f,
  thin: bool,
  front: bool,
}

fn shadeFor(hit: Hit, direction: vec3f) -> Shaded {
  var out: Shaded;
  out.ok = false;
  let sp = surfaceAt(hit, direction);
  let ng = sp.ng;
  var ns = sp.ns;
  var glass = vec4f(0.0);
  var ior = 1.5;
  var thin = true;
  if (${has(FEATURE_TRANSMISSION)}) {
    glass = glassOf(sp);
    ior = tables[sp.material + 5u].x;
    thin = bitcast<u32>(tables[sp.material + 5u].y) != 0u;
  }
  if (${has(FEATURE_DISPERSION)} && lightWave > 0u) {
    let spread = tables[sp.material + 13u].w;
    if (spread > 0.0) { ior = max(ior + 2.0 * spread * WAVELENGTHS[lightWave - 1u].w, 1.0001); }
  }
  out.ng = ng;
  out.glass = glass;
  out.thin = thin;
  out.front = sp.front;
  out.link = causticLink(sp.material);
${SHADING('return out;')}
  out.ok = true;
  out.surface = surface;
  out.tangent = tangent;
  out.bitangent = bitangent;
  out.ns = ns;
  out.wo = wo;
  out.bent = bent;
  return out;
}

fn splat(pixel: u32, value: vec3f, noise: u32) {
  for (var c = 0u; c < 3u; c++) {
    let v = u32(min(value[c] * SPLAT_UNIT, 4.0e9) + f32(hash32(noise + c) >> 8u) / 16777216.0);
    let before = atomicAdd(&splats[pixel * 8u + c], v);
    if (before + v < before) { atomicAdd(&splats[pixel * 8u + 4u + c], 1u); }
  }
}

// A line from outside the scene going 'direction' through the disc a links' ball shows it, the ball picked by its
// area: where it starts (xyz), and the area over the number of the discs it passes through (w; 1 / sunDensity)
fn acrossBalls(direction: vec3f, pick: f32, u1: f32, u2: f32) -> vec4f {
  let balls = linkBalls();
  var area = 0.0;
  for (var i = 0u; i < balls.x; i++) { area += tables[balls.y + i].w * tables[balls.y + i].w; }
  var left = pick * area;
  var picked = 0u;
  for (; picked + 1u < balls.x; picked++) {
    let r = tables[balls.y + picked].w;
    if (left < r * r) { break; }
    left -= r * r;
  }
  let ball = tables[balls.y + picked];
  let r = ball.w * sqrt(u1);
  let on = ball.xyz + around(direction, vec3f(r * cos(2.0 * PI * u2), r * sin(2.0 * PI * u2), 0.0));
  var count = 0u;
  for (var i = 0u; i < balls.x; i++) {
    let off = on - tables[balls.y + i].xyz;
    let across = off - direction * dot(off, direction);
    count += u32(i == picked || dot(across, across) <= tables[balls.y + i].w * tables[balls.y + i].w);
  }
  return vec4f(on - direction * (tables[1].y * 1.0e5 + ball.w), PI * area / f32(count));
}

@compute @workgroup_size(${GROUP})
fn light(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.sliceCount) { return; }
  let nth = params.sliceStart + id.x;
  let round = params.firstRound + nth / aim.paths;
  let key = pixelKey(params.seed ^ 0x6c696768u, params.frame, nth % aim.paths);
  // What the path is made of is drawn from one sequence (random) for all the paths of all rounds, the path's number
  // in it its index: the paths of a round, and the rounds, fill the lamps and the directions evenly. By dimension:
  // the point on the lamp or the direction from a point (0, 1), the lamp (2), the ball (3; from an emitting
  // triangle 6), the direction from an emitting triangle (4, 5); then at each link a direction (+ 0, 1), the lobe
  // (+ 2), whether the path goes on (+ 3), a point on the lens (+ 4, 5), the wavelength (+ 6) and where the fog
  // scatters the path before it (+ 7; from there a direction + 0, 1). The numbers are
  // 32 bits: each block of rounds that fills them draws from a sequence of its own.
  let block = 0xffffffffu / aim.paths;
  let sequence = pixelKey(params.seed ^ 0x6c696768u, params.frame, NONE - round / block);
  let sample = round % block * aim.paths + nth % aim.paths;
  cutoffs = 0u;

  // A lamp: a light without a size, the environment map's picture where it is one (SKY_LAMP_PEAK), or where those
  // are covered an emitting triangle (a rectangle of light is two)
  let lightCount = tableWord(3u);
  let lights = tableWord(2u) >> 2u;
  let extent = tables[1].y * 1.0e5;
  let triangleShare = tables[1].x * (1.0 - tables[1].z);
  let trianglePower = select(0.0, PI * triangleShare, lightCount > 0u && ${has(FEATURE_CAUSTIC_LAMPS)});
  var pointPower = 0.0;
  if (${has(FEATURE_PUNCTUAL)}) {
    for (var i = 0u; i < tableWord(7u); i++) { pointPower += lampPower(lights + (lightCount + i) * ${LIGHT_WORDS / 4}u, extent); }
  }
  var sky = 0u;
  var skyPower = 0.0;
  if (${has(FEATURE_ENVIRONMENT)}) {
    sky = tableWord(15u);
    if (sky != 0u) { skyPower = tables[tableWord(19u) >> 2u].z; }
  }
  let total = trianglePower + pointPower + skyPower;
  if (!(total > 0.0)) { return; }
  let u = random(sequence, sample, 2u) * total;
  let u1 = random(sequence, sample, 0u);
  let u2 = random(sequence, sample, 1u);
  var origin: vec3f;
  var direction: vec3f;
  var beta: vec3f;
  // A point or spot light's range (0: none), whether the lamp is one, and whether it is a light without a size
  var range = 0.0;
  var point = false;
  var punctual = false;
  // The density with which the path is made (lampDensity; from a light without a size, punctualDensity times the
  // density of looking for the light from the first link)
  var density = 0.0;
  // The share of the lamp's light the photons carry (gatherSkyShare)
  var gather = 1.0;
  if (u < pointPower) {
    punctual = true;
    var left = u;
    var lb = 0u;
    var power = 0.0;
    for (var i = 0u; i < tableWord(7u); i++) {
      lb = lights + (lightCount + i) * ${LIGHT_WORDS / 4}u;
      power = lampPower(lb, extent);
      if (left < power) { break; }
      left -= power;
    }
    let axis = tables[lb + 1u];
    let cone = tables[lb + 2u];
    let color = tables[lb + 3u].xyz * (total / power);
    if (bitcast<u32>(cone.w) == 2u) {
      // The sun: from outside the scene, through the disc a links' ball shows it; one with a size from a direction in
      // its own disc (4, 5), its paths weighed by the density they are made with, as an emitting triangle's
      direction = axis.xyz;
      if (cone.x > 0.0) { direction = -sunPoint(-axis.xyz, cone.x, random(sequence, sample, 4u), random(sequence, sample, 5u)); }
      let line = acrossBalls(direction, random(sequence, sample, 3u), u1, u2);
      origin = line.xyz;
      beta = color * line.w;
      if (cone.x > 0.0) {
        beta *= 2.0 / (2.0 - cone.x);
        density = sizedSunDensity(lb, origin, direction);
        punctual = false;
      }
    } else {
      origin = tables[lb].xyz;
      let aimed = aimFrom(origin, random(sequence, sample, 3u), u1, u2);
      direction = aimed.direction;
      let cosine = dot(direction, axis.xyz);
      var share = aimed.solid;
      if (cone.y > cone.x) { share *= smoothstep(cone.x, cone.y, cosine); } else if (!(cosine > cone.x)) { share = 0.0; }
      beta = color * share;
      range = axis.w;
      point = true;
    }
  } else if (${has(FEATURE_ENVIRONMENT)} && u < pointPower + skyPower) {
    // The sky's picture: a direction by its table (4, 5), then as the sun
    let picked = skySample(sky, random(sequence, sample, 4u), random(sequence, sample, 5u));
    if (!(picked.w > 0.0)) { return; }
    direction = -fromSky(picked.xyz);
    let line = acrossBalls(direction, random(sequence, sample, 3u), u1, u2);
    origin = line.xyz;
    let chance = picked.w * skyPower / total;
    density = chance / line.w;
    beta = tables[2].xyz * skyRadiance(sky, picked.xyz) * (line.w / chance);
    gather = gatherSkyShare(picked.w);
  } else {
    let chance = (u - pointPower - skyPower) / trianglePower;
    var lo = 0u;
    var hi = lightCount - 1u;
    for (var halving = 0u; halving < 32u && lo < hi; halving++) {
      let mid = (lo + hi) >> 1u;
      if (chance < tables[lights + mid * ${LIGHT_WORDS / 4}u].w) { hi = mid; } else { lo = mid + 1u; }
    }
    let lb = lights + lo * ${LIGHT_WORDS / 4}u;
    let le1 = tables[lb + 1u].xyz;
    let le2 = tables[lb + 2u].xyz;
    let su = sqrt(u1);
    let material = bitcast<u32>(tables[lb + 3u].w) >> 2u;
    let radiance = lampAt(material, bitcast<u32>(tables[lb + 2u].w), su * (1.0 - u2), su * u2);
    let on = tables[lb].xyz + le1 * (su * (1.0 - u2)) + le2 * (su * u2);
    let aimed = aimFrom(on, random(sequence, sample, 6u), random(sequence, sample, 4u), random(sequence, sample, 5u));
    direction = aimed.direction;
    let n = normalize(cross(le1, le2));
    let cosine = dot(n, direction);
    density = lampDensity(on, direction, cosine, luminance(tables[lb + 3u].xyz));
    var sides = 1u;
    if (${has(FEATURE_SIDES)}) { sides = bitcast<u32>(tables[material + 5u].w); }
    if ((sides & select(2u, 1u, cosine > 0.0)) == 0u) { return; }
    origin = on + n * (sign(cosine) * tables[1].y);
    beta = radiance * (abs(cosine) * aimed.solid * triangleShare / luminance(tables[lb + 3u].xyz) * (total / trianglePower));
  }
  if (!(max(beta.x, max(beta.y, beta.z)) > 0.0)) { return; }

  var skipInstance = NONE;
  var skipTriangle = NONE;
  let film = 4.0 * length(params.camRight) * length(params.camUp);
  let start = origin;
  // Whether a ray of the path passed a surface with one side (sideAt): then the path is not in the picture
  var sided = false;
  // Whether the path has met only links so far
  var straight = true;
  // links: the surfaces passed so far
  for (var links = 0u; links < params.maxBounces; links++) {
    rayKey = hash32(key ^ hash32(round + (links + 1u) * 0x9e3779b9u)) & 0xfffffffcu;
    var hit = closest(origin, direction, INF, skipInstance, skipTriangle);
    if (${has(FEATURE_SIDES)}) { sided = sideAt < hit.t; }
    // Fog (FEATURE_FOG), as the path's kernel takes it: the path may scatter at 'meet' along the ray instead of meeting
    // what it hit. gone: how far along the ray the last pane crossed is; earlier: whether a surface with one side was
    // passed before that pane.
    var meet = INF;
    var gone = 0.0;
    var earlier = false;
    if (${has(FEATURE_FOG)}) {
      let f = tableWord(18u) >> 2u;
      let span = fogSpan(f, origin, direction);
      if (span.x < span.y) {
        let at = span.x - log(1.0 - random(sequence, sample, 15u + links * 8u)) / tables[f].w;
        if (at < span.y) { meet = at; }
      }
    }
    // Panes (FEATURE_PANES), as the path's kernel takes them: crossed as though they were not there, with the chance
    // each lets light through; one not crossed only reflects
    var pane = false;
    if (${has(FEATURE_PANES)}) {
      for (var crossed = 0u; crossed < 16u && hit.instance != NONE; crossed++) {
        if (${has(FEATURE_FOG)} && meet < gone + hit.t) { break; }
        let sp = surfaceAt(hit, direction);
        if (bitcast<u32>(tables[sp.material + 5u].y) != 2u) { break; }
        let cosine = abs(dot(direction, sp.ng));
        let chance = paneThrough(sp.material, vec3f(1.0), cosine).x;
        if (!(independent(hash32(key ^ hash32(hit.triangle + hit.instance * 0x9e3779b9u)), sample, links) < chance)) {
          beta /= 1.0 - chance;
          pane = true;
          break;
        }
        beta *= paneThrough(sp.material, sp.base, cosine) / chance;
        if (${has(FEATURE_FOG)}) {
          gone += hit.t;
          earlier = sided;
        }
        origin += direction * hit.t;
        hit = closest(origin, direction, INF, hit.instance, hit.triangle);
        if (${has(FEATURE_SIDES)}) { sided = sided || sideAt < hit.t; }
      }
    }
    if (${has(FEATURE_FOG)} && meet < gone + hit.t && !insideGlass(hit, direction)) {
      // A scattering in the fog: a rough surface that sends light every way alike (1 / 4π for each unit of solid
      // angle) and passes on the fog's colour. Not where a surface with one side was passed before it, and a lamp's
      // light that scatters before any link is the path's kernel's alone.
      if (${has(FEATURE_SIDES)} && (earlier || sideAt < meet - gone)) { break; }
      if (links == 0u) { break; }
      let f = tableWord(18u) >> 2u;
      let pos = origin + direction * (meet - gone);
      let before = max(beta.x, max(beta.y, beta.z));
      beta *= tables[f + 2u].xyz;
      let phase = 0.25 / PI;
      // Joined to the eye, as at a surface below: the light shafts
      var eye = params.camPos;
      var offset = vec3f(0.0);
      if (${has(FEATURE_LENS)}) {
        offset = lensPoint(random(sequence, sample, 12u + links * 8u), random(sequence, sample, 13u + links * 8u));
        eye += offset;
      }
      let toEye = eye - pos;
      let dist = length(toEye);
      let we = toEye / dist;
      let depth = -dot(toEye, params.camForward);
      if (depth > 0.0) {
        var across = -dot(toEye, params.camRight) / (dot(params.camRight, params.camRight) * depth);
        var down = dot(toEye, params.camUp) / (dot(params.camUp, params.camUp) * depth);
        if (${has(FEATURE_LENS)}) {
          across += dot(offset, params.camRight) / (dot(params.camRight, params.camRight) * params.focus);
          down -= dot(offset, params.camUp) / (dot(params.camUp, params.camUp) * params.focus);
        }
        let px = (across + 1.0) * 0.5;
        let py = (1.0 + down) * 0.5;
        if (px >= 0.0 && px < 1.0 && py >= 0.0 && py < 1.0) {
          rayKey += 1u;
          var open = false;
          var panes = vec3f(1.0);
          if (${has(FEATURE_PANES)}) {
            panes = through(pos, we, dist * (1.0 - 1e-4), NONE, NONE);
            open = any(panes > vec3f(0.0));
          } else {
            open = !occluded(pos, we, dist * (1.0 - 1e-4), NONE, NONE);
          }
          if (${has(FEATURE_SIDES)} && sideAt < dist * (1.0 - 1e-4)) { open = false; }
          if (open) {
            let cosEye = depth / dist;
            let weight = causticWeight(eyeBits(pos, phase), density);
            let value = beta * panes * (phase * weight * fogThrough(pos, we, dist) / (dist * dist * cosEye * cosEye * cosEye * film));
            let pixel = min(u32(py * f32(params.height)), params.height - 1u) * params.width + min(u32(px * f32(params.width)), params.width - 1u);
            if (finite(value)) { splat(pixel, value, rayKey ^ 0x51ed27u); }
          }
        }
      }
      straight = false;
      // It goes on with the chance its light is kept at, every way alike
      let dim = 8u + links * 8u;
      let keep = clamp(max(beta.x, max(beta.y, beta.z)) / before, 0.05, 1.0);
      if (!(random(sequence, sample, dim + 3u) < keep)) { break; }
      beta /= keep;
      let z = 1.0 - 2.0 * random(sequence, sample, dim);
      let r = sqrt(max(0.0, 1.0 - z * z));
      let phi = 2.0 * PI * random(sequence, sample, dim + 1u);
      origin = pos;
      direction = vec3f(r * cos(phi), r * sin(phi), z);
      skipInstance = NONE;
      skipTriangle = NONE;
      continue;
    }
    if (hit.instance == NONE || sided) { break; }
    if (${has(FEATURE_DISPERSION)} && lightWave == 0u && tables[materialAt(instanceAt(hit.instance), hit.triangle) + 13u].w > 0.0) {
      // Glass that bends colours apart: from here on the path carries one wavelength, picked as the path's kernel
      // picks it, and its weight
      lightWave = 1u + min(u32(random(sequence, sample, 14u + links * 8u) * ${WAVELENGTHS.length}.0), ${WAVELENGTHS.length - 1}u);
      beta *= WAVELENGTHS[lightWave - 1u].xyz;
    }
    let pos = origin + direction * hit.t;
    let toLight = -direction;
    let a = shadeFor(hit, direction);
    if (a.glass.w > 0.0 && !a.thin && !a.front) { beta *= exp(-a.glass.xyz * hit.t); }
    let cosIn = max(abs(dot(toLight, a.ng)), 1e-4);
    if (links == 0u && point) {
      // As punctualAt has a point's light: none past its range, and no brighter than at 10 cm
      let far = distance(start, pos);
      if (range > 0.0) {
        let fade = clamp(1.0 - pow(far / range, 4.0), 0.0, 1.0);
        beta *= fade * fade;
      }
      beta *= min(1.0, far * far / 0.01);
    }
    if (links >= 1u && !a.link) {
      // Joined to the eye: the pixel the point shows in, and what the path's kernel would make of this light there.
      // With a lens, to a point of it: the pixel is where the ray from there through the point meets the plane kept
      // sharp, as the pinhole sees that place.
      var eye = params.camPos;
      var offset = vec3f(0.0);
      if (${has(FEATURE_LENS)}) {
        offset = lensPoint(random(sequence, sample, 12u + links * 8u), random(sequence, sample, 13u + links * 8u));
        eye += offset;
      }
      let toEye = eye - pos;
      let dist = length(toEye);
      let we = toEye / dist;
      let depth = -dot(toEye, params.camForward);
      if (depth > 0.0) {
        var across = -dot(toEye, params.camRight) / (dot(params.camRight, params.camRight) * depth);
        var down = dot(toEye, params.camUp) / (dot(params.camUp, params.camUp) * depth);
        if (${has(FEATURE_LENS)}) {
          across += dot(offset, params.camRight) / (dot(params.camRight, params.camRight) * params.focus);
          down -= dot(offset, params.camUp) / (dot(params.camUp, params.camUp) * params.focus);
        }
        let px = (across + 1.0) * 0.5;
        let py = (1.0 + down) * 0.5;
        if (px >= 0.0 && px < 1.0 && py >= 0.0 && py < 1.0) {
          let c = shadeFor(hit, -we);
          if (c.ok) {
            let bsdf = scatter(c.surface, c.tangent, c.bitangent, c.ns, c.ng, c.bent, c.wo, toLight);
            rayKey += 1u;
            var open = false;
            var panes = vec3f(1.0);
            if (bsdf.pdf > 0.0) {
              if (${has(FEATURE_PANES)}) {
                panes = through(pos, we, dist * (1.0 - 1e-4), hit.instance, hit.triangle);
                open = any(panes > vec3f(0.0));
              } else {
                open = !occluded(pos, we, dist * (1.0 - 1e-4), hit.instance, hit.triangle);
              }
            }
            // The way to the eye passed a surface with one side: as a ray of the path that did
            if (${has(FEATURE_SIDES)} && sideAt < dist * (1.0 - 1e-4)) { open = false; }
            if (open) {
              let cosEye = depth / dist;
              let weight = causticWeight(eyeBits(pos, bsdf.pdf), density);
              var value = beta * bsdf.value * (abs(dot(we, c.ng)) * weight / (cosIn * dist * dist * cosEye * cosEye * cosEye * film));
              if (${has(FEATURE_PANES)}) { value *= panes; }
              if (${has(FEATURE_FOG)}) { value *= fogThrough(pos, we, dist); }
              let pixel = min(u32(py * f32(params.height)), params.height - 1u) * params.width + min(u32(px * f32(params.width)), params.width - 1u);
              if (finite(value)) { splat(pixel, value, rayKey ^ 0x51ed27u); }
            }
          }
        }
      }
    }
    if (!a.link) {
      // The first rough surface after links: the photon is left here for the paths that see it through links
      if (straight && links >= 1u && a.ok) { leavePhoton(nth, pos, toLight, a.ng, beta * gather, links); }
      straight = false;
    }
    // A lamp's light that meets a rough surface first is the path's kernel's alone
    if (!a.ok || (links == 0u && !a.link)) { break; }
    let dim = 8u + links * 8u;
    let wiLocal = sampleBsdf(a.surface, a.wo, random(sequence, sample, dim + 2u), random(sequence, sample, dim), random(sequence, sample, dim + 1u));
    if (wiLocal.z == 0.0 || (${has(FEATURE_PANES)} && pane && wiLocal.z < 0.0)) { break; }
    var wi = a.tangent * wiLocal.x + a.bitangent * wiLocal.y + a.ns * wiLocal.z;
    let above = dot(wi, a.ng);
    if (!(above * wiLocal.z > 0.0)) {
      if (!(a.bent && above != 0.0)) { break; }
      wi -= a.ng * (2.0 * above);
    }
    let sampled = scatter(a.surface, a.tangent, a.bitangent, a.ns, a.ng, a.bent, a.wo, wi);
    if (!(sampled.pdf > 0.0)) { break; }
    // What the path's kernel makes of light from toLight for a ray that arrived against wi: its own surface there
    let b = shadeFor(hit, -wi);
    if (!b.ok) { break; }
    let back = scatter(b.surface, b.tangent, b.bitangent, b.ns, b.ng, b.bent, b.wo, toLight);
    // From a light without a size: what the path's kernel's density of looking for it from this first link is
    // weighed against (punctualDensity)
    if (links == 0u && punctual) { density = back.pdf * select(sunDensity(pos, direction), aimDensity(start, direction) / dot(pos - start, pos - start), point); }
    let before = max(beta.x, max(beta.y, beta.z));
    beta *= back.value * (abs(dot(wi, b.ng)) / (cosIn * sampled.pdf));
    // Past the first link a path goes on with the chance its light is kept at
    if (links >= 1u) {
      let keep = clamp(max(beta.x, max(beta.y, beta.z)) / before, 0.05, 1.0);
      if (!(random(sequence, sample, dim + 3u) < keep)) { break; }
      beta /= keep;
    }
    origin = pos;
    direction = wi;
    skipInstance = hit.instance;
    skipTriangle = hit.triangle;
  }
  if (cutoffs > 0u) { atomicAdd(&state.cutoff, cutoffs); }
}
`;
