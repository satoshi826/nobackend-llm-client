// The cache of light: its cells, and what a path keeps for them

/** Cells of the cache of light (RenderOptions.cache); after them in the buffer, what each path keeps for its sample */
export const CACHE_CELLS = 1 << 20;
/** The side of a cell over its distance from the camera, before it is rounded down to a power of two */
const CACHE_CELL = 1 / 32;
/** Samples a cell has before a path ends in it */
export const CACHE_MIN = 32;
/** A path ends in a cell after a ray at least this many cell sides long */
export const CACHE_REACH = 2;
/** ... and after a scattering no narrower than this (the density of the direction taken, per steradian) */
export const CACHE_WIDE = 1;
/** Rougher than this, and not a metal or glass, a surface's light is kept and used */
export const CACHE_ROUGHNESS = 0.3;
/** What is kept of one sample: radiance up to CACHE_MOST, in steps of 1 / CACHE_UNIT */
export const CACHE_UNIT = 1024;
const CACHE_MOST = 64;
/**
 * One sample in this many leaves light in the cells and ends in none: the last but one of each four, so that none
 * is the last before the cells take in (renderer.ts CACHE_STRETCH)
 */
export const CACHE_LEAVES = 4;
/**
 * The samples of each pixel over which the cache of light is judged (renderer.ts): how far each is from the pixel's
 * mean so far and how many segments its path took, summed apart for the samples that end in no cell and for the
 * others, in the buffer's last cell. Whole numbers, so the sums are the same run to run.
 */
export const CACHE_JUDGED = [8, 16] as const;
/** What 1 is in the sums of how far the samples are from the mean, and the most one sample adds */
export const CACHE_JUDGE_UNIT = 4;
export const CACHE_JUDGE_MOST = 128;
/** At most this many pixels are in those sums (every second, third... of a larger image): a sum stays under 2^32 */
export const CACHE_JUDGE_PIXELS = 1 << 19;

export const CACHE = /* wgsl */ `
// The cell of a point on a surface that faces n: its number, the place's own mark, and the cell's side
struct CellAt { cell: u32, mark: u32, side: f32 }
fn cellAt(pos: vec3f, n: vec3f) -> CellAt {
  let level = floor(log2(max(distance(pos, params.camPos), 1e-6) * ${CACHE_CELL}));
  let side = exp2(level);
  let at = bitcast<vec3u>(vec3i(floor(pos / side)));
  let size = abs(n);
  var face = select(4u, 5u, n.z < 0.0);
  if (size.x >= size.y && size.x >= size.z) { face = select(0u, 1u, n.x < 0.0); } else if (size.y >= size.z) { face = select(2u, 3u, n.y < 0.0); }
  let tag = bitcast<u32>(i32(level)) * 8u + face;
  let cell = hash32(at.x ^ hash32(at.y ^ hash32(at.z ^ hash32(tag))));
  let mark = hash32(at.z + 0x9e3779b9u * hash32(at.x + 0x85ebca6bu * hash32(tag + 0xc2b2ae35u * hash32(at.y))));
  return CellAt(cell % ${CACHE_CELLS}u, (mark >> 1u) | 1u, side);
}

// The two surfaces a sample leaves light for in the cache: the first the camera's ray met, and the one after it.
// For each its cell and the place's mark (0: none); for the second, what the path had gathered when it left it and
// what its light was worth to the pixel there.
struct Kept {
  gathered: vec3f,
  first: u32,
  worth: vec3f,
  firstMark: u32,
  second: vec2u,
}

// A path's Kept from one kernel to the next: in the cache's buffer after the cells, in a cell's fields (so the
// renders without the cache carry nothing for it)
fn keptOf(slot: u32) -> Kept {
  let at = ${CACHE_CELLS}u + slot;
  let worth = bitcast<vec3f>(vec3u(atomicLoad(&cache[at].red), atomicLoad(&cache[at].green), atomicLoad(&cache[at].blue)));
  return Kept(cache[at].sum.xyz, cache[at].owner, worth, cache[at].unused, vec2u(atomicLoad(&cache[at].high), atomicLoad(&cache[at].low)));
}
fn keepFor(slot: u32, kept: Kept) {
  let at = ${CACHE_CELLS}u + slot;
  let worth = bitcast<vec3u>(kept.worth);
  cache[at].sum = vec4f(kept.gathered, 0.0);
  cache[at].owner = kept.first;
  cache[at].unused = kept.firstMark;
  atomicStore(&cache[at].red, worth.x);
  atomicStore(&cache[at].green, worth.y);
  atomicStore(&cache[at].blue, worth.z);
  atomicStore(&cache[at].high, kept.second.x);
  atomicStore(&cache[at].low, kept.second.y);
}

// Adds a sample of the light that leaves a place to its cell, as whole numbers rounded up or down by chance
fn keep(cell: u32, mark: u32, light: vec3f, chance: u32) {
  let steps = clamp(light, vec3f(0.0), vec3f(${CACHE_MOST}.0)) * ${CACHE_UNIT}.0 + vec3f(vec3u(chance, hash32(chance), hash32(chance + 1u)) >> vec3u(8u)) * ${1 / 16777216};
  atomicMax(&cache[cell].high, mark);
  atomicMax(&cache[cell].low, ~mark);
  atomicAdd(&cache[cell].count, 1u);
  atomicAdd(&cache[cell].red, u32(steps.x));
  atomicAdd(&cache[cell].green, u32(steps.y));
  atomicAdd(&cache[cell].blue, u32(steps.z));
}
`;
