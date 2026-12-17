// The cells' buffer, and the photons of the light's kernel as the paths of the eye gather them
import { FEATURE_DISPERSION } from '../../prepare.ts';
import { WAVELENGTHS } from '../../spectrum.ts';
import { has } from './storage.ts';

/** Bytes of a cell of the cells' buffer */
export const CELL_BYTES = 48;

/**
 * The photons of the light's kernel (FEATURE_CAUSTICS), in the cells' buffer: first the grid's slots, three to a cell,
 * then a cell for each path of a stretch of rounds. A slot keeps one of the photons that fell in it, each as likely as
 * another, and their count, in words of a cell that are not atomic (sum, owner, unused). A block of 3 × 3 × 3 cubes
 * has 27 slots side by side (gatherSlot): the cubes about a point are in different slots, and near each other. Cubes
 * of different places share a slot by chance, and the photon one of them keeps is of no use to the others: there are
 * about four slots for each photon of a stretch at 1280 × 720, so that a close view, whose cubes are small and whose
 * photons fall mostly outside it, keeps most of its own.
 */
export const GATHER_CELLS = 9 * 65536;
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
// ---- the cells' buffer, and the photons in it (FEATURE_CAUSTICS)

// One buffer for the photons and for the cache of light (cache.ts): a shader stage has 8 storage buffers, and the
// kernels use the other 7. The photons come first: the grid's slots, three to a cell, then a cell for each path of
// a stretch of rounds; the cache's part follows them. The light's kernel writes the photons word by word (light.ts
// cellWords), so their fields are a cell's by their place, not by their name. A slot's largest key and its count
// are sum.xy, sum.zw, or owner and unused. A photon: sum holds where it is and, in w, the wavelength it carries and
// its links; owner the way to the light; red, green and blue its light; unused the normal of the surface it is on.
// The cache's use of a cell is in cache.ts.
struct Cell {
  high: atomic<u32>,
  low: atomic<u32>,
  count: atomic<u32>,
  owner: u32,
  red: atomic<u32>,
  green: atomic<u32>,
  blue: atomic<u32>,
  unused: u32,
  sum: vec4f,
}
@group(1) @binding(2) var<storage, read_write> cells: array<Cell>;

// The slot of the photons' grid (GATHER_CELLS) for a cube of space, its side the radius: its block of 3 × 3 × 3 cubes
// by chance, and its place in the block
fn gatherSlot(cube: vec3i) -> u32 {
  let place = ((cube % 3) + 3) % 3;
  let block = bitcast<vec3u>((cube - place) / 3);
  return (hash32(block.x ^ hash32(block.y ^ hash32(block.z))) % ${GATHER_CELLS / 9}u) * 27u + u32(place.x + 3 * place.y + 9 * place.z);
}

// A slot's largest key and count of photons
fn slotAt(slot: u32) -> vec2u {
  let cell = slot / 3u;
  switch (slot % 3u) {
    case 0u: { return bitcast<vec2u>(cells[cell].sum.xy); }
    case 1u: { return bitcast<vec2u>(cells[cell].sum.zw); }
    default: { return vec2u(cells[cell].owner, cells[cell].unused); }
  }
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
    let kept = slotAt(gatherSlot(cube));
    if (kept.y == 0u) { continue; }
    let at = ${GATHER_CELLS}u + unhash32(kept.x);
    let photon = cells[at].sum;
    let off = photon.xyz - pos;
    if (!(dot(off, off) < r * r) || abs(dot(fromOct(cells[at].unused), ng)) < ${GATHER_FACING}) { continue; }
    let carried = bitcast<u32>(photon.w) & 0xffu;
    if (bounce + 1u + (bitcast<u32>(photon.w) >> 8u) > params.maxBounces) { continue; }
    var flux = bitcast<vec3f>(vec3u(atomicLoad(&cells[at].red), atomicLoad(&cells[at].green), atomicLoad(&cells[at].blue)));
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
    let wi = fromOct(cells[at].owner);
    let bsdf = scatter(surface, tangent, bitangent, ns, ng, bent, wo, wi);
    sum += flux * bsdf.value * (f32(kept.y) / max(abs(dot(wi, ng)), 1e-4));
  }
  return sum * params.gatherScale;
}
`;
