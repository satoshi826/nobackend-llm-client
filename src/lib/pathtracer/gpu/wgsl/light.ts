import { BALL, BALLS, EMITTER, FOG, HEADER, LIGHT_WORDS, MATERIAL, PUNCTUAL } from '../../layout.ts';
import { CAUSTIC_BALLS, FEATURE_AIMS, FEATURE_CAUSTIC_LAMPS, FEATURE_DISPERSION, FEATURE_ENVIRONMENT, FEATURE_FOG, FEATURE_PANES, FEATURE_PUNCTUAL, FEATURE_SIDES, FEATURE_TRANSMISSION, FEATURE_WITHIN } from '../../prepare.ts';
import { WAVELENGTHS } from '../../spectrum.ts';
import { declared, LIGHT_GROUP } from './bindings.ts';
import { GATHER_SLOTS, PHOTON, PHOTON_WORDS, SLOT, SLOT_WORDS } from './photons.ts';
import { GROUP, RENDER, f32, has, plus, renders, u32, vec3f, vec4f } from './storage.ts';

/** Units of the light's kernel's sums to a unit of radiance */
export const SPLAT_UNIT = 1024;
/** Words of a pixel's sums, and where the low and the high 32 bits of its three sums (r, g, b) start in them */
export const SUM_WORDS = 8;
export const SUM = { low: 0, high: 4 } as const;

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
${declared(LIGHT_GROUP, 'splats')}
${declared(LIGHT_GROUP, 'aim')}
const SPLAT_UNIT = ${SPLAT_UNIT}.0;

// A direction as octahedral coordinates, two 16-bit numbers
fn octOf(direction: vec3f) -> u32 {
  var e = direction.xy / (abs(direction.x) + abs(direction.y) + abs(direction.z));
  if (direction.z < 0.0) { e = (1.0 - abs(e.yx)) * select(vec2f(-1.0), vec2f(1.0), e >= vec2f(0.0)); }
  return pack2x16snorm(e);
}

// The photons' buffer (photons.ts), as this kernel writes it
${declared(LIGHT_GROUP, 'photonsOut')}

// Leaves the photon of the stretch's path 'nth' at a rough surface (gathered), after 'links' links: in the slot of its
// cube, with a key that is the same for none of the stretch's others, and in its own words. Where a path lands has
// nothing to do with its number, so each photon in a slot is as likely as another to have the largest key.
fn leavePhoton(nth: u32, pos: vec3f, toLight: vec3f, ng: vec3f, flux: vec3f, links: u32) {
  let slot = gatherSlot(vec3i(floor(pos / params.radius))) * ${SLOT_WORDS}u;
  atomicMax(&photonsOut[${plus('slot', SLOT.key)}], hash32(nth));
  atomicAdd(&photonsOut[${plus('slot', SLOT.count)}], 1u);
  let at = ${GATHER_SLOTS * SLOT_WORDS}u + nth * ${PHOTON_WORDS}u;
  atomicStore(&photonsOut[${plus('at', PHOTON.position)}], bitcast<u32>(pos.x));
  atomicStore(&photonsOut[${plus('at', PHOTON.position + 1)}], bitcast<u32>(pos.y));
  atomicStore(&photonsOut[${plus('at', PHOTON.position + 2)}], bitcast<u32>(pos.z));
  atomicStore(&photonsOut[${plus('at', PHOTON.carried)}], lightWave | (links << 8u) | (aimedAt << 16u));
  atomicStore(&photonsOut[${plus('at', PHOTON.flux)}], bitcast<u32>(flux.x));
  atomicStore(&photonsOut[${plus('at', PHOTON.flux + 1)}], bitcast<u32>(flux.y));
  atomicStore(&photonsOut[${plus('at', PHOTON.flux + 2)}], bitcast<u32>(flux.z));
  atomicStore(&photonsOut[${plus('at', PHOTON.toLight)}], octOf(toLight));
  atomicStore(&photonsOut[${plus('at', PHOTON.normal)}], octOf(ng));
}

// The ball the path is aimed at
var<private> aimedAt: u32;

