// The eye's paths in a render: the image they add to, the pool of paths, what the kernels leave for each other, and
// the passes over the pool as the schedule cuts them up. None of how the work is cut changes the image.
import { put } from '../layout.ts';
import { CAUSTIC_BALLS } from '../prepare.ts';
import { at } from '../vec.ts';
import { COPY_DST, MAP_MODE_READ, MAP_READ, readBuffer, storageBuffer, storageLimit } from './buffers.ts';
import type { EyePipelines, Kernels } from './kernels.ts';
import type { GpuScene } from './scene.ts';
import { WORK_BYTES } from './wgsl/kernels.ts';
import { AIMS_WORD, BLOCK, COUNTER_BYTES, COUNTERS, GROUP, MAX_GROUPS, PARAMS, PATH_BYTES, PATH_HEADER_BYTES, STEP_OFFSET, STEP_WORDS } from './wgsl/storage.ts';

/**
 * The paths a render holds at once, without Schedule.poolPaths: 84 MB of paths and of what the kernels leave for
 * each other, whatever the image's size (and 8 MB of a step's lines, whatever the pool's). Measured
 * (scripts/pathtracer/scoreboard.md, "The pool of paths"): within 2% of a path for every pixel; half as many take
 * 6% longer where the walks through the trees are long.
 */
const DEFAULT_POOL = 1 << 19;
/**
 * The GPU is given work in lists of commands about the time budget long (longer ones stall the page and can lose the
 * device), at most this many before the counters are read back: reading them takes most of a millisecond, in which
 * the GPU has no work (scripts/pathtracer/scoreboard.md, "The pool of paths")
 */
const BATCH_LISTS = 4;

/** How the work is cut up. None of it changes the image. */
export interface Schedule {
  /** Paths held at once (the pool of paths); the device's limits and the image may make it fewer */
  poolPaths?: number;
  /** Paths one dispatch advances. Without it the renderer finds the number that takes about budgetMs. */
  slicePaths?: number;
  /** The time the GPU should be given work for in one piece, in milliseconds */
  budgetMs?: number;
  /** Stop after this many passes, finished or not (to take the render up again later) */
  maxPasses?: number;
}

/**
 * As last measured on a device, whatever the render: the paths of a dispatch and the passes of a list of commands
 * that fit the time budget, and the passes a sample takes
 */
export class Pace {
  slicePaths = 65536;
  listPasses = 1;
  samplePasses = 0;
  /** The paths of the pool the passes were timed over (0: none yet) */
  pool = 0;

  /**
   * What a pass with work took, in milliseconds, keeps a list of commands near the time budget: so many passes to a
   * list, and where a pass alone is longer, so many paths to a dispatch (unless the schedule sets them). A list grows
   * to twice its passes at most: the passes timed may be lighter than the next ones (another scene, the end of a
   * step), and one list much over the budget can lose the device.
   */
  fit(took: number, slice: number, pool: number, schedule: Schedule): void {
    const budget = schedule.budgetMs ?? 30;
    const pass = Math.max(took, 0.05);
    this.listPasses = Math.max(1, Math.min(Math.floor(budget / pass), this.listPasses * 2));
    this.pool = pool;
    if (schedule.slicePaths === undefined) {
      const dispatch = Math.max((pass * slice) / pool, 0.5);
      this.slicePaths = Math.max(4096, Math.min(GROUP * 65535, Math.round((slice * Math.min(4, Math.max(0.25, budget / dispatch))) / GROUP) * GROUP));
    }
  }
}

/** What the passes of a call have come to (RenderResult) */
export interface Counts {
  passes: number;
  dispatches: number;
  dropped: number;
  cutoff: number;
}

export class Pool {
  /** The image's pixels, and the paths held at once */
  readonly pixels: number;
  readonly size: number;
  /** Each pixel's sum and count of samples; the paths, behind their counters, the groups' blocks and the lines */
  readonly accum: GPUBuffer;
  readonly paths: GPUBuffer;
  /** What every kernel is bound to (group 0): the uniform block, the scene, the paths and the image */
  readonly bindings: GPUBindGroup;
  /** Samples left out and rays given up so far, as the counters last read (RenderResult) */
  dropped: number;
  cutoff: number;

  private readonly kernels: Kernels;
  /** What the kernels leave for each other, and the buffer the counters are read back through */
  private readonly work: GPUBuffer;
  private readonly counters: GPUBuffer;
  /** The kernels, and their own bindings (group 1): set by bind */
  private pipelines: EyePipelines | null = null;
  private own: GPUBindGroup | null = null;

