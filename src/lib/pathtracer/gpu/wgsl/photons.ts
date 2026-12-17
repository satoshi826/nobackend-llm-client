// The photons of the light's kernel (FEATURE_CAUSTICS) as the paths of the eye gather them
import { FEATURE_DISPERSION } from '../../prepare.ts';
import { WAVELENGTHS } from '../../spectrum.ts';
import { has } from './storage.ts';

/**
 * The slots of the photons' grid. A slot keeps one of the photons that fell in it, each as likely as another, and
 * their count. A block of 3 × 3 × 3 cubes has 27 slots side by side (gatherSlot): the cubes about a point are in
 * different slots, and near each other. Cubes of different places share a slot by chance, and the photon one of them
 * keeps is of no use to the others: there are about four slots for each photon of a stretch at 1280 × 720, so that a
 * close view, whose cubes are small and whose photons fall mostly outside it, keeps most of its own.
 */
export const GATHER_SLOTS = 27 * 65536;
/** Words of a photon: where it is (3), what it carries (1), its light (3), the way to the light and the normal there (1 each) */
export const PHOTON_WORDS = 9;
/**
 * The photons the grid holds at once, for each pixel: the rounds of the light's kernel that make them (a stretch) go
 * before the samples with their numbers, and the render waits for each stretch's samples to be done everywhere
 */
export const GATHER_PHOTONS = 0.5;
/** A photon is gathered only at a surface that faces as the one it was left on: their normals at least this near */
const GATHER_FACING = 0.9;
/**
 * The bounce word's share (above the largest eyeBits gives) of a path that has met only links since the camera, and of
 * one that has gathered at a rough surface after them
 */
export const GATHERING = 32766;
export const GATHERED = 32765;

export const PHOTONS = /* wgsl */ `
// ---- the photons (FEATURE_CAUSTICS)

// Their buffer, word by word. First two words for each slot of the grid: the largest key of the photons that fell in
// it, and their count. Then ${PHOTON_WORDS} for each path of a stretch of rounds, its photon: where it is, the row of
// WAVELENGTHS + 1 it carries (0: all colours) with its links above that, its light, the way to the light and the normal
// of the surface it is on (both as octahedral coordinates). The light's kernel writes them (light.ts leavePhoton).
@group(1) @binding(2) var<storage, read> photons: array<u32>;

// The slot of the photons' grid for a cube of space, its side the radius: its block of 3 × 3 × 3 cubes
// by chance, and its place in the block
fn gatherSlot(cube: vec3i) -> u32 {
  let place = ((cube % 3) + 3) % 3;
  let block = bitcast<vec3u>((cube - place) / 3);
  return (hash32(block.x ^ hash32(block.y ^ hash32(block.z))) % ${GATHER_SLOTS / 27}u) * 27u + u32(place.x + 3 * place.y + 9 * place.z);
}

// The number hash32 made this from
fn unhash32(value: u32) -> u32 {
  var x = value;
  x ^= (x >> 15u) ^ (x >> 30u);
  x *= 0x97132227u;
  x ^= (x >> 15u) ^ (x >> 30u);
  x *= 0x333c4925u;
  x ^= x >> 16u;
  return x;
}

// A direction from its octahedral coordinates, two 16-bit numbers
fn fromOct(packed: u32) -> vec3f {
  let e = unpack2x16snorm(packed);
  var v = vec3f(e, 1.0 - abs(e.x) - abs(e.y));
  if (v.z < 0.0) { v = vec3f((1.0 - abs(v.yx)) * select(vec2f(-1.0), vec2f(1.0), v.xy >= vec2f(0.0)), v.z); }
  return normalize(v);
}

// The light the photons of the sample's stretch (the light's kernel's rounds with the numbers of its samples) bring
// to a rough surface at pos, sent towards wo: those within the radius, on a surface that faces as this one, each
// slot's photon for all of its slot's. A path carrying a wavelength (wave) takes only photons of the same one, or of
// none; a path that has scattered 'bounce' times only photons whose links leave the whole path within maxBounces, as
// the path's kernel would find it.
fn gathered(pos: vec3f, ng: vec3f, surface: Surface, tangent: vec3f, bitangent: vec3f, ns: vec3f, bent: bool, wo: vec3f, wave: u32, bounce: u32) -> vec3f {
  let r = params.radius;
  let here = vec3i(floor(pos / r));
  var sum = vec3f(0.0);
  for (var i = 0u; i < 27u; i++) {
    let cube = here + vec3i(i32(i % 3u) - 1, i32((i / 3u) % 3u) - 1, i32(i / 9u) - 1);
    let low = vec3f(cube) * r;
    let near = clamp(pos, low, low + vec3f(r)) - pos;
    if (dot(near, near) > r * r) { continue; }
    let slot = gatherSlot(cube) * 2u;
    let count = photons[slot + 1u];
    if (count == 0u) { continue; }
    // The slot's photon: the one with the largest key, which is hash32 of its path's number in the stretch
    let at = ${GATHER_SLOTS * 2}u + unhash32(photons[slot]) * ${PHOTON_WORDS}u;
    let off = bitcast<vec3f>(vec3u(photons[at], photons[at + 1u], photons[at + 2u])) - pos;
    if (!(dot(off, off) < r * r) || abs(dot(fromOct(photons[at + 8u]), ng)) < ${GATHER_FACING}) { continue; }
    let carried = photons[at + 3u] & 0xffu;
    if (bounce + 1u + (photons[at + 3u] >> 8u) > params.maxBounces) { continue; }
    var flux = bitcast<vec3f>(vec3u(photons[at + 4u], photons[at + 5u], photons[at + 6u]));
    if (${has(FEATURE_DISPERSION)} && wave != 0u && carried != 0u) {
      // Both carry one, and the path has its weight already: a photon whose wavelength is within the span of the
      // path's (as many rows of the table either way, shrinking with the radius) stands for the path's own, without
      // its own weight. It is one of the span's with the chance span / ${WAVELENGTHS.length}.
      let reach = i32((params.flags >> 8u) & 0xffu);
      if (abs(i32(carried) - i32(wave)) > reach) { continue; }
      let span = min(i32(wave) + reach, ${WAVELENGTHS.length}) - max(i32(wave) - reach, 1) + 1;
      let weight = WAVELENGTHS[carried - 1u].xyz;
      flux = select(vec3f(0.0), flux * (${WAVELENGTHS.length}.0 / f32(span)) / weight, weight > vec3f(0.0));
    }
    let wi = fromOct(photons[at + 7u]);
    let bsdf = scatter(surface, tangent, bitangent, ns, ng, bent, wo, wi);
    sum += flux * bsdf.value * (f32(count) / max(abs(dot(wi, ng)), 1e-4));
  }
  return sum * params.gatherScale;
}
`;