// A direction from a point towards the links: a ball picked by the solid angle it fills times its share (aimShare)
// and a direction in its cone, each as likely as another. The direction's density is aimDensity; solid is 1 over
// that.
struct Aimed {
  direction: vec3f,
  solid: f32,
}
fn aimFrom(start: vec3f, pick: f32, u1: f32, u2: f32) -> Aimed {
  let balls = linkBalls();
  var cones: array<vec4f, ${CAUSTIC_BALLS}>;
  var sum = 0.0;
  for (var i = 0u; i < balls.x; i++) {
    cones[i] = coneTo(start, ${vec4f('balls.y + i', BALL.centre)});
    sum += cones[i].w * aimShare(i);
  }
  var left = pick * sum;
  var picked = 0u;
  for (; picked + 1u < balls.x; picked++) {
    let part = cones[picked].w * aimShare(picked);
    if (left < part) { break; }
    left -= part;
  }
  aimedAt = picked;
  let cone = cones[picked];
  let z = 1.0 - u1 * cone.w;
  let ring = sqrt(max(0.0, 1.0 - z * z));
  let direction = around(cone.xyz, vec3f(ring * cos(2.0 * PI * u2), ring * sin(2.0 * PI * u2), z));
  var covered = 0.0;
  for (var i = 0u; i < balls.x; i++) {
    if (i == picked || inCone(direction, cones[i])) { covered += aimShare(i); }
  }
  return Aimed(direction, 2.0 * PI * sum / covered);
}

// A surface the path meets, for a ray that arrived along 'direction': its shading as the path's kernel would have it
// with the path's wavelength, whether it is a link, its glass, whether that is a thin wall, and whether the ray met
// its front
struct Met {
  shading: Shading,
  link: bool,
  glass: vec4f,
  thin: bool,
  front: bool,
}

fn surfaceMet(hit: Hit, direction: vec3f) -> Met {
  let sp = surfaceAt(hit, direction);
  var glass = vec4f(0.0);
  var ior = 1.5;
  var thin = true;
  if (${has(FEATURE_TRANSMISSION)}) {
    glass = glassOf(sp);
    ior = ${f32('sp.material', MATERIAL.ior)};
    thin = ${u32('sp.material', MATERIAL.thin)} != 0u;
  }
  if (${has(FEATURE_DISPERSION)} && lightWave > 0u) {
    let spread = ${f32('sp.material', MATERIAL.dispersionSpread)};
    if (spread > 0.0) { ior = max(ior + 2.0 * spread * WAVELENGTHS[lightWave - 1u].w, 1.0001); }
  }
  return Met(shadingAt(sp, glass, ior, thin, direction), causticLink(sp.material), glass, thin, sp.front);
}

fn splat(pixel: u32, value: vec3f, noise: u32) {
  for (var c = 0u; c < 3u; c++) {
    let v = u32(min(value[c] * SPLAT_UNIT, 4.0e9) + f32(hash32(noise + c) >> 8u) / 16777216.0);
    let before = atomicAdd(&splats[${plus(`pixel * ${SUM_WORDS}u`, SUM.low)} + c], v);
    if (before + v < before) { atomicAdd(&splats[${plus(`pixel * ${SUM_WORDS}u`, SUM.high)} + c], 1u); }
  }
  // What the pixel gets of it in a sample: the picture's pixels over the round's paths
  if (${has(FEATURE_AIMS)}) { aimUsed(aimedAt, luminance(value) * f32(params.width * params.height) / f32(aim.paths), noise + 3u); }
}