  /**
   * The pool for an image of a scene: empty, or as a checkpoint has it (`from`). It holds no more paths than there
   * are places (one for each pixel of each block, the blocks at the edges whole), than the schedule asks for and than
   * fit a buffer of the device, in whole groups: a group of threads is one 8×8 block of pixels.
   */
  constructor(kernels: Kernels, scene: GpuScene, width: number, height: number, schedule: Schedule, from?: { accum: Float32Array; paths: Uint8Array }) {
    const { device } = kernels;
    const places = Math.ceil(width / BLOCK) * Math.ceil(height / BLOCK) * GROUP;
    const most = Math.min(places, schedule.poolPaths ?? DEFAULT_POOL, MAX_GROUPS * GROUP, (storageLimit(device) - PATH_HEADER_BYTES) / Math.max(PATH_BYTES, WORK_BYTES));
    this.kernels = kernels;
    this.pixels = width * height;
    this.size = Math.max(GROUP, Math.floor(most / GROUP) * GROUP);
    if (from && from.paths.byteLength !== PATH_HEADER_BYTES + this.size * PATH_BYTES) throw new Error('The checkpoint was made with another size of the pool of paths');
    this.accum = storageBuffer(device, 'the image', this.pixels * 16, from?.accum);
    this.paths = storageBuffer(device, 'the paths', PATH_HEADER_BYTES + this.size * PATH_BYTES, from?.paths);
    this.bindings = kernels.sceneBindings(scene, this.paths, this.accum);
    this.work = storageBuffer(device, 'what the kernels leave for each other', this.size * WORK_BYTES);
    this.counters = device.createBuffer({ size: COUNTER_BYTES, usage: MAP_READ | COPY_DST });
    // The counters a checkpoint's paths begin with
    const counted = (counter: number): number => (from ? new DataView(from.paths.buffer, from.paths.byteOffset).getUint32(counter * 4, true) : 0);
    this.dropped = counted(COUNTERS.dropped);
    this.cutoff = counted(COUNTERS.cutoff);
  }

  /** The kernels the passes run from here on, with the photons and the cache of light's cells where the render has them */
  bind(pipelines: EyePipelines, photons?: GPUBuffer, cells?: GPUBuffer): void {
    this.pipelines = pipelines;
    this.own = this.kernels.workBindings(this.work, photons, cells);
  }

  /** What bind set */
  private get bound(): { pipelines: EyePipelines; own: GPUBindGroup } {
    if (!this.pipelines || !this.own) throw new Error('The pool has no kernels yet');
    return { pipelines: this.pipelines, own: this.own };
  }

  /** A step begins: every block of pixels is handed out once more */
  beginStep(): void {
    this.kernels.device.queue.writeBuffer(this.paths, STEP_OFFSET, new Uint32Array(STEP_WORDS));
  }

  /** The passes of a list of commands over this pool: fewer than timed where the pool timed was smaller */
  private listPasses(pace: Pace): number {
    return Math.max(1, Math.floor(pace.listPasses * Math.min(1, pace.pool / this.size || 1)));
  }

  /**
   * Passes over the pool until every block has the step's samples (`samples` more than before it), or until the
   * schedule's passes are used up: whether the step is done. The passes go in batches, and the counters are read back
   * after each.
   */
  async step(samples: number, block: ArrayBuffer, schedule: Schedule, pace: Pace, counts: Counts): Promise<boolean> {
    // A step of one sample keeps its paths in a line (wgsl/kernels.ts): a slot is done after its one path, and a pass
    // over the line has no threads without work. In a longer step a slot has work nearly to the end, and its
    // neighbours in the line are not those of its block (scripts/pathtracer/scoreboard.md, "The pool of paths").
    put(new Uint32Array(block), 0, PARAMS, { lined: samples === 1 ? 1 : 0 });
    // As many passes as the last step took for as many samples, and one more, which finds no work left
    const expected = Math.ceil(pace.samplePasses * samples) + 1;
    for (let done = 0; ; ) {
      // What is left of them, a batch at a time. Where they were too few: an eighth more (a step's passes differ
      // by a few from the last step's), or with nothing measured yet as many again
      const more = pace.samplePasses > 0 ? (done >> 3) + 1 : done + 1;
      const listPasses = this.listPasses(pace);
      let count = Math.min(Math.max(expected - done, more), BATCH_LISTS * listPasses);
      if (schedule.maxPasses !== undefined) count = Math.min(count, schedule.maxPasses - counts.passes);
      if (count <= 0) return false;
      const slice = Math.min(schedule.slicePaths ?? pace.slicePaths, this.size);
      const start = performance.now();
      const dispatches = this.passes(block, count, slice, listPasses);
      const counters = await this.readCounters();
      const took = performance.now() - start;
      counts.passes += count;
      counts.dispatches += dispatches;
      this.dropped = counts.dropped = at(counters, COUNTERS.dropped);
      this.cutoff = counts.cutoff = at(counters, COUNTERS.cutoff);
      const idle = at(counters, COUNTERS.idle);
      // Only the passes with work are timed: the idle ones at a step's end take next to nothing
      const busy = count - Math.min(idle, count);
      if (busy > 0) pace.fit(took / busy, slice, this.size, schedule);
      if (idle > 0) {
        pace.samplePasses = (at(counters, COUNTERS.passes) - idle) / samples;
        return true;
      }
      done += count;
    }
  }

