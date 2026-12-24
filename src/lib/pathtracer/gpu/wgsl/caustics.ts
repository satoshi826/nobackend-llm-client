// Caustics: the links, and how the path's kernel and the light's share a path between them
import { BALL, BALLS, HEADER, LIGHT_WORDS, MATERIAL, PUNCTUAL } from '../../layout.ts';
import { AIM_THIN, AIM_UNIT } from '../aims.ts';
import { CAUSTIC_ROUGHNESS, FEATURE_AIMS, FEATURE_CAUSTICS, FEATURE_CAUSTIC_LAMPS, FEATURE_FOG, FEATURE_SCATTER, FEATURE_TRANSMISSION } from '../../prepare.ts';
import { GATHERED } from './photons.ts';
import { FOGGED, f32, has, plus, u32, vec3f, vec4f } from './storage.ts';

export const CAUSTICS = /* wgsl */ `
// ---- caustics: the light that leaves a lamp, meets a mirror or clear glass first (a link) and reaches the eye
// Two kernels find it: the path's, which must find the lamp from the link, and the light's (LIGHT), which follows it
// from the lamp and joins every rough surface after the link to the eye. Each such path is shared by the densities
// with which the two would make it, both worked out from the same numbers, so none is counted twice or lost: the
// eye's, with which it saw the first surface and left it (eyeBits), and the lamp's, with which the light's kernel
// picked the point on the lamp and the direction to the first link (lampDensity; sizedSunDensity for a sun with a
// size, punctualDensity for a light without one). A path whose first surface is a link is the path's kernel's alone: joined there the light's kernel would
// weigh a surface that sends light almost one way only. So is one that passed a surface with one side (sideAt).
// But one more kind of path belongs to the light's kernel whole: camera, one or more links, rough surfaces (links
// between them or not), one or more links, a lamp it covers. The light's kernel leaves a photon at the first rough
// surface after its links; a path from the camera that met only links before a rough surface gathers there, and at
// every rough surface after it, the photons of its sample's stretch of rounds within a radius (gathered), and leaves
// to them what it finds from each through links only to such a lamp: no join reaches such a path's surfaces, and its
// own chance of meeting a small lamp through links from them is a rare, very bright sample.

// A surface is a link when its material is smooth and a metal or glass, by the material's own numbers and not its
// textures: prepare.ts (causticLink) says the same, and tells the light's kernel where the links are
fn causticLink(material: u32) -> bool {
  var clear = false;
  if (${has(FEATURE_TRANSMISSION)}) { clear = ${f32('material', MATERIAL.transmission)} > 0.5; }
  // Glass that scatters inside is not one: the light's kernel has no medium
  if (${has(FEATURE_SCATTER)}) { clear = clear && !(${f32('material', MATERIAL.scatterStrength)} > 0.0 && ${u32('material', MATERIAL.thin)} == 0u); }
  return ${f32('material', MATERIAL.roughness)} < ${CAUSTIC_ROUGHNESS} && (${f32('material', MATERIAL.metallic)} > 0.5 || clear);
}

// The balls around the links (prepare.ts): how many there are, and where the first is in the tables. Before them:
// the power the light's kernel picks its lamps by.
fn linkBalls() -> vec2u {
  let at = tableWord(${HEADER.balls}u) >> 2u;
  return vec2u(${u32('at', BALLS.count)}, ${plus('at', BALLS.first / 4)});
}

// The cone of directions from a point to a ball: its axis, and 1 − the cosine of its half angle (2 from inside the
// ball: every direction)
fn coneTo(start: vec3f, ball: vec4f) -> vec4f {
  let to = ball.xyz - start;
  let d2 = dot(to, to);
  let r2 = ball.w * ball.w;
  if (!(d2 > r2)) { return vec4f(0.0, 0.0, 1.0, 2.0); }
  // (without the loss of 1 − sqrt(1 − x) for a small ball)
  let x = r2 / d2;
  return vec4f(to / sqrt(d2), x / (1.0 + sqrt(1.0 - x)));
}

// Whether a direction is in a cone: by the sine, which keeps its digits in a narrow one
fn inCone(direction: vec3f, cone: vec4f) -> bool {
  let across = cross(direction, cone.xyz);
  return cone.w >= 2.0 || (dot(direction, cone.xyz) > 0.0 && dot(across, across) <= cone.w * (2.0 - cone.w));
}

// How many times its share of the directions a ball is aimed at (FEATURE_AIMS, gpu/aims.ts): 1 for each without it
fn aimShare(ball: u32) -> f32 {
  if (${has(FEATURE_AIMS)}) { return select(params.sharesRest[ball & 3u], params.shares[ball & 3u], ball < 4u); }
  return 1.0;
}

// Counts what a path brought the picture through a ball (FEATURE_AIMS): 'light' is the luminance it adds to a
// sample of a pixel. In units of AIM_UNIT over the picture's pixels, a part of a unit counting as one with the
// chance it is of one ('noise': a number of the path's own); and one in ${AIM_THIN} of them is counted, as ${AIM_THIN}:
// every thread adding to the same few words cost a quarter of a sample's time.
fn aimUsed(ball: u32, light: f32, noise: u32) {
  if (params.learns == 0u) { return; }
  let drawn = hash32(noise);
  if ((drawn & ${AIM_THIN - 1}u) != 0u) { return; }
  let units = u32(min(light * ${AIM_UNIT * AIM_THIN}.0 / f32(params.width * params.height), 65536.0) + f32(drawn >> 8u) / 16777216.0);
  if (units > 0u) { atomicAdd(&state.aims[ball], units); }
}

// The density over solid angle with which the light's kernel aims from a point in a direction (LIGHT, aimFrom): the
// shares of the balls whose cones it is in over the sum of the cones' solid angles, each times its ball's share
fn aimDensity(start: vec3f, direction: vec3f) -> f32 {
  let balls = linkBalls();
  var sum = 0.0;
  var covered = 0.0;
  for (var i = 0u; i < balls.x; i++) {
    let cone = coneTo(start, ${vec4f('balls.y + i', BALL.centre)});
    let share = aimShare(i);
    sum += cone.w * share;
    if (inCone(direction, cone)) { covered += share; }
  }
  return covered / (2.0 * PI * sum);
}

// The density with which the light's kernel leaves an emitting triangle at a point, towards a direction at 'cosine'
// to its normal: the point's over the area (by the luminance its material emits), the direction's over solid angle,
// turned into one over the area across the direction
fn lampDensity(at: vec3f, toward: vec3f, cosine: f32, emitted: f32) -> f32 {
  return PI * emitted / ${f32(`(tableWord(${HEADER.balls}u) >> 2u)`, BALLS.power)} * aimDensity(at, toward) / abs(cosine);
}

// The density with which the light's kernel reaches a point on a link from a light without a size (but for its
// density of leaving the link, which the path's kernel's of looking for the light from there stands for): from a
// point or spot light at 'dist' the direction's over the area across it, from the sun (dist INF) the point's over
// the plane across the sun
fn punctualDensity(at: vec3f, wi: vec3f, dist: f32) -> f32 {
  if (dist == INF) { return sunDensity(at, -wi); }
  return aimDensity(at + wi * dist, -wi) / (dist * dist);
}

// The density over the plane across the sun ('along': its direction) with which the light's kernel starts a path on
// the line through a point (LIGHT): the shares (aimShare) of the balls whose discs the line passes through over the
// sum of the discs' areas, each times its ball's share
fn sunDensity(at: vec3f, along: vec3f) -> f32 {
  let balls = linkBalls();
  var area = 0.0;
  var covered = 0.0;
  for (var i = 0u; i < balls.x; i++) {
    let ball = ${vec4f('balls.y + i', BALL.centre)};
    let off = at - ball.xyz;
    let across = off - along * dot(off, along);
    let share = aimShare(i);
    area += ball.w * ball.w * share;
    if (dot(across, across) <= ball.w * ball.w) { covered += share; }
  }
  return covered / (PI * area);
}

// The density with which the light's kernel starts a path from the environment map's picture (SKY_LAMP_PEAK) on
// the line through a point, going 'along': the picture's chance among the lamps, the direction's over solid angle,
// and the point's over the plane across it (sunDensity)
fn skyLampDensity(sky: u32, at: vec3f, along: vec3f) -> f32 {
  let header = ${vec4f(`tableWord(${HEADER.balls}u) >> 2u`, BALLS.count)};
  return header.z / header.y * skyPdf(sky, skyward(-along)) * sunDensity(at, along);
}

// What a lamp is chosen by: about the light it sends out. The sun's by the disc the scene shows it.
fn lampPower(lb: u32, extent: f32) -> f32 {
  let color = luminance(${vec3f('lb', PUNCTUAL.intensity)});
  if (${u32('lb', PUNCTUAL.kind)} == 2u) { return color * PI * extent * extent / 4.0; }
  return color * 4.0 * PI;
}

// The density with which the light's kernel starts a path from a sun with a size (its record at lb) on the line
// through a point, going 'along': the sun's chance among the lamps, the direction's over solid angle, and the point's
// over the plane across it (sunDensity)
fn sizedSunDensity(lb: u32, at: vec3f, along: vec3f) -> f32 {
  return lampPower(lb, ${f32('', HEADER.extent)}) / ${f32(`tableWord(${HEADER.balls}u) >> 2u`, BALLS.power)} * 0.5 / (PI * ${f32('lb', PUNCTUAL.disc)}) * sunDensity(at, along);
}

// Whether the light's kernel finds a path too, by the path's status: after a link, two scatterings or more from the
// eye
fn bothKernels(status: u32) -> bool { return leftLink(status) && scatterings(status) >= 2u; }

// The path's kernel's share of a sun with a size (its record at lb) that its own ray finds from a point, by the
// path's status, as causticOwn has it for an emitting triangle
fn sunOwn(status: u32, lb: u32, at: vec3f, toward: vec3f) -> f32 {
  if (!bothKernels(status)) { return 1.0; }
  let share = shareOf(status);
  if (share == ${GATHERED}u) { return 0.0; }
  return 1.0 - causticWeight(share, sizedSunDensity(lb, at, -toward));
}

// The beam of a path the fog has scattered and whose kernel has all of what it finds (FOGGED), as it leaves a link
// (by its status there): the solid angle a lamp smaller than it counts as from that link, and as much dimmer
// (scripts/pathtracer/README.md, "What an image may change"). Such a path finds a small lamp through links seldom,
// and then for all its light: with the beam the way the path goes on finds the lamp wherever it is within the beam
// about that way, and the path's ray, which would find the lamp as it is, leaves it out. Half of all directions
// over the samples the pixel has had, so it narrows to nothing; 0 for any other path, and in a render that goes on
// without the light's kernel (params.alone), where every path is such a path.
fn glintBeam(status: u32, index: u32) -> f32 {
  if (!(${has(FEATURE_FOG)}) || params.alone != 0u || !leftLink(status) || shareOf(status) != FOGGED) { return 0.0; }
  return 2.0 * PI / f32(index + 1u);
}

// What the suns with a size send along a ray that leaves 'origin' going 'direction' and meets nothing. Each is weighed
// against looking for it from there in its disc as though it were the light always picked: the two weights still add
// up to 1, since a disc that rises above a surface is always among the lights picked there (the chance itself counts
// in that way's light only). After a link the light's kernel has a share (sunOwn). beam: the beam the path left its
// link with (glintBeam), which a sun smaller than it was looked for in.
fn sunsSeen(status: u32, lastPdf: f32, origin: vec3f, direction: vec3f, beam: f32) -> vec3f {
  let first = (tableWord(${HEADER.lights}u) >> 2u) + tableWord(${HEADER.lightCount}u) * ${LIGHT_WORDS / 4}u;
  var sum = vec3f(0.0);
  for (var i = 0u; i < tableWord(${HEADER.punctualCount}u); i++) {
    let lb = first + i * ${LIGHT_WORDS / 4}u;
    let w = ${f32('lb', PUNCTUAL.disc)};
    if (${u32('lb', PUNCTUAL.kind)} != 2u || !(w > 0.0) || !inCone(direction, vec4f(-${vec3f('lb', PUNCTUAL.direction)}, w))) { continue; }
    if (beam * 0.5 / (PI * w) > 1.0) { continue; }
    var weight = 1.0;
    if (lastPdf >= 0.0) { weight = powerHeuristic(lastPdf, 0.5 / (PI * w)); }
    if (${has(FEATURE_CAUSTICS)}) { weight *= sunOwn(status, lb, origin, direction); }
    // Its radiance: what arrives on a surface that faces it over π sin² of the half angle
    sum += ${vec3f('lb', PUNCTUAL.intensity)} * (weight / (PI * w * (2.0 - w)));
  }
  return sum;
}

// The photons' share of the sky's picture in a direction the table picks with the density pdf (gathered): all of
// it where the picture is far brighter than its mean, none where the table never picks it. The rest is the path's
// kernel's, and a photon carries no more than 4π times the radiance over its chance.
fn gatherSkyShare(pdf: f32) -> f32 {
  return pdf / (pdf + ${1 / (4 * Math.PI)});
}

// The path's kernel's share of the sky's picture its own ray finds after leaving a point, by the path's status, as
// causticOwn has it for an emitting triangle
fn causticSkyOwn(status: u32, sky: u32, at: vec3f, toward: vec3f) -> f32 {
  if (!bothKernels(status) || !(${f32(`tableWord(${HEADER.balls}u) >> 2u`, BALLS.skyPower)} > 0.0)) { return 1.0; }
  let share = shareOf(status);
  if (share == ${GATHERED}u) { return 1.0 - gatherSkyShare(skyPdf(sky, skyward(toward))); }
  return 1.0 - causticWeight(share, skyLampDensity(sky, at, -toward));
}

// The density with which the path's kernel sees a point first and leaves it towards the light (pdf: the direction's),
// over the area across its way to the camera and for the whole film (causticWeight counts the light's paths for each
// pixel): as a number of 15 bits, of its logarithm, so that it fits in the path's status. From the camera's centre, also
// with a lens.
fn eyeBits(at: vec3f, pdf: f32) -> u32 {
  let to = at - params.camPos;
  let d2 = dot(to, to);
  let cosine = dot(to, params.camForward) / sqrt(d2);
  let film = 4.0 * length(params.camRight) * length(params.camUp);
  let density = pdf / (film * cosine * cosine * cosine * d2);
  return u32(clamp((log2(density) + 64.0) * 256.0, 0.0, ${FOGGED - 1}.0));
}

// The light's kernel's share of a path, from the two densities (power heuristic), its paths for each of the path's
// kernel's counted
fn causticWeight(bits: u32, lamp: f32) -> f32 {
  let ratio = params.lightPaths * lamp / exp2(f32(bits) * ${1 / 256} - 64.0);
  return select(1.0 / (1.0 + 1.0 / (ratio * ratio)), 0.0, !(ratio > 0.0));
}

// The path's kernel's share of an emitting triangle its own ray finds at a point, by the path's status. All of it,
// but where the light's kernel finds the path too (bothKernels): there by the two densities, and none after links that
// follow a rough surface the path gathered at.
fn causticOwn(status: u32, at: vec3f, toward: vec3f, cosine: f32, emitted: f32) -> f32 {
  if (!(${has(FEATURE_CAUSTIC_LAMPS)}) || !bothKernels(status)) { return 1.0; }
  let share = shareOf(status);
  if (share == ${GATHERED}u) { return 0.0; }
  return 1.0 - causticWeight(share, lampDensity(at, toward, cosine, emitted));
}
`;
