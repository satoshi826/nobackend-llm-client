// The cache of light (RenderOptions.cache) in the shader: the scene's surfaces cut into cells, what a sample leaves
// in them, and the path that ends with a cell's light. All of it is here but the calls: advance (path.ts) calls
// cacheEnds, and the kernels (kernels.ts) cacheCarried, cacheCarry, cacheSample and cacheBlockDone. The renderer's
// part is ../cache.ts.
import { GROUP } from './storage.ts';

/** Bytes of a cell of the cache of light */
export const CELL_BYTES = 48;
/** Its cells */
export const CACHE_CELLS = 1 << 20;
/** The side of a cell over its distance from the camera, before it is rounded down to a power of two */
const CACHE_CELL = 1 / 32;
/** Samples a cell has before a path ends in it */
const CACHE_MIN = 32;
/** A path ends in a cell after a ray at least this many cell sides long */
const CACHE_REACH = 2;
/** ... and after a scattering no narrower than this (the density of the direction taken, per steradian) */
const CACHE_WIDE = 1;
/** Rougher than this, and not a metal or glass, a surface's light is kept and used */
const CACHE_ROUGHNESS = 0.3;
/** What is kept of one sample: radiance up to CACHE_MOST, in steps of 1 / CACHE_UNIT */
const CACHE_UNIT = 1024;
const CACHE_MOST = 64;
/**
 * One sample in this many leaves light in the cells and ends in none: the last but one of each four, so that none
 * is the last before the cells take in (../cache.ts nextMerge)
 */
export const CACHE_LEAVES = 4;
/**
 * The samples of each pixel over which the cache of light is judged (../cache.ts choose): how far each is from the
 * pixel's mean so far and how many segments its path took, summed apart for the samples that end in no cell and for
 * the others, in the buffer's last cell. Whole numbers, so the sums are the same run to run.
 */
export const CACHE_JUDGED = [8, 16] as const;
/** What 1 is in the sums of how far the samples are from the mean, and the most one sample adds */
export const CACHE_JUDGE_UNIT = 4;
const CACHE_JUDGE_MOST = 128;
/** At most this many pixels are in those sums (every second, third... of a larger image): a sum stays under 2^32 */
export const CACHE_JUDGE_PIXELS = 1 << 19;

