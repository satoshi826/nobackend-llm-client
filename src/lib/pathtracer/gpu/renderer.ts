// The GPU renderer (WebGPU compute). It works in a page and in a dedicated worker, with or without a canvas, and
// asks the device for nothing beyond the limits every WebGPU device has.
//
// The image depends only on (scene, camera, options): not on the size of the pool of paths, the slice or the time
// budget of the schedule, nor on where a render was stopped and taken up again. Within one device, browser version and build
// of this code it is the same bits every time.
import { put } from '../layout.ts';
import { ALL_FEATURES, FEATURE_CACHE, FEATURE_CAUSTIC_LAMPS, FEATURE_CAUSTICS, FEATURE_LENS, prepareScene, type PreparedScene } from '../prepare.ts';
import { cameraBasis, type Camera, type RenderOptions, type Scene } from '../scene.ts';
import { at } from '../vec.ts';
import { cacheBytes, choose, chooses, CHOSEN_AT, MERGE_GROUPS, nextMerge, type CacheChoice } from './cache.ts';
import { CELL_BYTES } from './wgsl/cache.ts';
import { GUIDES } from './wgsl/guides.ts';
import { FUNCTIONS } from './wgsl/index.ts';
import { KERNEL, WORK_BYTES } from './wgsl/kernels.ts';
import { LIGHT, SPLAT_UNIT, SUM, SUM_WORDS } from './wgsl/light.ts';
import { MAX_BOUNCES } from './wgsl/path.ts';
import { GATHER_PHOTONS, GATHER_SLOTS, PHOTON_WORDS, SLOT_WORDS } from './wgsl/photons.ts';
import { PRESENT, SIZE } from './wgsl/present.ts';
import { BLOCK, COUNTER_BYTES, COUNTERS, GROUP, MAX_GROUPS, PARAMS, PARAMS_BYTES, PATH_BYTES, PATH_HEADER_BYTES, STEP_OFFSET, STEP_WORDS } from './wgsl/storage.ts';

/** The most samples a pixel takes: its sum is a 32-bit float, and past this the last samples would be rounded away */
export const MAX_SAMPLES = 65536;

/**
 * The paths a render holds at once, without Schedule.poolPaths: 84 MB of paths and of what the kernels leave for
 * each other, whatever the image's size. Measured (scripts/pathtracer/scoreboard.md, "The pool of paths"): within 2%
 * of a path for every pixel; half as many take 6% longer where the walks through the trees are long.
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
 * Paths that leave the lamps for each pixel and sample, where the light's kernel works (RenderOptions.caustics).
 * Measured on the caustic scenes (scripts/pathtracer/scoreboard.md): with this many each sample has photons of its own
 * (GATHER_PHOTONS), and the gathered caustics have a sixth to an eighth of the blotches they had with an eighth as
 * many, for twice the time a sample; more fill the grid no better.
 */
export const CAUSTIC_PATHS = 0.5;
/**
 * The radius the paths of the eye gather photons in (wgsl/photons.ts gathered) in the first stretch of rounds: this many
 * pixels as wide as one is at the distance of the nearest links' middle. Stretch by stretch its square shrinks by
 * (i + GATHER_SHRINK) / (i + 1) after stretch i (Knaus and Zwicker 2011, a radius for all): the light it moves about
 * goes to nothing, and the image to the exact one. With a stretch a sample (CAUSTIC_PATHS) a focused caustic is as
 * sharp at each count of samples as it was with 2 and stretches of 8; 4 has a third less noise at 16 samples and
 * blurs more.
 */
const GATHER_START = 3;
const GATHER_SHRINK = 2 / 3;
/**
 * How far a photon's wavelength may be from that of the path that gathers it, in rows of the wavelengths' table, in
 * the first stretch: light is blurred across the spectrum as it is within the radius, and the span shrinks as the
 * radius does, to the path's own wavelength alone. Without it a path gathers one photon in 255 of those near it.
 */
const GATHER_SPAN = 8;

/** A render stopped part-way: everything needed to take it up again, on this device or another */
export interface Checkpoint {
  accum: Float32Array;
  paths: Uint8Array;
  /** The samples every pixel has, and those the step in progress goes to (none: no step is in progress) */
  reached: number;
  step?: number;
  /** The light's kernel's sums and the rounds they hold, where it works, and the last stretch's photons */
  light?: { sums: Uint32Array; rounds: number; photons: Uint8Array };
  /** The cache of light's cells and the samples every pixel had when they last took in, where the render has it */
  cache?: { cells: Uint8Array; merged: number };
  /** What a render that chooses whether the cache of light stays has chosen, once it has */
  choice?: CacheChoice;
}

/**
 * The light's kernel's part of a render: its sums (8 words a pixel), the rounds done, the paths of a round and the
 * rounds of a stretch, the buffer its photons are in, and the radius of the first stretch
 */