// A line from outside the scene going 'direction' through the disc a links' ball shows it, the ball picked by its
// area times its share (aimShare): where it starts (xyz), and 1 / sunDensity (w)
fn acrossBalls(direction: vec3f, pick: f32, u1: f32, u2: f32) -> vec4f {
  let balls = linkBalls();
  var area = 0.0;
  for (var i = 0u; i < balls.x; i++) { area += ${f32('balls.y + i', BALL.radius)} * ${f32('balls.y + i', BALL.radius)} * aimShare(i); }
  var left = pick * area;
  var picked = 0u;
  for (; picked + 1u < balls.x; picked++) {
    let part = ${f32('balls.y + picked', BALL.radius)} * ${f32('balls.y + picked', BALL.radius)} * aimShare(picked);
    if (left < part) { break; }
    left -= part;
  }
  aimedAt = picked;
  let ball = ${vec4f('balls.y + picked', BALL.centre)};
  let r = ball.w * sqrt(u1);
  let on = ball.xyz + around(direction, vec3f(r * cos(2.0 * PI * u2), r * sin(2.0 * PI * u2), 0.0));
  var covered = 0.0;
  for (var i = 0u; i < balls.x; i++) {
    let off = on - ${vec3f('balls.y + i', BALL.centre)};
    let across = off - direction * dot(off, direction);
    if (i == picked || dot(across, across) <= ${f32('balls.y + i', BALL.radius)} * ${f32('balls.y + i', BALL.radius)}) { covered += aimShare(i); }
  }
  return vec4f(on - direction * (${f32('', HEADER.extent)} + ball.w), PI * area / covered);
}

// The way from a point to the eye, joined there: to the camera's centre, or with a lens to a point of it (drawn at
// dim and dim + 1). seen: whether the point is in the picture; then the direction, how far, the cosine at the camera
// and the pixel the point shows in. With a lens the pixel is where the ray from the lens's point through pos meets the
// plane kept sharp, as the pinhole sees that place.
struct EyeWay {
  seen: bool,
  we: vec3f,
  dist: f32,
  cosine: f32,
  pixel: u32,
}
fn eyeWay(pos: vec3f, sequence: u32, sample: u32, dim: u32) -> EyeWay {
  var none: EyeWay;
  var eye = params.camPos;
  var offset = vec3f(0.0);
  if (${renders(RENDER.lens)}) {
    offset = lensPoint(random(sequence, sample, dim), random(sequence, sample, dim + 1u));
    eye += offset;
  }
  let toEye = eye - pos;
  let dist = length(toEye);
  let depth = -dot(toEye, params.camForward);
  if (!(depth > 0.0)) { return none; }
  var across = -dot(toEye, params.camRight) / (dot(params.camRight, params.camRight) * depth);
  var down = dot(toEye, params.camUp) / (dot(params.camUp, params.camUp) * depth);
  if (${renders(RENDER.lens)}) {
    across += dot(offset, params.camRight) / (dot(params.camRight, params.camRight) * params.focus);
    down -= dot(offset, params.camUp) / (dot(params.camUp, params.camUp) * params.focus);
  }
  let px = (across + 1.0) * 0.5;
  let py = (1.0 + down) * 0.5;
  if (!(px >= 0.0 && px < 1.0 && py >= 0.0 && py < 1.0)) { return none; }
  return EyeWay(true, toEye / dist, dist, depth / dist, min(u32(py * f32(params.height)), params.height - 1u) * params.width + min(u32(px * f32(params.width)), params.width - 1u));
}

// What a way to the eye lets through, from a point on a triangle (or NONE): nothing where something is in the way,
// or where the way passes a surface with one side (as a ray of the path that did)
fn eyeOpen(pos: vec3f, way: EyeWay, instance: u32, triangle: u32) -> vec3f {
  var open = vec3f(1.0);
  if (${has(FEATURE_PANES)}) {
    open = through(pos, way.we, way.dist * (1.0 - 1e-4), instance, triangle);
  } else if (occluded(pos, way.we, way.dist * (1.0 - 1e-4), instance, triangle)) {
    open = vec3f(0.0);
  }
  if (${has(FEATURE_SIDES)} && sideAt < way.dist * (1.0 - 1e-4)) { open = vec3f(0.0); }
  return open;
}