/** The part every module of the shader has: the cells, and what advance calls */
export const CACHE = /* wgsl */ `
// ---- the cache of light (FEATURE_CACHE)

// Its buffer: ${CACHE_CELLS} cells, then for each path of the pool what it keeps for its sample (a Kept, in a cell's
// fields), then the cell the cache is judged by (the buffer's last).
// A cell holds what the samples have left in it since the cells last took in (whole numbers, added in any order:
// the same bits run to run), and what they had left before (sum: the light and, in w, the samples). A cell belongs
// to one place in space; where two places fall on one cell (high is not the reverse of low) it is not used (owner
// MIXED).
struct Cell {
  high: atomic<u32>,
  low: atomic<u32>,
  count: atomic<u32>,
  owner: u32,
  red: atomic<u32>,
  green: atomic<u32>,
  blue: atomic<u32>,
  // A path's (keptOf)
  unused: u32,
  sum: vec4f,
}
@group(1) @binding(3) var<storage, read_write> cells: array<Cell>;
const MIXED = 0xffffffffu;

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

// The two surfaces a sample leaves light for: the first the camera's ray met, and the one after it. For each its
// cell and the place's mark (0: none); for the second, what the path had gathered when it left it and what its light
// was worth to the pixel there.
struct Kept {
  gathered: vec3f,
  first: u32,
  worth: vec3f,
  firstMark: u32,
  second: vec2u,
}

// A path's Kept from one kernel to the next: after the cells (so the renders without the cache carry nothing for it)
fn keptOf(slot: u32) -> Kept {
  let at = ${CACHE_CELLS}u + slot;
  let worth = bitcast<vec3f>(vec3u(atomicLoad(&cells[at].red), atomicLoad(&cells[at].green), atomicLoad(&cells[at].blue)));
  return Kept(cells[at].sum.xyz, cells[at].owner, worth, cells[at].unused, vec2u(atomicLoad(&cells[at].high), atomicLoad(&cells[at].low)));
}
fn keepFor(slot: u32, kept: Kept) {
  let at = ${CACHE_CELLS}u + slot;
  let worth = bitcast<vec3u>(kept.worth);
  cells[at].sum = vec4f(kept.gathered, 0.0);
  cells[at].owner = kept.first;
  cells[at].unused = kept.firstMark;
  atomicStore(&cells[at].red, worth.x);
  atomicStore(&cells[at].green, worth.y);
  atomicStore(&cells[at].blue, worth.z);
  atomicStore(&cells[at].high, kept.second.x);
  atomicStore(&cells[at].low, kept.second.y);
}

// Adds a sample of the light that leaves a place to its cell, as whole numbers rounded up or down by chance
fn keep(cell: u32, mark: u32, light: vec3f, chance: u32) {
  let steps = clamp(light, vec3f(0.0), vec3f(${CACHE_MOST}.0)) * ${CACHE_UNIT}.0 + vec3f(vec3u(chance, hash32(chance), hash32(chance + 1u)) >> vec3u(8u)) * ${1 / 16777216};
  atomicMax(&cells[cell].high, mark);
  atomicMax(&cells[cell].low, ~mark);
  atomicAdd(&cells[cell].count, 1u);
  atomicAdd(&cells[cell].red, u32(steps.x));
  atomicAdd(&cells[cell].green, u32(steps.y));
  atomicAdd(&cells[cell].blue, u32(steps.z));
}

// One sample in ${CACHE_LEAVES} leaves light in the cells and ends in none (what the cells hold is then no cell's
// light passed on, which would add up what a cell is off by); the others end in a cell and leave nothing
fn leavesLight(index: u32) -> bool { return index % ${CACHE_LEAVES}u == ${CACHE_LEAVES - 2}u; }

// advance's part, at the surface a path's ray of length t met (at, facing ng; plain: no metal, glass or lamp). A
// sample that leaves light notes the surface in its Kept, the first two times. Another ends there with the cell's
// light (true) where the cell has enough of it, the path has scattered widely and come far enough for the cell's
// size not to show.
fn cacheEnds(path: ptr<function, Path>, kept: ptr<function, Kept>, index: u32, bounce: u32, at: vec3f, ng: vec3f, t: f32, roughness: f32, plain: bool) -> bool {
  if (bounce == 0u) { (*kept) = Kept(); }
  let leaves = leavesLight(index);
  var wanted = leaves;
  if (bounce > 0u) { wanted = select((*path).lastPdf >= 0.0 && (*path).lastPdf < ${CACHE_WIDE}.0, (*kept).second.y == 0u && all((*path).throughput > vec3f(0.0)), leaves); }
  if (!(wanted && roughness >= ${CACHE_ROUGHNESS} && plain)) { return false; }
  let found = cellAt(at, ng);
  if (bounce == 0u) {
    (*kept).first = found.cell;
    (*kept).firstMark = found.mark;
  } else if (leaves) {
    (*kept).second = vec2u(found.cell, found.mark);
    (*kept).gathered = (*path).radiance;
    (*kept).worth = (*path).throughput;
  } else if (t >= ${CACHE_REACH}.0 * found.side) {
    let light = cells[found.cell].sum;
    if (cells[found.cell].owner == found.mark && light.w >= ${CACHE_MIN}.0) {
      (*path).radiance += (*path).throughput * light.xyz / light.w;
      return true;
    }
  }
  return false;
}
`;