interface LightWork {
  sums: GPUBuffer;
  bindings: GPUBindGroup;
  pipeline: GPUComputePipeline;
  rounds: number;
  paths: number;
  stretch: number;
  photons: GPUBuffer;
  start: number;
}

export interface RenderResult {
  /** Whether every pixel has all its samples */
  done: boolean;
  passes: number;
  dispatches: number;
  /** Samples left out because they were not finite */
  dropped: number;
  /** Rays given up because they visited too many nodes */
  cutoff: number;
  /**
   * Where the render chooses (RenderOptions.cache), once it has: whether the cache of light stays, and what the
   * choice was made from. noise: the samples' spread with the cache over that without; work: the segments of a
   * path, likewise.
   */
  cache?: CacheChoice;
}

/** The kernels of a render, and what they leave for each other. merge: where the features have the cache of light. */
interface Kernels {
  pipelines: Record<'plan' | 'trace' | 'shade' | 'shadow', GPUComputePipeline> & { merge?: GPUComputePipeline };
  work: GPUBuffer;
  bindings: GPUBindGroup;
}

// GPUBufferUsage and GPUMapMode, by their values in the specification: TypeScript's DOM types name only their types
const MAP_READ = 0x1;
const COPY_SRC = 0x4;
const COPY_DST = 0x8;
const UNIFORM = 0x40;
const STORAGE = 0x80;
// GPUShaderStage
const COMPUTE = 0x4;
const MAP_MODE_READ = 0x1;
// GPUTextureUsage
const TEXTURE_COPY_DST = 0x2;
const TEXTURE_BINDING = 0x4;

/** A scene on the device: the BVH, the triangles, and the tables with the triangles' attributes after them (from the vec4 `attributes` on) */
interface GpuScene {
  prepared: PreparedScene;
  buffers: GPUBuffer[];
  attributes: number;
  textures: GPUTextureView;
}

/** The scene's textures as the shader reads them: one layer each, refused with a reason when the device cannot hold them */
export function uploadTextures(device: GPUDevice, { width, height, layers, data }: PreparedScene['textures']): GPUTextureView {
  const { maxTextureDimension2D, maxTextureArrayLayers } = device.limits;
  if (width > maxTextureDimension2D || height > maxTextureDimension2D) throw new Error(`Too large for this device: a texture of ${width} × ${height}, and a side is at most ${maxTextureDimension2D}`);
  if (layers > maxTextureArrayLayers) throw new Error(`Too many for this device: ${layers} textures, and it holds ${maxTextureArrayLayers}`);
  const texture = device.createTexture({ size: [width, height, layers], format: 'rgba8unorm', usage: TEXTURE_BINDING | TEXTURE_COPY_DST });
  // A layer at a time: one write of all of them can be more than a device takes in one piece
  const layerBytes = width * height * 4;
  for (let layer = 0; layer < layers; layer++) {
    device.queue.writeTexture({ texture, origin: [0, 0, layer] }, data.subarray(layer * layerBytes, (layer + 1) * layerBytes), { bytesPerRow: width * 4 }, [width, height, 1]);
  }
  return texture.createView({ dimension: '2d-array' });
}

/** The uniform block for a scene on the device, a camera and options; the slice is filled in for each dispatch */
function paramsBlock(scene: GpuScene, camera: Camera, options: RenderOptions): ArrayBuffer {
  const basis = cameraBasis(camera, options.width, options.height);
  const block = new ArrayBuffer(PARAMS_BYTES);
  put(new Float32Array(block), 0, PARAMS, { camPos: basis.position, camRight: basis.right, camUp: basis.up, camForward: basis.forward, lens: basis.lens, focus: basis.focus, lightPaths: lightPaths(options) / (options.width * options.height) });
  put(new Uint32Array(block), 0, PARAMS, {
    width: options.width, height: options.height, samples: options.samples, maxBounces: Math.min(options.maxBounces, MAX_BOUNCES),
    rrStart: options.rrStart, seed: options.seed, frame: options.frame, mitsuba: options.surface === 'mitsuba' ? 1 : 0,
    attributes: scene.attributes, flags: options.sampler === 'independent' ? 1 : 0
  });
  return block;
}

/** The paths the light's kernel sends for each sample, where it works */
function lightPaths(options: RenderOptions): number {
  return Math.max(64, Math.round(options.width * options.height * (typeof options.caustics === 'number' ? options.caustics : CAUSTIC_PATHS)));
}

/** The rounds of the light's kernel in a stretch: as many as make the photons the grid holds (GATHER_PHOTONS) */
function stretchRounds(options: RenderOptions): number {
  return Math.max(1, Math.round((GATHER_PHOTONS * options.width * options.height) / lightPaths(options)));
}

/** The radius photons are gathered in in a stretch of rounds, from the first stretch's (GATHER_SHRINK) */
function gatherRadius(start: number, stretch: number): number {
  let square = 1;
  for (let i = 1; i <= stretch; i++) square *= (i + GATHER_SHRINK) / (i + 1);
  return start * Math.sqrt(square);
}

