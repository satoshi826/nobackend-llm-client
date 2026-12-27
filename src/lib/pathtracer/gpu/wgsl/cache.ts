// The cache of light (RenderOptions.cache) in the shader: the scene's surfaces cut into cells, what a sample leaves
// in them, and the path that ends with a cell's light. All of it is here but the calls: advance (path.ts) calls
// cacheEnds, and the kernels (kernels.ts) cacheCarried, cacheCarry and cacheSample. The renderer's part is
// ../cache.ts.
import { members, offsets } from '../../layout.ts';
import { declared, EYE_GROUP } from './bindings.ts';
import { GROUP, RENDER, renders } from './storage.ts';

/** A cell of the cache of light: its fields, each with its type in the shader (unused: a path's, keptOf), and the word each starts at */
const CELL_FIELDS = { high: 'atomic<u32>', low: 'atomic<u32>', count: 'atomic<u32>', owner: 'u32', red: 'atomic<u32>', green: 'atomic<u32>', blue: 'atomic<u32>', unused: 'u32', sum: 'vec4f' } as const;
export const CELL = offsets(CELL_FIELDS);
/** Bytes of a cell */
export const CELL_BYTES = 48;
/** Its cells */
export const CACHE_CELLS = 1 << 20;
/** The side of a cell over its distance from the camera, before it is rounded down to a power of two */
const CACHE_CELL = 1 / 32;
/** Samples a cell has before a path ends in it; where the cells go on from render to render (RENDER.live) */
const CACHE_MIN = 32;
const CACHE_LIVE_MIN = 8;
/** The most samples a cell counts as where the cells go on from render to render: what is older counts for less */
const CACHE_LIVE_MOST = 256;
/** A path ends in a cell after a ray at least this many cell sides long */
const CACHE_REACH = 2;
/** ... and after a scattering no narrower than this (the density of the direction taken, per steradian) */
const CACHE_WIDE = 1;
/** Rougher than this, and plain (cacheEnds), a surface's light is kept and used */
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
// ---- the cache of light (RENDER.cache)

// Its buffer: ${CACHE_CELLS} cells, then for each path of the pool what it keeps for its sample (a Kept, in a cell's
// fields), then the cell the cache is judged by (the buffer's last).
// A cell holds what the samples have left in it since the cells last took in (whole numbers, added in any order:
// the same bits run to run), and what they had left before (sum: the light and, in w, the samples). A cell belongs
// to one place in space and the paths that meet it after one count of bounces; where two of those fall on one cell
// (high is not the reverse of low) it is not used (owner MIXED).
struct Cell {
  ${members(CELL_FIELDS)},
}
${declared(EYE_GROUP, 'cells')}
const MIXED = 0xffffffffu;

// The cell of a point on a surface that faces n, for the paths that meet it after so many bounces (a cell's light is
// followed to the limit of bounces from there, so a path that ends in it has the light of a path of its own
// length): its number, the place's own mark, and the cell's side
struct CellAt { cell: u32, mark: u32, side: f32 }
fn cellAt(pos: vec3f, n: vec3f, bounce: u32) -> CellAt {
  let level = floor(log2(max(distance(pos, params.camPos), 1e-6) * ${CACHE_CELL}));
  let side = exp2(level);
  let at = bitcast<vec3u>(vec3i(floor(pos / side)));
  let size = abs(n);
  var face = select(4u, 5u, n.z < 0.0);
  if (size.x >= size.y && size.x >= size.z) { face = select(0u, 1u, n.x < 0.0); } else if (size.y >= size.z) { face = select(2u, 3u, n.y < 0.0); }
  // (cells that go on from render to render are of every count of bounces: they fill sooner, and hold a little
  // more light than the limit of bounces leaves)
  let tag = (bitcast<u32>(i32(level)) * 8u + face) * 256u + select(bounce, 0u, ${renders(RENDER.live)});
  let cell = hash32(at.x ^ hash32(at.y ^ hash32(at.z ^ hash32(tag))));
  let mark = hash32(at.z + 0x9e3779b9u * hash32(at.x + 0x85ebca6bu * hash32(tag + 0xc2b2ae35u * hash32(at.y))));
  return CellAt(cell % ${CACHE_CELLS}u, (mark >> 1u) | 1u, side);
}

// The surface a sample leaves light for: its cell and the place's mark (0: none yet), what the path had gathered
// when it met it and what its light was worth to the pixel there
struct Kept {
  gathered: vec3f,
  cell: u32,
  worth: vec3f,
  mark: u32,
}