/** The part the kernels' module has: what the kernels call, and the kernel by which the cells take in */
export const CACHE_KERNEL = /* wgsl */ `
// ---- the cache of light in the kernels (FEATURE_CACHE)

// The sample before the one with this index goes into the cells: it is the light that left its first surface towards
// the camera; what its path gathered after the second, over what light was worth there, is the light that left the
// second. The sample is where cacheSample left it.
fn leave(slot: u32, key: u32, index: u32, kept: Kept) {
  if (kept.firstMark == 0u && kept.second.y == 0u) { return; }
  let sample = work[slot].lamps[0].brings;
  if (!finite(sample)) { return; }
  let chance = hash32(key ^ hash32(index + 0x68bc21ebu));
  if (kept.firstMark != 0u) { keep(kept.first, kept.firstMark, sample, chance); }
  if (kept.second.y != 0u) { keep(kept.second.x, kept.second.y, (sample - kept.gathered) / kept.worth, hash32(chance + 2u)); }
}

// shade's part before advance: the Kept the path carries into this segment. Only the samples that leave light have
// one; when the sample after such a one starts, that one goes into the cells.
fn cacheCarried(slot: u32, key: u32, index: u32, bounce: u32) -> Kept {
  var kept = Kept();
  if ((leavesLight(index) && bounce != 0u) || (bounce == 0u && index % ${CACHE_LEAVES}u == ${CACHE_LEAVES - 1}u)) {
    kept = keptOf(slot);
    if (bounce == 0u) {
      // A Kept is used once: the slot is another block's paths' too
      leave(slot, key, index, kept);
      keepFor(slot, Kept());
    }
  }
  return kept;
}

// shade's part after advance: the Kept goes on to the next segment. Over the samples judged, the segments of the
// paths that ended are summed.
fn cacheCarry(slot: u32, index: u32, kept: Kept, ended: bool, segments: u32) {
  let leaves = leavesLight(index);
  if (ended && index >= ${CACHE_JUDGED[0]}u && index < ${CACHE_JUDGED[1]}u) {
    let last = arrayLength(&cells) - 1u;
    if (leaves) { atomicAdd(&cells[last].blue, segments); } else { atomicAdd(&cells[last].count, segments); }
  }
  if (leaves) { keepFor(slot, kept); }
}

// settle's part, for a sample that ended (sum: the pixel's, with it added). Over the samples judged, how far it is
// from the mean of those before it is summed. The sample is left for leave where the ways to a light were, which
// are done with: shade puts it in the cells when the pixel's next sample starts (this kernel may be the one that
// walks the trees).
fn cacheSample(slot: u32, pixel: u32, index: u32, radiance: vec3f, sum: vec4f) {
  if (index >= ${CACHE_JUDGED[0]}u && index < ${CACHE_JUDGED[1]}u && pixel % ((params.width * params.height + ${CACHE_JUDGE_PIXELS - 1}u) / ${CACHE_JUDGE_PIXELS}u) == 0u && finite(radiance)) {
    // As relMSE counts it; rounded up or down by chance to a whole number of steps
    let mean = sum.xyz / sum.w;
    let off = radiance - mean;
    let far = min(dot(off * off / (mean * mean + vec3f(0.01)), vec3f(${1 / 3})), ${CACHE_JUDGE_MOST}.0);
    let steps = u32(far * ${CACHE_JUDGE_UNIT}.0 + f32(hash32(pixel ^ hash32(index + 0x2545f491u)) >> 8u) * ${1 / 16777216});
    let last = arrayLength(&cells) - 1u;
    if (leavesLight(index)) { atomicAdd(&cells[last].red, steps); } else { atomicAdd(&cells[last].green, steps); }
  }
  work[slot].lamps[0].brings = radiance;
}

// plan's part, for a group whose block (from the place 'first' on) has all the step's samples. Where the last of
// them left light for the cells, no next sample is there to put it in them: this does, before another block's paths
// take the slots.
fn cacheBlockDone(group: u32, first: u32) {
  if (params.samples % ${CACHE_LEAVES}u != ${CACHE_LEAVES - 1}u) { return; }
  for (var i = 0u; i < ${GROUP}u; i++) {
    let pixel = placePixel(first + i);
    if (pixel == NONE) { continue; }
    let slot = group * ${GROUP}u + i;
    leave(slot, pixelKey(params.seed, params.frame, pixel), u32(accum[pixel].w), keptOf(slot));
    keepFor(slot, Kept());
  }
}

// The cells take in: what the samples left in them since the last time goes to what a path may end with
@compute @workgroup_size(${GROUP})
fn merge(@builtin(global_invocation_id) id: vec3u) {
  let cell = id.x;
  if (cell >= ${CACHE_CELLS}u) { return; }
  let count = atomicLoad(&cells[cell].count);
  if (count == 0u) { return; }
  let mark = atomicLoad(&cells[cell].high);
  let owner = cells[cell].owner;
  if (mark != ~atomicLoad(&cells[cell].low) || (owner != 0u && owner != mark)) {
    cells[cell].owner = MIXED;
  } else {
    cells[cell].owner = mark;
    cells[cell].sum += vec4f(vec3f(f32(atomicLoad(&cells[cell].red)), f32(atomicLoad(&cells[cell].green)), f32(atomicLoad(&cells[cell].blue))) * ${1 / CACHE_UNIT}, f32(count));
  }
  atomicStore(&cells[cell].high, 0u);
  atomicStore(&cells[cell].low, 0u);
  atomicStore(&cells[cell].count, 0u);
  atomicStore(&cells[cell].red, 0u);
  atomicStore(&cells[cell].green, 0u);
  atomicStore(&cells[cell].blue, 0u);
}
`;