export class Renderer {
  readonly device: GPUDevice;
  private readonly module: GPUShaderModule;
  private readonly layout: GPUBindGroupLayout;
  // The guides' shader and pipelines, made when guides are first asked for
  private guideModule: GPUShaderModule | null = null;
  private readonly guidePipelines = new Map<number, Promise<GPUComputePipeline>>();
  // The light's kernel (caustics), made when first asked for
  private lightModule: GPUShaderModule | null = null;
  private lightLayout: GPUBindGroupLayout | null = null;
  private readonly lightPipelines = new Map<number, Promise<GPUComputePipeline>>();
  private readonly workLayout: GPUBindGroupLayout;
  private readonly noPhotons: GPUBuffer;
  private readonly noCache: GPUBuffer;
  // The kernels for each set of features (prepare.ts) scenes have used: the shader without what a scene does not use
  private readonly pipelines = new Map<number, Promise<Kernels['pipelines']>>();
  private readonly params: GPUBuffer;
  private readonly counters: GPUBuffer;
  private readonly scenes = new WeakMap<Scene, GpuScene>();
  private context: GPUCanvasContext | null = null;
  private presentPipeline: GPURenderPipeline | null = null;
  // The render in progress: what it renders, its buffers and how far it is. cache: the cache of light's cells and
  // the samples every pixel had when they last took in; none once a render that chooses ('auto') went on without it.
  private current: { key: string; scene: Scene; pixels: number; pool: number; accum: GPUBuffer; paths: GPUBuffer; bindings: GPUBindGroup; features: number; kernels: Kernels; cache: { cells: GPUBuffer; merged: number } | null; choice: CacheChoice | null; reached: number; step: number | null; light: LightWork | null } | null = null;
  // The paths of a dispatch and the passes of a list of commands that fit the time budget, and the passes a sample
  // takes, as last measured
  private slicePaths = 65536;
  private listPasses = 1;
  private samplePasses = 0;