  /**
   * `count` passes over the pool, a slice of it to a dispatch: the dispatches. In a pass plan goes once, before the
   * first slice, and the three kernels over each slice. Where one slice is the whole pool, every pass has the same
   * uniform block: passes share a list of commands, `listPasses` of them at most.
   */
  private passes(block: ArrayBuffer, count: number, slice: number, listPasses: number): number {
    const { device } = this.kernels;
    const { pipelines, own } = this.bound;
    const words = new Uint32Array(block);
    let dispatches = 0;
    let list: { encoder: GPUCommandEncoder; commands: GPUComputePassEncoder } | null = null;
    for (let n = 0; n < count; n++) {
      for (let sliceStart = 0; sliceStart < this.size; sliceStart += slice) {
        const sliceCount = Math.min(slice, this.size - sliceStart);
        if (!list) {
          put(words, 0, PARAMS, { sliceStart, sliceCount });
          this.kernels.setParams(block);
          const encoder = device.createCommandEncoder();
          const commands = encoder.beginComputePass();
          commands.setBindGroup(0, this.bindings);
          commands.setBindGroup(1, own);
          list = { encoder, commands };
        }
        const { encoder, commands } = list;
        if (sliceStart === 0) {
          commands.setPipeline(pipelines.plan);
          commands.dispatchWorkgroups(Math.ceil(this.size / GROUP / GROUP));
        }
        for (const pipeline of [pipelines.trace, pipelines.shade, pipelines.shadow]) {
          commands.setPipeline(pipeline);
          commands.dispatchWorkgroups(Math.ceil(sliceCount / GROUP));
        }
        dispatches++;
        if (slice < this.size || n === count - 1 || (n + 1) % listPasses === 0) {
          commands.end();
          device.queue.submit([encoder.finish()]);
          list = null;
        }
      }
    }
    return dispatches;
  }

  /** What is counted for the links' balls (PathBuffer.aims), once the work given so far is done */
  async aims(): Promise<Uint32Array> {
    return (await this.readCounters()).subarray(AIMS_WORD, AIMS_WORD + 2 * CAUSTIC_BALLS);
  }

  /** The counters at the start of the paths' buffer, once the work given so far is done */
  private async readCounters(): Promise<Uint32Array> {
    const { device } = this.kernels;
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(this.paths, 0, this.counters, 0, COUNTER_BYTES);
    device.queue.submit([encoder.finish()]);
    await this.counters.mapAsync(MAP_MODE_READ);
    const counters = new Uint32Array(this.counters.getMappedRange().slice(0));
    this.counters.unmap();
    return counters;
  }

  /** One kernel that is bound as the eye's are, over so many groups of threads */
  dispatch(pipeline: GPUComputePipeline, groups: number): void {
    const { device } = this.kernels;
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setBindGroup(0, this.bindings);
    pass.setBindGroup(1, this.bound.own);
    pass.setPipeline(pipeline);
    pass.dispatchWorkgroups(groups);
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  /** Its part of a checkpoint: the image's sums and the paths as they stand */
  async save(): Promise<{ accum: Float32Array; paths: Uint8Array }> {
    const { device } = this.kernels;
    return { accum: new Float32Array(await readBuffer(device, this.accum)), paths: new Uint8Array(await readBuffer(device, this.paths)) };
  }

  release(): void {
    this.accum.destroy();
    this.paths.destroy();
    this.work.destroy();
    this.counters.destroy();
  }
}