// The three numbers a path is aimed at the links by: the ball (x) and the place in its cone or disc (y, z). The places
// are the cells of a grid, one path of a round to a cell, and the ${GROUP} paths of a group of threads take a block of
// 8 × 8 neighbouring cells and one ball: threads that walk the same boxes and triangles do not wait for each other,
// which paths drawn from the sequence do, their neighbours in number being anywhere (measured: scoreboard.md).
// Within its cell a path's place moves round by round along a sequence that fills the cell evenly, from a start of
// the cell's own; which block a group takes and which of its cells a thread takes change each round, so every cell
// is as likely to be left out where the round's paths do not fill the grid. nth: the path's number in its round.
fn aimNumbers(nth: u32, round: u32, sequence: u32) -> vec3f {
  let groups = (aim.paths + ${GROUP - 1}u) / ${GROUP}u;
  let across = u32(ceil(sqrt(f32(groups))));
  let down = (groups + across - 1u) / across;
  let roundKey = hash32(sequence ^ hash32(round * 0x9e3779b9u + 0x7f4a7c15u));
  let block = (nth / ${GROUP}u + roundKey % (across * down)) % (across * down);
  let within = (nth + hash32(roundKey ^ 0x68bc21ebu)) % ${GROUP}u;
  let cell = vec2u((block % across) * 8u + within % 8u, (block / across) * 8u + within / 8u);
  let id = cell.y * across * 8u + cell.x;
  // As fractions of 2³², which a sum wraps around: the cell's start, and the round times 1 / p and 1 / p², p the
  // plastic number (the sequence R2)
  let own = vec2u(hash32(sequence ^ hash32(id * 2u + 1u)), hash32(sequence ^ hash32(id * 2u + 2u)));
  let inCell = vec2f((own + vec2u(round * 3242174889u, round * 2447445414u)) >> vec2u(8u)) / 16777216.0;
  let place = (vec2f(cell) + inCell) / vec2f(f32(across * 8u), f32(down * 8u));
  // The balls block by block and round by round along the golden ratio's sequence
  let ball = f32((block * 2654435769u + round * 1779033703u + hash32(sequence ^ 0xc2b2ae35u)) >> 8u) / 16777216.0;
  return vec3f(ball, min(place, vec2f(0.99999994)));
}