  private constructor(device: GPUDevice) {
    this.device = device;
    this.module = device.createShaderModule({ code: FUNCTIONS + KERNEL });
    const storage = (binding: number, type: GPUBufferBindingType): GPUBindGroupLayoutEntry => ({ binding, visibility: COMPUTE, buffer: { type } });
    this.layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: COMPUTE, buffer: { type: 'uniform' } },
        ...[1, 2, 3].map((binding) => storage(binding, 'read-only-storage')),
        storage(4, 'storage'),
        storage(5, 'storage'),
        { binding: 6, visibility: COMPUTE, texture: { sampleType: 'float', viewDimension: '2d-array' } }
      ]
    });
    this.workLayout = device.createBindGroupLayout({ entries: [storage(0, 'storage'), storage(2, 'read-only-storage'), storage(3, 'storage')] });
    // Bound where a render has no photons, and where it has no cache of light
    this.noPhotons = device.createBuffer({ size: 16, usage: STORAGE });
    this.noCache = device.createBuffer({ size: CELL_BYTES, usage: STORAGE });
    this.params = device.createBuffer({ size: PARAMS_BYTES, usage: UNIFORM | COPY_DST });
    this.counters = device.createBuffer({ size: COUNTER_BYTES, usage: MAP_READ | COPY_DST });
  }

  /** A renderer on a device of its own, made with the default limits; with a canvas it can show the image (present) */
  static async create(canvas?: OffscreenCanvas | HTMLCanvasElement): Promise<Renderer> {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new Error('WebGPU is not available here');
    const device = await adapter.requestDevice();
    const renderer = new Renderer(device);
    // The shader of the plainest scene, so that what is wrong with the shader shows here
    await renderer.kernels(0);
    if (canvas) {
      const context = canvas.getContext('webgpu');
      if (!(context instanceof GPUCanvasContext)) throw new Error('The canvas gives no WebGPU context');
      const format = navigator.gpu.getPreferredCanvasFormat();
      context.configure({ device, format, alphaMode: 'opaque' });
      const present = device.createShaderModule({ code: PRESENT });
      renderer.context = context;
      renderer.presentPipeline = await device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: present, entryPoint: 'corner' },
        fragment: { module: present, entryPoint: 'show', targets: [{ format }] }
      });
    }
    return renderer;
  }

  /** The kernels for the features: the three and plan, and with the cache of light the one by which its cells take in */
  private kernels(features: number): Promise<Kernels['pipelines']> {
    let made = this.pipelines.get(features);
    if (!made) {
      const layout = this.device.createPipelineLayout({ bindGroupLayouts: [this.layout, this.workLayout] });
      const one = (entryPoint: string): Promise<GPUComputePipeline> => this.device.createComputePipelineAsync({ layout, compute: { module: this.module, entryPoint, constants: { FEATURES: features >>> 0 } } });
      const merge = (features & FEATURE_CACHE) !== 0 ? one('merge') : undefined;
      made = Promise.all([one('plan'), one('trace'), one('shade'), one('shadow'), merge]).then(([plan, trace, shade, shadow, merge]) => ({ plan, trace, shade, shadow, ...(merge ? { merge } : {}) }));
      this.pipelines.set(features, made);
    }
    return made;
  }

  /** A storage buffer holding the data, refused with a reason when the device cannot hold it */
  private storage(what: string, size: number, data?: AllowSharedBufferSource): GPUBuffer {
    const limit = Math.min(this.device.limits.maxStorageBufferBindingSize, this.device.limits.maxBufferSize);
    if (size > limit) throw new Error(`Too large for this device: ${what} takes ${size} bytes, and a buffer holds ${limit}`);
    const buffer = this.device.createBuffer({ size: Math.max(16, Math.ceil(size / 4) * 4), usage: STORAGE | COPY_SRC | COPY_DST });
    if (data) this.device.queue.writeBuffer(buffer, 0, data);
    return buffer;
  }

  private upload(scene: Scene): GpuScene {
    const known = this.scenes.get(scene);
    if (known) return known;
    const prepared = prepareScene(scene);
    // One buffer for the tables and the attributes: a shader stage has 8 storage buffers (wgsl/storage.ts)
    const attributes = Math.ceil(prepared.tables.byteLength / 16);
    const tables = this.storage("the instances, materials and lights, and the triangles' attributes", attributes * 16 + prepared.attributes.byteLength, prepared.tables);
    this.device.queue.writeBuffer(tables, attributes * 16, prepared.attributes);
    const buffers = [this.storage('the BVH', prepared.nodes.byteLength, prepared.nodes), this.storage('the triangles', prepared.triangles.byteLength, prepared.triangles), tables];
    const uploaded = { prepared, buffers, attributes, textures: uploadTextures(this.device, prepared.textures) };
    this.scenes.set(scene, uploaded);
    return uploaded;
  }

  /**
   * Renders until every pixel has options.samples samples. Called again with the same scene, camera and options but
   * more samples, it goes on from where it is; with anything else changed it starts anew. `from` takes up a render
   * another renderer stopped.
   */
  async render(scene: Scene, camera: Camera, options: RenderOptions, schedule: Schedule = {}, from?: Checkpoint): Promise<RenderResult> {
    const { device } = this;
    if (options.samples > MAX_SAMPLES) throw new Error(`At most ${MAX_SAMPLES} samples for a pixel`);
    const pixels = options.width * options.height;
    const key = JSON.stringify([camera, { ...options, samples: 0 }]);
    if (!this.current || this.current.key !== key || this.current.scene !== scene || from) {
      this.current?.accum.destroy();
      this.current?.paths.destroy();
      this.current?.kernels.work.destroy();
      this.current?.cache?.cells.destroy();
      this.current?.light?.sums.destroy();
      this.current?.light?.photons.destroy();
      const limit = Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize);
      // The places: one for each pixel of each block, the blocks at the edges whole. The pool holds no more paths
      // than there are places, in whole groups: a group of threads is one 8×8 block of pixels.
      const places = Math.ceil(options.width / BLOCK) * Math.ceil(options.height / BLOCK) * GROUP;
      const pool = Math.max(GROUP, Math.floor(Math.min(places, schedule.poolPaths ?? DEFAULT_POOL, MAX_GROUPS * GROUP, (limit - PATH_HEADER_BYTES) / Math.max(PATH_BYTES, WORK_BYTES)) / GROUP) * GROUP);
      const accum = this.storage('the image', pixels * 16, from?.accum);
      const paths = this.storage('the paths', PATH_HEADER_BYTES + pool * PATH_BYTES, from?.paths);
      if (from && from.paths.byteLength !== PATH_HEADER_BYTES + pool * PATH_BYTES) throw new Error('The checkpoint was made with another size of the pool of paths');
      const bindings = device.createBindGroup({
        layout: this.layout,
        entries: [...[this.params, ...this.upload(scene).buffers, paths, accum].map((buffer, binding) => ({ binding, resource: { buffer } })), { binding: 6, resource: this.upload(scene).textures }]
      });
      // A render taken up has the cache of light where the one that was stopped still had it
      const features = this.features(scene, camera, options) & ~(from && !from.cache ? FEATURE_CACHE : 0);
      const pipelines = await this.kernels(features);
      // The kernels without the cache are compiled meanwhile: there when the render chooses against it
      if ((features & FEATURE_CACHE) !== 0 && chooses(options.cache) && !from?.choice) void this.kernels(features & ~FEATURE_CACHE);
      const light = (features & FEATURE_CAUSTICS) !== 0 ? await this.lightWork(scene, camera, options, features, from?.light) : null;
      const cache = (features & FEATURE_CACHE) !== 0 ? { cells: this.storage('the cache of light', cacheBytes(pool), from?.cache?.cells), merged: from?.cache?.merged ?? 0 } : null;
      const work = this.storage('what the kernels leave for each other', pool * WORK_BYTES);
      const kernels = { pipelines, work, bindings: this.workBindings(work, light, cache) };
      this.current = { key, scene, pixels, pool, accum, paths, bindings, features, kernels, cache, choice: from?.choice ?? null, reached: from?.reached ?? 0, step: from?.step ?? null, light };
    }
    const current = this.current;
    const light = current.light;

    const block = paramsBlock(this.upload(scene), camera, options);
    const words = new Uint32Array(block);
    const floats = new Float32Array(block);

    const result: RenderResult = { done: false, passes: 0, dispatches: 0, dropped: 0, cutoff: 0, ...(current.choice ? { cache: current.choice } : {}) };
    // Step by step: a step hands every block of pixels out once and takes it to the step's samples. One that was
    // stopped goes on to those it began for, whatever is asked for now: its paths are part-way through them. A step
    // ends where the light's kernel's next stretch of rounds starts, and where the cache of light's cells next take in.
    while (current.step !== null || current.reached < options.samples) {
      if (light) {
        // A stretch of the light's rounds goes before the samples with their numbers, which gather its photons
        const fresh = current.step === null && current.reached >= light.rounds;
        const first = fresh ? light.rounds : light.rounds - light.stretch;
        const radius = gatherRadius(light.start, first / light.stretch);
        floats[PARAMS.radius] = radius;
        words[PARAMS.flags] = (at(words, PARAMS.flags) & 0xff) | (Math.round((GATHER_SPAN * radius) / light.start) << 8);
        floats[PARAMS.gatherScale] = 1 / (Math.PI * radius * radius * light.stretch * light.paths);
        if (fresh) {
          result.dispatches += await this.photons(current.bindings, light, block, first, schedule);
          light.rounds = first + light.stretch;
        }
      }
      if (current.step === null) {
        device.queue.writeBuffer(current.paths, STEP_OFFSET, new Uint32Array(STEP_WORDS));
        current.step = Math.min(options.samples, light?.rounds ?? Infinity, current.cache ? nextMerge(current.cache.merged) : Infinity);
      }
      words[PARAMS.samples] = current.step;
      if (!(await this.step(current, current.step - current.reached, block, schedule, result))) return result;
      current.reached = current.step;
      current.step = null;
      if (current.cache && current.reached === nextMerge(current.cache.merged)) {
        await this.takeIn(current, options);
        if (current.choice) result.cache = current.choice;
      }
    }
    result.done = true;
    return result;
  }

  /** The kernels' own bindings: what they leave for each other, the photons and the cache of light */
  private workBindings(work: GPUBuffer, light: LightWork | null, cache: { cells: GPUBuffer } | null): GPUBindGroup {
    const buffers = { 0: work, 2: light?.photons ?? this.noPhotons, 3: cache?.cells ?? this.noCache };
    return this.device.createBindGroup({ layout: this.workLayout, entries: Object.entries(buffers).map(([binding, buffer]) => ({ binding: Number(binding), resource: { buffer } })) });
  }

  /**
   * The cache of light's cells take in what the samples left. Where a render that chooses ('auto') has the samples
   * it is judged over, it chooses, and goes on without the cache where that does not pay: with the kernels that
   * have none of its code and without its cells (the paths are all at a sample's start).
   */
  private async takeIn(current: NonNullable<Renderer['current']>, options: RenderOptions): Promise<void> {
    const { device } = this;
    const { cache } = current;
    const { merge } = current.kernels.pipelines;
    if (!cache || !merge) return;
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setBindGroup(0, current.bindings);
    pass.setBindGroup(1, current.kernels.bindings);
    pass.setPipeline(merge);
    pass.dispatchWorkgroups(MERGE_GROUPS);
    pass.end();
    device.queue.submit([encoder.finish()]);
    cache.merged = current.reached;
    if (!chooses(options.cache) || current.reached !== CHOSEN_AT) return;
    current.choice = choose(new Uint32Array(await this.readBuffer(cache.cells, cache.cells.size - CELL_BYTES, CELL_BYTES)), current.pixels);
    if (current.choice.kept) return;
    current.features &= ~FEATURE_CACHE;
    const { work } = current.kernels;
    current.kernels = { pipelines: await this.kernels(current.features), work, bindings: this.workBindings(work, current.light, null) };
    cache.cells.destroy();
    current.cache = null;
  }

  /**
   * Passes over the pool until every block has the step's samples (`samples` more than before it), or until the
   * schedule's passes are used up: whether the step is done. The passes go in batches, and the counters are read back
   * after each.
   */
  private async step(current: NonNullable<Renderer['current']>, samples: number, block: ArrayBuffer, schedule: Schedule, result: RenderResult): Promise<boolean> {
    const { device } = this;
    const words = new Uint32Array(block);
    const budget = schedule.budgetMs ?? 30;
    const { pipelines } = current.kernels;
    // As many passes as the last step took for as many samples, and one more, which finds no work left
    let count = Math.ceil(this.samplePasses * samples) + 1;
    for (;;) {
      count = Math.min(count, BATCH_LISTS * this.listPasses);
      if (schedule.maxPasses !== undefined) count = Math.min(count, schedule.maxPasses - result.passes);
      if (count <= 0) return false;
      const slice = Math.min(schedule.slicePaths ?? this.slicePaths, current.pool);
      const start = performance.now();
      let dispatches = 0;
      // Where one slice is the whole pool, every pass has the same uniform block: passes share a list of commands
      let encoder: GPUCommandEncoder | null = null;
      let commands: GPUComputePassEncoder | null = null;
      for (let n = 0; n < count; n++) {
        for (let sliceStart = 0; sliceStart < current.pool; sliceStart += slice) {
          const sliceCount = Math.min(slice, current.pool - sliceStart);
          if (!encoder || !commands) {
            put(words, 0, PARAMS, { sliceStart, sliceCount });
            device.queue.writeBuffer(this.params, 0, block);
            encoder = device.createCommandEncoder();
            commands = encoder.beginComputePass();
            commands.setBindGroup(0, current.bindings);
            commands.setBindGroup(1, current.kernels.bindings);
          }
          if (sliceStart === 0) {
            commands.setPipeline(pipelines.plan);
            commands.dispatchWorkgroups(Math.ceil(current.pool / GROUP / GROUP));
          }
          for (const pipeline of [pipelines.trace, pipelines.shade, pipelines.shadow]) {
            commands.setPipeline(pipeline);
            commands.dispatchWorkgroups(Math.ceil(sliceCount / GROUP));
          }
          dispatches++;
          if (slice < current.pool || n === count - 1 || (n + 1) % this.listPasses === 0) {
            commands.end();
            device.queue.submit([encoder.finish()]);
            encoder = null;
            commands = null;
          }
        }
      }
      const counters = await this.readCounters(current.paths);
      const took = performance.now() - start;
      result.passes += count;
      result.dispatches += dispatches;
      result.dropped = at(counters, COUNTERS.dropped);
      result.cutoff = at(counters, COUNTERS.cutoff);
      const idle = at(counters, COUNTERS.idle);
      // What a pass with work takes (the idle ones at a step's end take next to nothing): it keeps a list of commands
      // near the budget, and where a pass alone is longer, its dispatches
      const busy = count - Math.min(idle, count);
      if (busy > 0) {
        const pass = Math.max(took / busy, 0.05);
        this.listPasses = Math.max(1, Math.floor(budget / pass));
        if (schedule.slicePaths === undefined) {
          const dispatch = Math.max((pass * slice) / current.pool, 0.5);
          this.slicePaths = Math.max(4096, Math.min(GROUP * 65535, Math.round((slice * Math.min(4, Math.max(0.25, budget / dispatch))) / GROUP) * GROUP));
        }
      }
      if (idle > 0) {
        this.samplePasses = (at(counters, COUNTERS.passes) - idle) / samples;
        return true;
      }
      count *= 2;
    }
  }

  /**
   * A stretch of rounds of the light's kernel from round 'first': its paths join the surfaces they light to the eye, and
   * leave their photons for the stretch's samples to gather. The dispatches it took.
   */
  private async photons(bindings: GPUBindGroup, light: LightWork, block: ArrayBuffer, first: number, schedule: Schedule): Promise<number> {
    const { device } = this;
    const words = new Uint32Array(block);
    // The grid is emptied; the photons' own words are written over
    const clear = device.createCommandEncoder();
    clear.clearBuffer(light.photons, 0, GATHER_SLOTS * SLOT_WORDS * 4);
    device.queue.submit([clear.finish()]);
    let dispatches = 0;
    const count = light.stretch * light.paths;
    for (let sliceStart = 0; sliceStart < count; ) {
      const sliceCount = Math.min(schedule.slicePaths ?? this.slicePaths, count - sliceStart);
      put(words, 0, PARAMS, { firstRound: first, sliceStart, sliceCount });
      device.queue.writeBuffer(this.params, 0, block);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(light.pipeline);
      pass.setBindGroup(0, bindings);
      pass.setBindGroup(1, light.bindings);
      pass.dispatchWorkgroups(Math.ceil(sliceCount / GROUP));
      pass.end();
      device.queue.submit([encoder.finish()]);
      dispatches++;
      sliceStart += sliceCount;
      // One at a time: many queued at once can lose the device
      await device.queue.onSubmittedWorkDone();
    }
    return dispatches;
  }

  /** The light's kernel's buffers and pipeline for a render (wgsl/light.ts) */
  private async lightWork(scene: Scene, camera: Camera, options: RenderOptions, features: number, from?: Checkpoint['light']): Promise<LightWork> {
    const { device } = this;
    const pixels = options.width * options.height;
    const paths = lightPaths(options);
    const stretch = stretchRounds(options);
    const layout = (this.lightLayout ??= device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: COMPUTE, buffer: { type: 'storage' } },
        { binding: 1, visibility: COMPUTE, buffer: { type: 'uniform' } },
        { binding: 2, visibility: COMPUTE, buffer: { type: 'storage' } }
      ]
    }));
    let made = this.lightPipelines.get(features);
    if (!made) {
      const module = (this.lightModule ??= device.createShaderModule({ code: FUNCTIONS + LIGHT }));
      made = device.createComputePipelineAsync({
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout, layout] }),
        compute: { module, entryPoint: 'light', constants: { FEATURES: features >>> 0 } }
      });
      this.lightPipelines.set(features, made);
    }
    const sums = this.storage("the light's sums", pixels * SUM_WORDS * 4, from?.sums);
    // The first round's radius: GATHER_START pixels at the distance of the nearest links' middle
    const basis = cameraBasis(camera, options.width, options.height);
    const nearest = Math.min(...this.upload(scene).prepared.links.map(([x, y, z]) => Math.hypot(x - basis.position[0], y - basis.position[1], z - basis.position[2])));
    const photons = this.storage('the photons', (GATHER_SLOTS * SLOT_WORDS + stretch * paths * PHOTON_WORDS) * 4, from?.photons);
    return { sums, bindings: this.lightBindings(sums, paths, photons), pipeline: await made, rounds: from?.rounds ?? 0, paths, stretch, photons, start: (GATHER_START * 2 * Math.hypot(...basis.right) * nearest) / options.width };
  }

  /** The light's kernel's own bindings: its sums, the paths of a round, and the buffer its photons go into */
  private lightBindings(sums: GPUBuffer, paths: number, photons: GPUBuffer): GPUBindGroup {
    const { device } = this;
    const layout = this.lightLayout;
    if (!layout) throw new Error("The light's kernel has no layout yet");
    const aim = device.createBuffer({ size: 16, usage: UNIFORM | COPY_DST });
    device.queue.writeBuffer(aim, 0, new Uint32Array([paths, 0, 0, 0]));
    return device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer: sums } },
        { binding: 1, resource: { buffer: aim } },
        { binding: 2, resource: { buffer: photons } }
      ]
    });
  }

  /**
   * What a denoiser is given beside the image (wgsl/guides.ts): r, g, b, 1 for each pixel of the first surface's
   * colour, then of its normal, each the mean of `samples` rays through the pixel. The same bits every time for the
   * same scene, camera, options and samples.
   */
  async guides(scene: Scene, camera: Camera, options: RenderOptions, samples = 16): Promise<{ albedo: Float32Array; normal: Float32Array }> {
    const { device } = this;
    const pixels = options.width * options.height;
    const features = this.features(scene, camera, options) & ~(FEATURE_CAUSTICS | FEATURE_CAUSTIC_LAMPS);
    let made = this.guidePipelines.get(features);
    if (!made) {
      this.guideModule ??= device.createShaderModule({ code: FUNCTIONS + GUIDES });
      made = device.createComputePipelineAsync({
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
        compute: { module: this.guideModule, entryPoint: 'guides', constants: { FEATURES: features >>> 0 } }
      });
      this.guidePipelines.set(features, made);
    }
    const pipeline = await made;
    const out = this.storage('the guides', pixels * 32);
    // The layout's path buffer: the guides keep no paths, only its counters
    const paths = this.storage('the counters', PATH_HEADER_BYTES + PATH_BYTES);
    const bindings = device.createBindGroup({
      layout: this.layout,
      entries: [...[this.params, ...this.upload(scene).buffers, paths, out].map((buffer, binding) => ({ binding, resource: { buffer } })), { binding: 6, resource: this.upload(scene).textures }]
    });
    const block = paramsBlock(this.upload(scene), camera, { ...options, samples });
    const words = new Uint32Array(block);
    for (let sliceStart = 0; sliceStart < pixels; ) {
      const sliceCount = Math.min(this.slicePaths, pixels - sliceStart);
      put(words, 0, PARAMS, { sliceStart, sliceCount });
      device.queue.writeBuffer(this.params, 0, block);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindings);
      pass.dispatchWorkgroups(Math.ceil(sliceCount / GROUP));
      pass.end();
      device.queue.submit([encoder.finish()]);
      sliceStart += sliceCount;
      // One at a time: many queued at once can lose the device
      await device.queue.onSubmittedWorkDone();
    }
    const both = new Float32Array(await this.readBuffer(out));
    out.destroy();
    paths.destroy();
    return { albedo: both.slice(0, pixels * 4), normal: both.slice(pixels * 4, pixels * 8) };
  }

  /** The features a render's shader is built with: the scene's, or what the options ask for in their place, and the camera's */
  private features(scene: Scene, camera: Camera, options: RenderOptions): number {
    const own = this.upload(scene).prepared.features;
    const caustics = FEATURE_CAUSTICS | FEATURE_CAUSTIC_LAMPS;
    const features = (options.features === 'all' ? ALL_FEATURES | (own & caustics) : own) | (options.cache === false ? 0 : FEATURE_CACHE) | ((camera.lensRadius ?? 0) > 0 ? FEATURE_LENS : 0);
    return options.caustics === false ? features & ~caustics : features;
  }

  private async readCounters(paths: GPUBuffer): Promise<Uint32Array> {
    const encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(paths, 0, this.counters, 0, COUNTER_BYTES);
    this.device.queue.submit([encoder.finish()]);
    await this.counters.mapAsync(MAP_MODE_READ);
    const counters = new Uint32Array(this.counters.getMappedRange().slice(0));
    this.counters.unmap();
    return counters;
  }

  private async readBuffer(buffer: GPUBuffer, offset = 0, size = buffer.size - offset): Promise<ArrayBuffer> {
    const copy = this.device.createBuffer({ size, usage: MAP_READ | COPY_DST });
    const encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(buffer, offset, copy, 0, size);
    this.device.queue.submit([encoder.finish()]);
    await copy.mapAsync(MAP_MODE_READ);
    const bytes = copy.getMappedRange().slice(0);
    copy.destroy();
    return bytes;
  }

  /** The image so far: r, g, b, 1 for each pixel, rows from the top, the mean of the samples done (linear) */
  async read(): Promise<Float32Array> {
    if (!this.current) throw new Error('Nothing has been rendered');
    const image = new Float32Array(await this.readBuffer(this.current.accum)).subarray(0, this.current.pixels * 4);
    for (let i = 0; i < image.length; i += 4) {
      const n = Math.max(at(image, i + 3), 1);
      image[i] = at(image, i) / n;
      image[i + 1] = at(image, i + 1) / n;
      image[i + 2] = at(image, i + 2) / n;
      image[i + 3] = 1;
    }
    const light = this.current.light;
    if (light && light.rounds > 0) {
      // The light's kernel's sums: 64 bits for each colour, the low words first
      const sums = new Uint32Array(await this.readBuffer(light.sums));
      const perUnit = this.current.pixels / (light.paths * light.rounds * SPLAT_UNIT);
      for (let pixel = 0; pixel < this.current.pixels; pixel++) {
        for (let c = 0; c < 3; c++) image[pixel * 4 + c] = at(image, pixel * 4 + c) + (at(sums, pixel * SUM_WORDS + SUM.low + c) + at(sums, pixel * SUM_WORDS + SUM.high + c) * 4294967296) * perUnit;
      }
    }
    return image;
  }

  /** The render as it stands, to take up again with render(…, from) */
  async checkpoint(): Promise<Checkpoint> {
    if (!this.current) throw new Error('Nothing has been rendered');
    const { light, cache, choice } = this.current;
    return {
      accum: new Float32Array(await this.readBuffer(this.current.accum)),
      paths: new Uint8Array(await this.readBuffer(this.current.paths)),
      reached: this.current.reached,
      ...(this.current.step === null ? {} : { step: this.current.step }),
      ...(light ? { light: { sums: new Uint32Array(await this.readBuffer(light.sums)), rounds: light.rounds, photons: new Uint8Array(await this.readBuffer(light.photons)) } } : {}),
      ...(cache ? { cache: { cells: new Uint8Array(await this.readBuffer(cache.cells)), merged: cache.merged } } : {}),
      ...(choice ? { choice } : {})
    };
  }

  /** Shows the image so far on the canvas the renderer was made with (sRGB, no tone mapping) */
  present(width: number, height: number): void {
    if (!this.current || !this.context || !this.presentPipeline) throw new Error('present needs a canvas and a render');
    const size = this.device.createBuffer({ size: 16, usage: UNIFORM | COPY_DST });
    const light = this.current.light;
    const block = new ArrayBuffer(16);
    put(new Uint32Array(block), 0, SIZE, { width, height });
    new Float32Array(block)[SIZE.perUnit] = light && light.rounds > 0 ? this.current.pixels / (light.paths * light.rounds * SPLAT_UNIT) : 0;
    this.device.queue.writeBuffer(size, 0, block);
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: this.context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }] });
    pass.setPipeline(this.presentPipeline);
    pass.setBindGroup(
      0,
      this.device.createBindGroup({
        layout: this.presentPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: size } },
          { binding: 1, resource: { buffer: this.current.accum } },
          // Without the light's kernel the sums are not read: any buffer stands in
          { binding: 2, resource: { buffer: light?.sums ?? this.current.accum } }
        ]
      })
    );
    pass.draw(3);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    size.destroy();
  }

  destroy(): void {
    this.device.destroy();
  }
}
