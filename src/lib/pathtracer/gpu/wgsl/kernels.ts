import { FEATURE_CAUSTICS, FEATURE_SIDES, FEATURE_WITHIN } from '../../prepare.ts';
import { declared, EYE_GROUP } from './bindings.ts';
import { CACHE_KERNEL } from './cache.ts';
import { BLOCK, GROUP, MAX_GROUPS, RENDER, has, renders } from './storage.ts';

/** Bytes of what the kernels leave for each other, for a path */
export const WORK_BYTES = 96;

/**
 * The kernels: three, each over the paths of a slice of the pool, take every path one segment further: the walk
 * through the trees for the paths' rays (trace), the surfaces (shade), the walk for the ways to a light (shadow).
 * Before them in a pass, plan gives each group of threads without work its next block of pixels. Each invocation
 * owns one pixel of its group's block. A path that ends is added to the pixel's sum and the pixel's next sample
 * (or the sample's second path: RENDER.twice) starts in the same slot, so a pixel's samples are added in their order whichever group has its block and however
 * large the pool or the slice is: the image does not depend on how the work is cut up.
 *
 * In a step of one sample (params.lined) the first two kernels go along a line of the slots with work, not over
 * every slot: the second kernel writes the next pass's line, and plan adds a new block's slots to the pass's. Which
 * thread takes a slot changes nothing in what the slot's path does.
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
${declared(EYE_GROUP, 'work')}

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

// Where a line starts among the two, which the passes use in turn: this pass's (0) or the next pass's (1)
fn lineStart(next: u32) -> u32 { return ((state.passes + next) & 1u) * ${MAX_GROUPS * GROUP}u; }

// The slot of a thread of the first two kernels: the thread's own, or in a step whose paths are kept in a line the
// one that far along the pass's line (NONE past its end)
fn lineSlot(along: u32) -> u32 {
  if (params.lined == 0u) { return along; }
  if (along >= atomicLoad(&state.line)) { return NONE; }
  return state.lines[lineStart(0u) + along];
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
  }
  let blocks = ((params.width + ${BLOCK - 1}u) / ${BLOCK}u) * ((params.height + ${BLOCK - 1}u) / ${BLOCK}u);
  var taken = 0u;
  if (atomicLoad(&state.next) < blocks) {
    let next = atomicAdd(&state.next, 1u);
    if (next < blocks) { taken = next + 1u; }
  }
  state.blocks[group] = taken;
  if (taken == 0u) { return; }
  atomicAdd(&state.busy, 1u);
  // The new block's slots join the pass's line
  if (params.lined != 0u) {
    let along = lineStart(0u) + atomicAdd(&state.line, ${GROUP}u);
    for (var i = 0u; i < ${GROUP}u; i++) { state.lines[along + i] = group * ${GROUP}u + i; }
  }
}

@compute @workgroup_size(${GROUP})
fn trace(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.sliceCount) { return; }
  // The line of paths for the third kernel starts each dispatch empty
  if (id.x == 0u) { atomicStore(&state.queued, 0u); }
  // Once a pass, by the pool's first thread: plan has counted the groups with work, and counts them anew in the
  // next pass
  if (params.sliceStart + id.x == 0u) { state.idle = select(0u, state.idle + 1u, atomicExchange(&state.busy, 0u) == 0u); }
  let slot = lineSlot(params.sliceStart + id.x);
  if (slot == NONE) { return; }
  let pixel = slotPixel(slot);
  if (pixel == NONE) { return; }
  let index = u32(accum[pixel].w);
  if (index >= params.samples) { return; }
  var path = state.paths[slot];
  let key = pixelKey(params.seed, params.frame, pixel);
  if (path.status == 0u) {
    let ray = cameraRay(pixel, key, index);
    var instance = NONE;
    if (${has(FEATURE_WITHIN)}) {
      // Within no solid, but where the camera may be in one (params.submerged): then the one a ray upwards finds
      var solid = 0u;
      if (params.submerged != 0u) {
        rayKey = hash32(key ^ 0x77697468u) & 0xfffffffcu;
        solid = solidAround(ray.origin);
      }
      instance = leavingWithin(NONE, solid);
    }
    path = Path(ray.origin, 0u, ray.direction, -1.0, vec3f(1.0), instance, vec3f(0.0), NONE);
    state.paths[slot] = path;
  }
  cutoffs = 0u;
  work[slot].hit = nearest(path, key, index);
  if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)}) { work[slot].between.x = sideAt; }
  if (cutoffs > 0u) { atomicAdd(&state.cutoff, cutoffs); }
}

// The end of a path's segment: a path that ended (status 0) goes into its pixel's sum
fn settle(slot: u32, pixel: u32, path: Path) {
  var sum = accum[pixel];
  let index = u32(sum.w);
  if (path.status == 0u) {
    if (finite(path.radiance)) {
      sum = vec4f(sum.xyz + path.radiance, sum.w);
    } else {
      atomicAdd(&state.dropped, 1u);
    }
    if (${renders(RENDER.cache)}) {
      cacheTurn = cacheTurnOf(pixel);
      cacheSample(slot, pixel, index, path.radiance, sum);
    }
    if (${renders(RENDER.twice)}) {
      // A path that crossed the first pane it met leaves half a sample: its twin, which the pane reflects, is the
      // other half
      sum.w = floor(sum.w) + select(1.0, 0.5, u32(fract(sum.w) * 4.0 + 0.5) == 1u);
    } else {
      sum.w += 1.0;
    }
    accum[pixel] = sum;
  } else {
    state.paths[slot].radiance = path.radiance;
  }
}

@compute @workgroup_size(${GROUP})
fn shade(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.sliceCount) { return; }
  let slot = lineSlot(params.sliceStart + id.x);
  if (slot == NONE) { return; }
  let pixel = slotPixel(slot);
  if (pixel == NONE) { return; }
  let index = u32(accum[pixel].w);
  if (index >= params.samples) { return; }
  var path = state.paths[slot];
  let key = pixelKey(params.seed, params.frame, pixel);
  var lamps = array<Shadow, 2>();
  var kept = Kept();
  if (${renders(RENDER.cache)}) {
    cacheTurn = cacheTurnOf(pixel);
    kept = cacheCarried(slot, index, path.status);
  }
  let segments = scatterings(path.status) + 1u;
  if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)}) { sideAt = work[slot].between.x; }
  // How far the pixel's sample is where a path goes both ways at a pane (path.ts paneStage): the quarters of its count
  var stage = 0u;
  if (${renders(RENDER.twice)}) { stage = u32(fract(accum[pixel].w) * 4.0 + 0.5); }
  paneStage = stage;
  let ended = !advance(&path, key, index, work[slot].hit, &lamps, &kept);
  if (paneStage != stage) { accum[pixel].w = f32(index) + 0.25 * f32(paneStage); }
  if (ended) { path.status = 0u; }
  if (${renders(RENDER.cache)}) { cacheCarry(slot, index, kept, ended, segments); }
  state.paths[slot] = path;
  // A slot whose path goes on, or whose pixel has a sample of the step left or a twin to follow, is in the next pass's line
  if (params.lined != 0u && (!ended || index + 1u < params.samples || paneStage == 1u)) { state.lines[lineStart(1u) + atomicAdd(&state.lineNext, 1u)] = slot; }
  // Only the paths with a way to a light to follow are left for the third kernel, in a line: its groups of threads
  // are full of work or have none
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
  // The pass ends with the pool's last dispatch, counted by its first thread: the next pass's line is now the line
  if (id.x == 0u && params.sliceStart + params.sliceCount >= arrayLength(&state.paths)) {
    atomicStore(&state.line, atomicExchange(&state.lineNext, 0u));
    state.passes += 1u;
  }
  if (id.x >= atomicLoad(&state.queued)) { return; }
  let slot = work[id.x].queued;
  var path = state.paths[slot];
  cutoffs = 0u;
  if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)}) { lampOwns = work[slot].between; }
  lit(&path, work[slot].lamps);
  settle(slot, slotPixel(slot), path);
  if (cutoffs > 0u) { atomicAdd(&state.cutoff, cutoffs); }
}
${CACHE_KERNEL}`;
