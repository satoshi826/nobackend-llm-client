import { FEATURE_CACHE, FEATURE_CAUSTICS, FEATURE_SIDES } from '../../prepare.ts';
import { CACHE_CELLS, CACHE_JUDGED, CACHE_JUDGE_MOST, CACHE_JUDGE_PIXELS, CACHE_JUDGE_UNIT, CACHE_LEAVES, CACHE_UNIT } from './cache.ts';
import { BLOCK, GROUP, has } from './storage.ts';

/** Bytes of what the kernels leave for each other, for a path */
export const WORK_BYTES = 96;

/**
 * The kernels: three, each over the paths of a slice of the pool, take every path one segment further: the walk
 * through the trees for the paths' rays (trace), the surfaces (shade), the walk for the ways to a light (shadow).
 * Before them in a pass, plan gives each group of threads without work its next block of pixels. Each invocation
 * owns one pixel of its group's block. A path that ends is added to the pixel's sum and the pixel's next sample
 * starts in the same slot, so a pixel's samples are added in their order whichever group has its block and however
 * large the pool or the slice is: the image does not depend on how the work is cut up.
 */
export const KERNEL = /* wgsl */ `
// What one kernel leaves for the next, for a path
struct Work {
  hit: Hit,
  // Not this path's: the path that is this far along the line of those with a way to a light to follow
  queued: u32,
  // From the first kernel to the second: the hit's sideAt; from the second to the third: lampOwns
  between: vec2f,
  lamps: array<Shadow, 2>,
}
@group(1) @binding(0) var<storage, read_write> work: array<Work>;

// The places are the pixels block by block, so that the threads of a group work on neighbours: rays that meet much
// the same boxes and triangles keep the group's threads from waiting for each other. A block at the right or lower
// edge has places outside the image.
// The pixel of a place, or NONE outside the image
fn placePixel(place: u32) -> u32 {
  let across = (params.width + ${BLOCK - 1}u) / ${BLOCK}u;
  let x = ((place / ${GROUP}u) % across) * ${BLOCK}u + place % ${BLOCK}u;
  let y = ((place / ${GROUP}u) / across) * ${BLOCK}u + (place / ${BLOCK}u) % ${BLOCK}u;
  if (x >= params.width || y >= params.height) { return NONE; }
  return y * params.width + x;
}

// The pixel a slot of the pool works on: its place in its group's block, or NONE
fn slotPixel(slot: u32) -> u32 {
  let held = state.blocks[slot / ${GROUP}u];
  if (held == 0u) { return NONE; }
  return placePixel((held - 1u) * ${GROUP}u + slot % ${GROUP}u);
}

// One thread for each group of the pool, once a pass: a group whose block has all its samples takes the next block
// of the step, or none when all are handed out. Which group gets which block is not the same run to run; a pixel's
// samples do not depend on it.
@compute @workgroup_size(${GROUP})
fn plan(@builtin(global_invocation_id) id: vec3u) {
  let group = id.x;
  if (group >= arrayLength(&state.paths) / ${GROUP}u) { return; }
  let held = state.blocks[group];
  if (held != 0u) {
    let first = (held - 1u) * ${GROUP}u;
    for (var i = 0u; i < ${GROUP}u; i++) {
      let pixel = placePixel(first + i);
      if (pixel != NONE && u32(accum[pixel].w) < params.samples) {
        atomicAdd(&state.busy, 1u);
        return;
      }
    }
    if (${has(FEATURE_CACHE)} && params.samples % ${CACHE_LEAVES}u == ${CACHE_LEAVES - 1}u) {
      // The block's last samples left light for the cells that no next sample is there to put in them: this does,
      // before another block's paths take their slots
      for (var i = 0u; i < ${GROUP}u; i++) {
        let pixel = placePixel(first + i);
        if (pixel == NONE) { continue; }
        let slot = group * ${GROUP}u + i;
        leave(slot, pixelKey(params.seed, params.frame, pixel), u32(accum[pixel].w), keptOf(slot));
        keepFor(slot, Kept());
      }
    }
  }
  let blocks = ((params.width + ${BLOCK - 1}u) / ${BLOCK}u) * ((params.height + ${BLOCK - 1}u) / ${BLOCK}u);
  var taken = 0u;
  if (atomicLoad(&state.next) < blocks) {
    let next = atomicAdd(&state.next, 1u);
    if (next < blocks) { taken = next + 1u; }
  }
  state.blocks[group] = taken;
  if (taken != 0u) { atomicAdd(&state.busy, 1u); }
}

@compute @workgroup_size(${GROUP})
fn trace(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.sliceCount) { return; }
  let slot = params.sliceStart + id.x;
  // The line of paths for the third kernel starts each dispatch empty
  if (id.x == 0u) { atomicStore(&state.queued, 0u); }
  // The pass, counted once, by the pool's first thread: plan has counted the groups with work, and counts them anew
  // in the next pass
  if (slot == 0u) {
    state.passes += 1u;
    state.idle = select(0u, state.idle + 1u, atomicExchange(&state.busy, 0u) == 0u);
  }
  let pixel = slotPixel(slot);
  if (pixel == NONE) { return; }
  let index = u32(accum[pixel].w);
  if (index >= params.samples) { return; }
  var path = state.paths[slot];
  let key = pixelKey(params.seed, params.frame, pixel);
  if (path.bounce == 0u) {
    let ray = cameraRay(pixel, key, index);
    path = Path(ray.origin, 0u, ray.direction, -1.0, vec3f(1.0), NONE, vec3f(0.0), NONE);
    state.paths[slot] = path;
  }
  cutoffs = 0u;
  work[slot].hit = nearest(path, key, index);
  if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)}) { work[slot].between.x = sideAt; }
  if (cutoffs > 0u) { atomicAdd(&state.cutoff, cutoffs); }
}

// The end of a path's segment: a path that ended (bounce 0) goes into its pixel's sum
fn settle(slot: u32, pixel: u32, path: Path) {
  var sum = accum[pixel];
  let index = u32(sum.w);
  if (path.bounce == 0u) {
    if (finite(path.radiance)) {
      sum = vec4f(sum.xyz + path.radiance, sum.w);
    } else {
      atomicAdd(&state.dropped, 1u);
    }
    if (${has(FEATURE_CACHE)} && index >= ${CACHE_JUDGED[0]}u && index < ${CACHE_JUDGED[1]}u && pixel % ((params.width * params.height + ${CACHE_JUDGE_PIXELS - 1}u) / ${CACHE_JUDGE_PIXELS}u) == 0u && finite(path.radiance)) {
      // How far the sample is from the mean of those before it, as relMSE counts it; rounded up or down by chance
      // to a whole number of steps
      let mean = sum.xyz / sum.w;
      let off = path.radiance - mean;
      let far = min(dot(off * off / (mean * mean + vec3f(0.01)), vec3f(${1 / 3})), ${CACHE_JUDGE_MOST}.0);
      let steps = u32(far * ${CACHE_JUDGE_UNIT}.0 + f32(hash32(pixel ^ hash32(index + 0x2545f491u)) >> 8u) * ${1 / 16777216});
      let last = arrayLength(&cache) - 1u;
      if (index % ${CACHE_LEAVES}u == ${CACHE_LEAVES - 2}u) { atomicAdd(&cache[last].red, steps); } else { atomicAdd(&cache[last].green, steps); }
    }
    // The sample, for the cache of light: where the ways to a light were, which are done with (shade leaves it in
    // the cells when the pixel's next sample starts: this kernel may be the one that walks the trees)
    if (${has(FEATURE_CACHE)}) { work[slot].lamps[0].brings = path.radiance; }
    sum.w += 1.0;
    accum[pixel] = sum;
  } else {
    state.paths[slot].radiance = path.radiance;
  }
}

// Only the paths with a way to a light to follow are left for the third kernel, in a line: its groups of threads
// are full of work or have none
// The sample before the one with this index goes into the cells: it is the light that left its first surface towards
// the camera; what its path gathered after the second, over what light was worth there, is the light that left the
// second
fn leave(slot: u32, key: u32, index: u32, kept: Kept) {
  if (kept.firstMark == 0u && kept.second.y == 0u) { return; }
  let sample = work[slot].lamps[0].brings;
  if (!finite(sample)) { return; }
  let chance = hash32(key ^ hash32(index + 0x68bc21ebu));
  if (kept.firstMark != 0u) { keep(kept.first, kept.firstMark, sample, chance); }
  if (kept.second.y != 0u) { keep(kept.second.x, kept.second.y, (sample - kept.gathered) / kept.worth, hash32(chance + 2u)); }
}

@compute @workgroup_size(${GROUP})
fn shade(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.sliceCount) { return; }
  let slot = params.sliceStart + id.x;
  let pixel = slotPixel(slot);
  if (pixel == NONE) { return; }
  let index = u32(accum[pixel].w);
  if (index >= params.samples) { return; }
  var path = state.paths[slot];
  let key = pixelKey(params.seed, params.frame, pixel);
  var lamps = array<Shadow, 2>();
  var kept = Kept();
  // Only the samples that leave light in the cells (advance) have a Kept to carry
  let leaves = index % ${CACHE_LEAVES}u == ${CACHE_LEAVES - 2}u;
  if (${has(FEATURE_CACHE)} && ((leaves && path.bounce != 0u) || (path.bounce == 0u && index % ${CACHE_LEAVES}u == ${CACHE_LEAVES - 1}u))) {
    kept = keptOf(slot);
    if (path.bounce == 0u) {
      // A Kept is used once: the slot is another block's paths' too
      leave(slot, key, index, kept);
      keepFor(slot, Kept());
    }
  }
  let segments = (path.bounce & 0x7fu) + 1u;
  if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)}) { sideAt = work[slot].between.x; }
  if (!advance(&path, key, index, work[slot].hit, &lamps, &kept)) {
    path.bounce = 0u;
    if (${has(FEATURE_CACHE)} && index >= ${CACHE_JUDGED[0]}u && index < ${CACHE_JUDGED[1]}u) {
      let last = arrayLength(&cache) - 1u;
      if (leaves) { atomicAdd(&cache[last].blue, segments); } else { atomicAdd(&cache[last].count, segments); }
    }
  }
  if (${has(FEATURE_CACHE)} && leaves) { keepFor(slot, kept); }
  state.paths[slot] = path;
  if (lamps[0].key == 0u && lamps[1].key == 0u) {
    settle(slot, pixel, path);
    return;
  }
  work[slot].lamps = lamps;
  if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)}) { work[slot].between = lampOwns; }
  work[atomicAdd(&state.queued, 1u)].queued = slot;
}

@compute @workgroup_size(${GROUP})
fn shadow(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= atomicLoad(&state.queued)) { return; }
  let slot = work[id.x].queued;
  var path = state.paths[slot];
  cutoffs = 0u;
  if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)}) { lampOwns = work[slot].between; }
  lit(&path, work[slot].lamps);
  settle(slot, slotPixel(slot), path);
  if (cutoffs > 0u) { atomicAdd(&state.cutoff, cutoffs); }
}

// What the samples left in the cells since the last time goes to what a path may end with
@compute @workgroup_size(${GROUP})
fn merge(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= ${CACHE_CELLS}u) { return; }
  let count = atomicLoad(&cache[id.x].count);
  if (count == 0u) { return; }
  let mark = atomicLoad(&cache[id.x].high);
  let owner = cache[id.x].owner;
  if (mark != ~atomicLoad(&cache[id.x].low) || (owner != 0u && owner != mark)) {
    cache[id.x].owner = MIXED;
  } else {
    cache[id.x].owner = mark;
    cache[id.x].sum += vec4f(vec3f(f32(atomicLoad(&cache[id.x].red)), f32(atomicLoad(&cache[id.x].green)), f32(atomicLoad(&cache[id.x].blue))) * ${1 / CACHE_UNIT}, f32(count));
  }
  atomicStore(&cache[id.x].high, 0u);
  atomicStore(&cache[id.x].low, 0u);
  atomicStore(&cache[id.x].count, 0u);
  atomicStore(&cache[id.x].red, 0u);
  atomicStore(&cache[id.x].green, 0u);
  atomicStore(&cache[id.x].blue, 0u);
}
`;