@compute @workgroup_size(${GROUP})
fn light(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.sliceCount) { return; }
  let nth = params.sliceStart + id.x;
  let round = params.firstRound + nth / aim.paths;
  let key = pixelKey(params.seed ^ 0x6c696768u, params.frame, nth % aim.paths);
  // What the path is made of, but where it is aimed (aimNumbers), is drawn from one sequence (random) for all the
  // paths of all rounds, the path's number in it its index: the paths of a round, and the rounds, fill the lamps
  // evenly. By dimension: the point on an emitting triangle (0, 1), the lamp (2), the direction in a sun's disc or
  // from the sky's picture (4, 5); then at each link a direction (+ 0, 1), the lobe (+ 2), whether the path goes on
  // (+ 3), a point on the lens (+ 4, 5), the wavelength (+ 6) and where the fog scatters the path before it (+ 7;
  // from there a direction + 0, 1). The numbers are 32 bits: each block of rounds that fills them draws from a
  // sequence of its own.
  let block = 0xffffffffu / aim.paths;
  let sequence = pixelKey(params.seed ^ 0x6c696768u, params.frame, NONE - round / block);
  let sample = round % block * aim.paths + nth % aim.paths;
  let aimAt = aimNumbers(nth % aim.paths, round, sequence);
  cutoffs = 0u;
  aimedAt = 0u;

  // A lamp: a light without a size, the environment map's picture where it is one (SKY_LAMP_PEAK), or where those
  // are covered an emitting triangle (a rectangle of light is two)
  let lightCount = tableWord(${HEADER.lightCount}u);
  let lights = tableWord(${HEADER.lights}u) >> 2u;
  let extent = ${f32('', HEADER.extent)};
  let triangleShare = ${f32('', HEADER.totalPower)} * (1.0 - ${f32('', HEADER.skyChance)});
  let trianglePower = select(0.0, PI * triangleShare, lightCount > 0u && ${has(FEATURE_CAUSTIC_LAMPS)});
  var pointPower = 0.0;
  if (${has(FEATURE_PUNCTUAL)}) {
    for (var i = 0u; i < tableWord(${HEADER.punctualCount}u); i++) { pointPower += lampPower(lights + (lightCount + i) * ${LIGHT_WORDS / 4}u, extent); }
  }
  var sky = 0u;
  var skyPower = 0.0;
  if (${has(FEATURE_ENVIRONMENT)}) {
    sky = tableWord(${HEADER.sky}u);
    if (sky != 0u) { skyPower = ${f32(`tableWord(${HEADER.balls}u) >> 2u`, BALLS.skyPower)}; }
  }
  let total = trianglePower + pointPower + skyPower;
  if (!(total > 0.0)) { return; }
  let u = random(sequence, sample, 2u) * total;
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
    for (var i = 0u; i < tableWord(${HEADER.punctualCount}u); i++) {
      lb = lights + (lightCount + i) * ${LIGHT_WORDS / 4}u;
      power = lampPower(lb, extent);
      if (left < power) { break; }
      left -= power;
    }
    let axis = ${vec4f('lb', PUNCTUAL.direction)};
    let cone = ${vec4f('lb', PUNCTUAL.cosOuter)};
    let color = ${vec3f('lb', PUNCTUAL.intensity)} * (total / power);
    if (bitcast<u32>(cone.w) == 2u) {
      // The sun: from outside the scene, through the disc a links' ball shows it; one with a size from a direction in
      // its own disc (4, 5), its paths weighed by the density they are made with, as an emitting triangle's
      direction = axis.xyz;
      if (cone.x > 0.0) { direction = -sunPoint(-axis.xyz, cone.x, random(sequence, sample, 4u), random(sequence, sample, 5u)); }
      let line = acrossBalls(direction, aimAt.x, aimAt.y, aimAt.z);
      origin = line.xyz;
      beta = color * line.w;
      if (cone.x > 0.0) {
        beta *= 2.0 / (2.0 - cone.x);
        density = sizedSunDensity(lb, origin, direction);
        punctual = false;
      }
    } else {
      origin = ${vec3f('lb', PUNCTUAL.position)};
      let aimed = aimFrom(origin, aimAt.x, aimAt.y, aimAt.z);
      direction = aimed.direction;
      let cosine = dot(direction, axis.xyz);
      var share = aimed.solid;
      if (cone.y > cone.x) { share *= smoothstep(cone.x, cone.y, cosine); } else if (!(cosine > cone.x)) { share = 0.0; }
      beta = color * share;
      range = axis.w;
      point = true;
      // (a lamp with a size: from a point of it)
      let radius = ${f32('lb', PUNCTUAL.radius)};
      if (radius > 0.0) { origin += lampDisc(direction, radius, random(sequence, sample, 4u), random(sequence, sample, 5u)); }
    }
  } else if (${has(FEATURE_ENVIRONMENT)} && u < pointPower + skyPower) {
    // The sky's picture: a direction by its table (4, 5), then as the sun
    let picked = skySample(sky, random(sequence, sample, 4u), random(sequence, sample, 5u));
    if (!(picked.w > 0.0)) { return; }
    direction = -fromSky(picked.xyz);
    let line = acrossBalls(direction, aimAt.x, aimAt.y, aimAt.z);
    origin = line.xyz;
    let chance = picked.w * skyPower / total;
    density = chance / line.w;
    beta = ${vec3f('', HEADER.environment)} * skyRadiance(sky, picked.xyz) * (line.w / chance);
    gather = gatherSkyShare(picked.w);
  } else {
    let chance = (u - pointPower - skyPower) / trianglePower;
    let lb = lampPick(chance);
    let le1 = ${vec3f('lb', EMITTER.edge1)};
    let le2 = ${vec3f('lb', EMITTER.edge2)};
    let su = sqrt(random(sequence, sample, 0u));
    let u2 = random(sequence, sample, 1u);
    let material = ${u32('lb', EMITTER.material)} >> 2u;
    let radiance = lampAt(material, ${u32('lb', EMITTER.triangle)}, su * (1.0 - u2), su * u2);
    let on = ${vec3f('lb', EMITTER.corner)} + le1 * (su * (1.0 - u2)) + le2 * (su * u2);
    let aimed = aimFrom(on, aimAt.x, aimAt.y, aimAt.z);
    direction = aimed.direction;
    let n = normalize(cross(le1, le2));
    let cosine = dot(n, direction);
    density = lampDensity(on, direction, cosine, luminance(${vec3f('lb', EMITTER.emission)}));
    var sides = 1u;
    if (${has(FEATURE_SIDES)}) { sides = ${u32('material', MATERIAL.emittingSides)}; }
    if ((sides & select(2u, 1u, cosine > 0.0)) == 0u) { return; }
    origin = on;
    beta = radiance * (abs(cosine) * aimed.solid * triangleShare / luminance(${vec3f('lb', EMITTER.emission)}) * (total / trianglePower));
  }
  if (!(max(beta.x, max(beta.y, beta.z)) > 0.0)) { return; }

  var skipInstance = NONE;
  var skipTriangle = NONE;
  // The solid the path is within (FEATURE_WITHIN): none at a lamp
  var solid = 0u;
  let film = 4.0 * length(params.camRight) * length(params.camUp);
  let start = origin;
  // How the first round's paths fall to the balls, each ball's share being 1 in it (AIMS)
  if (${has(FEATURE_AIMS)} && round == 0u) { atomicAdd(&state.aims[${CAUSTIC_BALLS}u + aimedAt], 1u); }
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
      let f = tableWord(${HEADER.fog}u) >> 2u;
      let span = fogSpan(f, origin, direction);
      if (span.x < span.y) {
        let at = span.x - log(1.0 - random(sequence, sample, 15u + links * 8u)) / ${f32('f', FOG.density)};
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
        if (${u32('sp.material', MATERIAL.thin)} != 2u) { break; }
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
    if (${has(FEATURE_FOG)} && meet < gone + hit.t && solid == 0u && !insideGlass(hit, direction)) {
      // A scattering in the fog: a rough surface that sends light every way alike (1 / 4π for each unit of solid
      // angle) and passes on the fog's colour. Not where a surface with one side was passed before it, and a lamp's
      // light that scatters before any link is the path's kernel's alone.
      if (${has(FEATURE_SIDES)} && (earlier || sideAt < meet - gone)) { break; }
      if (links == 0u) { break; }
      let f = tableWord(${HEADER.fog}u) >> 2u;
      let pos = origin + direction * (meet - gone);
      let before = max(beta.x, max(beta.y, beta.z));
      beta *= ${vec3f('f', FOG.color)};
      let phase = 0.25 / PI;
      // Joined to the eye, as at a surface below: the light shafts
      let way = eyeWay(pos, sequence, sample, 12u + links * 8u);
      if (way.seen) {
        rayKey += 1u;
        let open = eyeOpen(pos, way, NONE, NONE);
        if (any(open > vec3f(0.0))) {
          let weight = causticWeight(eyeBits(pos, phase), density);
          let value = beta * open * (phase * weight * fogThrough(pos, way.we, way.dist) / (way.dist * way.dist * way.cosine * way.cosine * way.cosine * film));
          if (finite(value)) { splat(way.pixel, value, rayKey ^ 0x51ed27u); }
        }
      }
      straight = false;
      // It goes on with the chance its light is kept at, every way alike
      let dim = 8u + links * 8u;
      let keep = clamp(max(beta.x, max(beta.y, beta.z)) / before, 0.05, 1.0);
      if (!(random(sequence, sample, dim + 3u) < keep)) { break; }
      beta /= keep;
      origin = pos;
      direction = everyWay(random(sequence, sample, dim), random(sequence, sample, dim + 1u));
      skipInstance = NONE;
      skipTriangle = NONE;
      continue;
    }
    if (hit.instance == NONE || sided) { break; }
    if (${has(FEATURE_DISPERSION)} && lightWave == 0u && ${f32('materialAt(instanceAt(hit.instance), hit.triangle)', MATERIAL.dispersionSpread)} > 0.0) {
      // Glass that bends colours apart: from here on the path carries one wavelength, picked as the path's kernel
      // picks it, and its weight
      lightWave = 1u + min(u32(random(sequence, sample, 14u + links * 8u) * ${WAVELENGTHS.length}.0), ${WAVELENGTHS.length - 1}u);
      beta *= WAVELENGTHS[lightWave - 1u].xyz;
    }
    let pos = origin + direction * hit.t;
    let toLight = -direction;
    let met = surfaceMet(hit, direction);
    var a = met.shading;
    if (solid != 0u) {
      beta *= leftWithin(solid, hit.t);
    } else if (met.glass.w > 0.0 && !met.thin && !met.front) {
      beta *= exp(-met.glass.xyz * hit.t);
    }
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
    if (links >= 1u && !met.link) {
      // Joined to the eye: the pixel the point shows in, and what the path's kernel would make of this light there
      let way = eyeWay(pos, sequence, sample, 12u + links * 8u);
      if (way.seen) {
        var c = surfaceMet(hit, -way.we).shading;
        if (c.ok) {
          let bsdf = scatter(&c, toLight);
          rayKey += 1u;
          var open = vec3f(0.0);
          if (bsdf.pdf > 0.0) { open = eyeOpen(pos, way, hit.instance, hit.triangle); }
          if (any(open > vec3f(0.0))) {
            let weight = causticWeight(eyeBits(pos, bsdf.pdf), density);
            var value = beta * bsdf.value * (abs(dot(way.we, c.ng)) * weight / (cosIn * way.dist * way.dist * way.cosine * way.cosine * way.cosine * film));
            value *= open;
            // An eye on the side the light came to, within the same solid
            if (solid != 0u && dot(way.we, a.ng) * dot(toLight, a.ng) > 0.0) { value *= leftWithin(solid, way.dist); }
            if (${has(FEATURE_FOG)}) { value *= fogThrough(pos, way.we, way.dist); }
            if (finite(value)) { splat(way.pixel, value, rayKey ^ 0x51ed27u); }
          }
        }
      }
    }
    if (!met.link) {
      // The first rough surface after links: the photon is left here for the paths that see it through links
      if (straight && links >= 1u && a.ok) { leavePhoton(nth, pos, toLight, a.ng, beta * gather, links); }
      straight = false;
    }
    // A lamp's light that meets a rough surface first is the path's kernel's alone
    if (!a.ok || (links == 0u && !met.link)) { break; }
    let dim = 8u + links * 8u;
    let wiLocal = sampleBsdf(a.surface, a.wo, random(sequence, sample, dim + 2u), random(sequence, sample, dim), random(sequence, sample, dim + 1u));
    if (wiLocal.z == 0.0 || (${has(FEATURE_PANES)} && pane && wiLocal.z < 0.0)) { break; }
    var wi = a.tangent * wiLocal.x + a.bitangent * wiLocal.y + a.ns * wiLocal.z;
    let above = dot(wi, a.ng);
    if (!(above * wiLocal.z > 0.0)) {
      if (!(a.bent && above != 0.0)) { break; }
      wi -= a.ng * (2.0 * above);
    }
    let sampled = scatter(&a, wi);
    if (!(sampled.pdf > 0.0)) { break; }
    // What the path's kernel makes of light from toLight for a ray that arrived against wi: its own surface there
    var b = surfaceMet(hit, -wi).shading;
    if (!b.ok) { break; }
    let back = scatter(&b, toLight);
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
    if (${has(FEATURE_WITHIN)} && dot(wi, a.ng) * dot(toLight, a.ng) < 0.0) {
      let material = materialAt(instanceAt(hit.instance), hit.triangle);
      if (${u32('material', MATERIAL.thin)} == 0u) { solid = across(solid, material, met.front); }
    }
    origin = pos;
    direction = wi;
    skipInstance = hit.instance;
    skipTriangle = hit.triangle;
  }
  if (cutoffs > 0u) { atomicAdd(&state.cutoff, cutoffs); }
}
`;