// A path's Kept from one kernel to the next: after the cells (so the renders without the cache carry nothing for it)
fn keptOf(slot: u32) -> Kept {
  let at = ${CACHE_CELLS}u + slot;
  let worth = bitcast<vec3f>(vec3u(atomicLoad(&cells[at].red), atomicLoad(&cells[at].green), atomicLoad(&cells[at].blue)));
  return Kept(cells[at].sum.xyz, cells[at].owner, worth, cells[at].unused);
}
fn keepFor(slot: u32, kept: Kept) {
  let at = ${CACHE_CELLS}u + slot;
  let worth = bitcast<vec3u>(kept.worth);
  cells[at].sum = vec4f(kept.gathered, 0.0);
  cells[at].owner = kept.cell;
  cells[at].unused = kept.mark;
  atomicStore(&cells[at].red, worth.x);
  atomicStore(&cells[at].green, worth.y);
  atomicStore(&cells[at].blue, worth.z);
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
// (RENDER.live: a frame has few samples, so the pixels take turns, one of each 2 × 2 in a frame: cacheTurn)
var<private> cacheTurn: u32 = 0u;
fn cacheTurnOf(pixel: u32) -> u32 {
  if (!(${renders(RENDER.live)})) { return 0u; }
  return params.frame + ((pixel % params.width) & 1u) + 2u * ((pixel / params.width) & 1u);
}
fn leavesLight(index: u32) -> bool { return (index + cacheTurn) % ${CACHE_LEAVES}u == ${CACHE_LEAVES - 2}u; }

// advance's part, at the surface a path's ray of length t met (at, facing ng; plain: no metal, glass, lamp or clear
// coat, whose light is not the same in every direction). A path may end at a surface after the first where it has
// scattered widely and come far enough for the cell's size not to show. A sample that leaves light notes the first
// such surface in its Kept and goes on; another ends there with the cell's light (true) where the cell has enough
// of it.
fn cacheEnds(path: ptr<function, Path>, kept: ptr<function, Kept>, index: u32, bounce: u32, at: vec3f, ng: vec3f, t: f32, roughness: f32, plain: bool) -> bool {
  if (bounce == 0u) {
    (*kept) = Kept();
    return false;
  }
  let leaves = leavesLight(index);
  if (!(roughness >= ${CACHE_ROUGHNESS} && plain && (*path).lastPdf >= 0.0 && (*path).lastPdf < ${CACHE_WIDE}.0)) { return false; }
  if (leaves && ((*kept).mark != 0u || !all((*path).throughput > vec3f(0.0)))) { return false; }
  let found = cellAt(at, ng, bounce);
  if (t < ${CACHE_REACH}.0 * found.side) { return false; }
  if (leaves) {
    (*kept) = Kept((*path).radiance, found.cell, (*path).throughput, found.mark);
    return false;
  }
  let light = cells[found.cell].sum;
  if (cells[found.cell].owner != found.mark || light.w < select(${CACHE_MIN}.0, ${CACHE_LIVE_MIN}.0, ${renders(RENDER.live)})) { return false; }
  (*path).radiance += (*path).throughput * light.xyz / light.w;
  return true;
}
`;

/** The part the kernels' module has: what the kernels call, and the kernel by which the cells take in */
export const CACHE_KERNEL = /* wgsl */ `
// ---- the cache of light in the kernels (RENDER.cache)

// shade's part before advance: the Kept the path carries into this segment. Only the samples that leave light have
// one.
fn cacheCarried(slot: u32, index: u32, status: u32) -> Kept {
  if (leavesLight(index) && status != 0u) { return keptOf(slot); }
  return Kept();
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
// from the mean of those before it is summed. A sample that leaves light goes into its cell: what its path gathered
// after the surface it noted, over what light was worth there, is the light that left that surface.
fn cacheSample(slot: u32, pixel: u32, index: u32, radiance: vec3f, sum: vec4f) {
  if (!finite(radiance)) { return; }
  let leaves = leavesLight(index);
  if (index >= ${CACHE_JUDGED[0]}u && index < ${CACHE_JUDGED[1]}u && pixel % ((params.width * params.height + ${CACHE_JUDGE_PIXELS - 1}u) / ${CACHE_JUDGE_PIXELS}u) == 0u) {
    // As relMSE counts it; rounded up or down by chance to a whole number of steps
    let mean = sum.xyz / sum.w;
    let off = radiance - mean;
    let far = min(dot(off * off / (mean * mean + vec3f(0.01)), vec3f(${1 / 3})), ${CACHE_JUDGE_MOST}.0);
    let steps = u32(far * ${CACHE_JUDGE_UNIT}.0 + f32(hash32(pixel ^ hash32(index + 0x2545f491u)) >> 8u) * ${1 / 16777216});
    let last = arrayLength(&cells) - 1u;
    if (leaves) { atomicAdd(&cells[last].red, steps); } else { atomicAdd(&cells[last].green, steps); }
  }
  if (!leaves) { return; }
  let kept = keptOf(slot);
  if (kept.mark == 0u) { return; }
  let chance = hash32(pixelKey(params.seed, params.frame, pixel) ^ hash32(index + 0x68bc21ecu));
  keep(kept.cell, kept.mark, (radiance - kept.gathered) / kept.worth, chance);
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
    var sum = cells[cell].sum + vec4f(vec3f(f32(atomicLoad(&cells[cell].red)), f32(atomicLoad(&cells[cell].green)), f32(atomicLoad(&cells[cell].blue))) * ${1 / CACHE_UNIT}, f32(count));
    if (${renders(RENDER.live)} && sum.w > ${CACHE_LIVE_MOST}.0) { sum *= ${CACHE_LIVE_MOST}.0 / sum.w; }
    cells[cell].sum = sum;
  }
  atomicStore(&cells[cell].high, 0u);
  atomicStore(&cells[cell].low, 0u);
  atomicStore(&cells[cell].count, 0u);
  atomicStore(&cells[cell].red, 0u);
  atomicStore(&cells[cell].green, 0u);
  atomicStore(&cells[cell].blue, 0u);
}
`;
