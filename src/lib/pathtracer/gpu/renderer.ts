// The GPU renderer (WebGPU compute). It works in a page and in a dedicated worker, with or without a canvas, and
// asks the device for nothing beyond the limits every WebGPU device has.
//
// The image depends only on (scene, camera, options): not on the size of the pool of paths, the slice or the time
// budget of the schedule, nor on where a render was stopped and taken up again. Within one device, browser version and build
// of this code it is the same bits every time.
//
// What the renderer holds is made for one of four things, and kept as long as that:
// - the device: the layouts, the shaders and the buffers every render shares (the Renderer's own fields);
// - a set of features (prepare.ts): the pipelines compiled for it, whatever the scene and the render;
// - a scene: its buffers and textures (scene.ts), whatever the camera, the options and the size of the image;
// - a render in progress (Render): its buffers and how far it is, made anew when the scene, the camera or an option
//   other than the samples changes.
import { put } from '../layout.ts';
import { ALL_FEATURES, FEATURE_CACHE, FEATURE_CAUSTIC_LAMPS, FEATURE_CAUSTICS, FEATURE_LENS, prepareScene } from '../prepare.ts';
import { cameraBasis, type Camera, type RenderOptions, type Scene } from '../scene.ts';
import { at } from '../vec.ts';
import { COPY_DST, keepBuffers, MAP_MODE_READ, MAP_READ, readBuffer, readRows, STORAGE, storageBuffer, storageLimit, UNIFORM } from './buffers.ts';
import { cacheBytes, choose, chooses, CHOSEN_AT, MERGE_GROUPS, nextMerge, type CacheChoice } from './cache.ts';
import { addSums, chooseLight, gathering, gatherStart, GRID_BYTES, halfMean, judgedAt, judgedLight, judgedRows, LIGHT_CHOSEN_AT, LIGHT_HALF, lightPaths, photonBytes, stretchRounds, sumBytes, sumUnit, type LightChoice } from './light.ts';
import { uploadScene, type GpuScene } from './scene.ts';
import { CELL_BYTES } from './wgsl/cache.ts';
import { GUIDES } from './wgsl/guides.ts';
import { FUNCTIONS } from './wgsl/index.ts';
import { KERNEL, WORK_BYTES } from './wgsl/kernels.ts';
import { LIGHT } from './wgsl/light.ts';
import { MAX_BOUNCES } from './wgsl/path.ts';
import { PRESENT, SIZE } from './wgsl/present.ts';
import { BLOCK, COMPARING, COUNTER_BYTES, COUNTERS, GROUP, MAX_GROUPS, PARAMS, PARAMS_BYTES, PATH_BYTES, PATH_HEADER_BYTES, STEP_OFFSET, STEP_WORDS } from './wgsl/storage.ts';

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
  /** What a render that chooses whether the light's kernel stays has chosen, once it has */
  caustics?: LightChoice;
  /** What such a render read in the judged pixels half-way to its choice (light.ts), until it has chosen */
  judged?: Float32Array;
}

export interface RenderResult {
  /** Whether every pixel has all its samples */
  done: boolean;
  passes: number;
  dispatches: number;
  /** In the render so far: samples left out because they were not finite */
  dropped: number;
  /** In the render so far: rays given up because they visited too many nodes */
  cutoff: number;
  /**
   * Where the render chooses (RenderOptions.cache), once it has: whether the cache of light stays, and what the
   * choice was made from. noise: the samples' spread with the cache over that without; work: the segments of a
   * path, likewise.
   */
  cache?: CacheChoice;
  /** Where the render chooses (RenderOptions.caustics), once it has: whether the light's kernel stays, and what the choice was made from */
  caustics?: LightChoice;
}

/**
 * The kernels compiled for a set of features: plan and the three, and where the features have the cache of light,
 * the one by which its cells take in (merge)
 */
type Pipelines = Record<'plan' | 'trace' | 'shade' | 'shadow', GPUComputePipeline> & { merge?: GPUComputePipeline };

/** The kernels of a render: their pipelines, what they leave for each other, and their own bindings (group 1) */
interface Kernels {
  pipelines: Pipelines;
  work: GPUBuffer;
  bindings: GPUBindGroup;
}

/**
 * The light's kernel's part of a render: its pipeline, its sums (8 words a pixel), the paths of a round as the kernel
 * reads them (aim), the buffer its photons are in and its own bindings (group 1); the paths of a round, the rounds of
 * a stretch and the radius of the first stretch; the rounds done
 */
interface LightWork {
  pipeline: GPUComputePipeline;
  sums: GPUBuffer;
  aim: GPUBuffer;
  photons: GPUBuffer;
  bindings: GPUBindGroup;
  paths: number;
  stretch: number;
  start: number;
  rounds: number;
}

/**
 * The cache of light's part of a render: its cells, the kernel by which they take in what the samples left, and the
 * samples every pixel had when they last did
 */
interface CacheWork {
  cells: GPUBuffer;
  merge: GPUComputePipeline;
  merged: number;
}

/**
 * A render in progress: what it renders, its buffers and how far it is. What its parts are made from:
 * - the size of the image and of the pool of paths: the buffers (accum, paths, kernels.work, cache.cells, light.sums,
 *   and light.photons, whose size the paths the options ask of the light's kernel set too), empty in a new render
 *   or as a checkpoint has them, and the bindings that hold them;
 * - the features (renderFeatures): whether it has light and cache, and with what the options compare with
 *   (renderComparing) the pipelines (kernels.pipelines, cache.merge, light.pipeline);
 * - the camera: the key, whether the features have the lens, and light.start. The rest of the camera is in the
 *   uniform block, made for each call of render;
 * - the samples done: reached, step, choice, caustics, judged, cache.merged, light.rounds.
 */
interface Render {
  /** What it renders: the scene, and the camera and the options but for the samples */
  scene: GpuScene;
  key: string;
  /** The image's pixels, and the paths held at once (the pool) */
  pixels: number;
  pool: number;
  /** Each pixel's sum and count of samples; the paths, behind their counters and the groups' blocks */
  accum: GPUBuffer;
  paths: GPUBuffer;
  /** What every kernel is bound to (group 0): the uniform block, the scene, the paths and the image */
  bindings: GPUBindGroup;
  /** What the kernels are built with: the features, without the cache of light's once the render went on without it */
  features: number;
  comparing: number;
  kernels: Kernels;
  /** Where the features have them; no cache of light either once a render that chooses ('auto') went on without it */
  light: LightWork | null;
  cache: CacheWork | null;
  /** The samples every pixel has, and those the step in progress goes to (none: no step is in progress) */
  reached: number;
  step: number | null;
  /** What a render that chooses whether the cache of light stays has chosen, once it has */
  choice: CacheChoice | null;
  /** What a render that chooses whether the light's kernel stays has chosen, once it has */
  caustics: LightChoice | null;
  /** What such a render read in the judged pixels half-way to its choice (light.ts), until it has chosen */
  judged: Float32Array | null;
  /** Samples left out and rays given up so far, as the counters last read (RenderResult) */
  dropped: number;
  cutoff: number;
}

// GPUShaderStage, by its value in the specification (as in buffers.ts)
const COMPUTE = 0x4;

/** What a pipeline is built with: the features, and what a comparison has in place of the renderer's own (COMPARING) */
interface Built {
  features: number;
  comparing: number;
}

/** What is kept for what a pipeline is built with, made when it is first asked for */
function once<T>(kept: Map<number, T>, { features, comparing }: Built, make: () => T): T {
  const key = (features >>> 0) + comparing * 2 ** 32;
  let made = kept.get(key);
  if (made === undefined) {
    made = make();
    kept.set(key, made);
  }
  return made;
}

/** The constants a pipeline is made with */
const constants = ({ features, comparing }: Built): Record<string, number> => ({ FEATURES: features >>> 0, COMPARING: comparing });

/** What the options ask for to compare with */
function renderComparing(options: RenderOptions): number {
  return (options.surface === 'mitsuba' ? COMPARING.mitsuba : 0) | (options.sampler === 'independent' ? COMPARING.independent : 0);
}

/** The features a render's shader is built with: the scene's own, or what the options ask for in their place, and the camera's */
function renderFeatures(own: number, camera: Camera, options: RenderOptions): number {
  const caustics = FEATURE_CAUSTICS | FEATURE_CAUSTIC_LAMPS;
  const features = (options.features === 'all' ? ALL_FEATURES | (own & caustics) : own) | (options.cache === false ? 0 : FEATURE_CACHE) | ((camera.lensRadius ?? 0) > 0 ? FEATURE_LENS : 0);
  return options.caustics === false ? features & ~caustics : features;
}

/**
 * The paths a render holds at once (the pool). The places: one for each pixel of each block, the blocks at the edges
 * whole. The pool holds no more paths than there are places, than the schedule asks for and than fit a buffer of the
 * device (`limit` bytes), in whole groups: a group of threads is one 8×8 block of pixels.
 */
function poolPaths(options: RenderOptions, schedule: Schedule, limit: number): number {
  const places = Math.ceil(options.width / BLOCK) * Math.ceil(options.height / BLOCK) * GROUP;
  return Math.max(GROUP, Math.floor(Math.min(places, schedule.poolPaths ?? DEFAULT_POOL, MAX_GROUPS * GROUP, (limit - PATH_HEADER_BYTES) / Math.max(PATH_BYTES, WORK_BYTES)) / GROUP) * GROUP);
}

/**
 * The uniform block for a camera and options, and where the scene's attributes start in its tables' buffer; the slice
 * is filled in for each dispatch
 */
function paramsBlock(attributes: number, camera: Camera, options: RenderOptions): ArrayBuffer {
  const basis = cameraBasis(camera, options.width, options.height);
  const block = new ArrayBuffer(PARAMS_BYTES);
  put(new Float32Array(block), 0, PARAMS, { camPos: basis.position, camRight: basis.right, camUp: basis.up, camForward: basis.forward, lens: basis.lens, focus: basis.focus, lightPaths: lightPaths(options) / (options.width * options.height) });
  put(new Uint32Array(block), 0, PARAMS, {
    width: options.width, height: options.height, samples: options.samples, maxBounces: Math.min(options.maxBounces, MAX_BOUNCES),
    rrStart: options.rrStart, seed: options.seed, frame: options.frame, attributes
  });
  return block;
}

export class Renderer {
  readonly device: GPUDevice;

  // For the device. The layouts of what every kernel is bound to (group 0), and of the own bindings (group 1) of the
  // kernels and of the light's kernel
  private readonly layout: GPUBindGroupLayout;
  private readonly workLayout: GPUBindGroupLayout;
  private readonly lightLayout: GPUBindGroupLayout;
  // The kernels' shader; the guides' and the light's kernel's (caustics), made when first asked for
  private readonly module: GPUShaderModule;
  private guideModule: GPUShaderModule | null = null;
  private lightModule: GPUShaderModule | null = null;
  // The uniform block, and the buffer the counters are read back through
  private readonly params: GPUBuffer;
  private readonly counters: GPUBuffer;
  // Bound where a render has no photons, and where it has no cache of light
  private readonly noPhotons: GPUBuffer;
  private readonly noCache: GPUBuffer;
  // The canvas the image is shown on (present), where the renderer was made with one
  private canvas: { context: GPUCanvasContext; pipeline: GPURenderPipeline } | null = null;

  // For each set of features (prepare.ts) scenes have used, and each comparison asked for: the pipelines, compiled
  // when first asked for. Their shader is without what a scene does not use.
  private readonly pipelines = new Map<number, Promise<Pipelines>>();
  private readonly guidePipelines = new Map<number, Promise<GPUComputePipeline>>();
  private readonly lightPipelines = new Map<number, Promise<GPUComputePipeline>>();

  // For each scene given: what is on the device of it, for as long as the scene itself is kept
  private readonly scenes = new WeakMap<Scene, GpuScene>();

  // The render in progress, until another begins
  private current: Render | null = null;

  // As last measured, whatever the render: the paths of a dispatch and the passes of a list of commands that fit the
  // time budget, and the passes a sample takes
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
    // The kernels': what they leave for each other, the photons, the cache of light's cells
    this.workLayout = device.createBindGroupLayout({ entries: [storage(0, 'storage'), storage(2, 'read-only-storage'), storage(3, 'storage')] });
    // The light's kernel's: its sums, the paths of a round, and the buffer its photons go into
    this.lightLayout = device.createBindGroupLayout({ entries: [storage(0, 'storage'), { binding: 1, visibility: COMPUTE, buffer: { type: 'uniform' } }, storage(2, 'storage')] });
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
    await renderer.kernels({ features: 0, comparing: 0 });
    if (canvas) {
      const context = canvas.getContext('webgpu');
      if (!(context instanceof GPUCanvasContext)) throw new Error('The canvas gives no WebGPU context');
      const format = navigator.gpu.getPreferredCanvasFormat();
      context.configure({ device, format, alphaMode: 'opaque' });
      const present = device.createShaderModule({ code: PRESENT });
      const pipeline = await device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: present, entryPoint: 'corner' },
        fragment: { module: present, entryPoint: 'show', targets: [{ format }] }
      });
      renderer.canvas = { context, pipeline };
    }
    return renderer;
  }

  destroy(): void {
    this.device.destroy();
  }

  // ---- For a set of features: the pipelines ----

  /** The kernels built with that: the three and plan, and with the cache of light the one by which its cells take in */
  private kernels(built: Built): Promise<Pipelines> {
    return once(this.pipelines, built, () => {
      const layout = this.device.createPipelineLayout({ bindGroupLayouts: [this.layout, this.workLayout] });
      const one = (entryPoint: string): Promise<GPUComputePipeline> => this.device.createComputePipelineAsync({ layout, compute: { module: this.module, entryPoint, constants: constants(built) } });
      const merge = (built.features & FEATURE_CACHE) !== 0 ? one('merge') : undefined;
      return Promise.all([one('plan'), one('trace'), one('shade'), one('shadow'), merge]).then(([plan, trace, shade, shadow, merge]) => ({ plan, trace, shade, shadow, ...(merge ? { merge } : {}) }));
    });
  }

  /** The guides' kernel built with that (wgsl/guides.ts) */
  private guideKernel(built: Built): Promise<GPUComputePipeline> {
    return once(this.guidePipelines, built, () => {
      const module = (this.guideModule ??= this.device.createShaderModule({ code: FUNCTIONS + GUIDES }));
      return this.device.createComputePipelineAsync({
        layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
        compute: { module, entryPoint: 'guides', constants: constants(built) }
      });
    });
  }

  /** The light's kernel built with that (wgsl/light.ts) */
  private lightKernel(built: Built): Promise<GPUComputePipeline> {
    return once(this.lightPipelines, built, () => {
      const module = (this.lightModule ??= this.device.createShaderModule({ code: FUNCTIONS + LIGHT }));
      return this.device.createComputePipelineAsync({
        layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.layout, this.lightLayout] }),
        compute: { module, entryPoint: 'light', constants: constants(built) }
      });
    });
  }

  // ---- For a scene: its buffers on the device ----

  /** The scene on the device, prepared and uploaded when it is first given */
  private upload(scene: Scene): GpuScene {
    let uploaded = this.scenes.get(scene);
    if (!uploaded) {
      uploaded = uploadScene(this.device, prepareScene(scene));
      this.scenes.set(scene, uploaded);
    }
    return uploaded;
  }

  /** What every kernel is bound to (group 0): the uniform block, the scene, the paths' buffer and what the kernel writes for each pixel */
  private sceneBindings(scene: GpuScene, paths: GPUBuffer, out: GPUBuffer): GPUBindGroup {
    return this.device.createBindGroup({
      layout: this.layout,
      entries: [...[this.params, ...scene.buffers, paths, out].map((buffer, binding) => ({ binding, resource: { buffer } })), { binding: 6, resource: scene.textures }]
    });
  }

  // ---- A render ----

  /**
   * Renders until every pixel has options.samples samples. Called again with the same scene, camera and options but
   * more samples, it goes on from where it is; with anything else changed it starts anew. `from` takes up a render
   * another renderer stopped.
   */
  async render(scene: Scene, camera: Camera, options: RenderOptions, schedule: Schedule = {}, from?: Checkpoint): Promise<RenderResult> {
    if (options.samples > MAX_SAMPLES) throw new Error(`At most ${MAX_SAMPLES} samples for a pixel`);
    // The render in progress goes on where it is of this scene, camera and options but for the samples; a scene not
    // yet on the device is no render's
    const key = JSON.stringify([camera, { ...options, samples: 0 }]);
    if (!this.current || this.current.key !== key || this.current.scene !== this.scenes.get(scene) || from) {
      // No render is in progress while the new one begins: none either where it cannot
      if (this.current) this.release(this.current);
      this.current = null;
      this.current = await this.begin(this.upload(scene), key, camera, options, schedule, from);
    }
    const current = this.current;
    const block = paramsBlock(current.scene.attributes, camera, options);
    const words = new Uint32Array(block);

    const result: RenderResult = { done: false, passes: 0, dispatches: 0, dropped: current.dropped, cutoff: current.cutoff, ...(current.choice ? { cache: current.choice } : {}), ...(current.caustics ? { caustics: current.caustics } : {}) };
    // A render that chooses whether the light's kernel stays, until it has
    const choosing = (): boolean => current.light !== null && !current.caustics && options.caustics === undefined && current.scene.tried;
    // Step by step: a step hands every block of pixels out once and takes it to the step's samples. One that was
    // stopped goes on to those it began for, whatever is asked for now: its paths are part-way through them. A step
    // ends where the light's kernel's next stretch of rounds starts, where the cache of light's cells next take in,
    // and where a render that chooses whether the light's kernel stays reads the judged pixels: half-way to its
    // choice, and before the first sample after it, where it chooses. In a render that went on without that kernel
    // every path is the eye's alone.
    while (current.step !== null || current.reached < options.samples) {
      if (current.light && current.step === null && choosing()) {
        if (current.reached === LIGHT_HALF) current.judged ??= await this.judged(current, options, current.light);
        if (current.reached === LIGHT_CHOSEN_AT && current.judged) result.caustics = await this.chooseLight(current, current.light, current.judged, options, block, schedule, result);
      }
      const { light } = current;
      words[PARAMS.alone] = current.caustics?.kept === false ? 1 : 0;
      if (light) result.dispatches += await this.lightStretch(current, light, block, schedule);
      if (current.step === null) {
        this.device.queue.writeBuffer(current.paths, STEP_OFFSET, new Uint32Array(STEP_WORDS));
        current.step = Math.min(options.samples, light?.rounds ?? Infinity, current.cache ? nextMerge(current.cache.merged) : Infinity, choosing() ? judgedAt(current.reached) : Infinity);
      }
      words[PARAMS.samples] = current.step;
      if (!(await this.step(current, current.step - current.reached, block, schedule, result))) return result;
      current.reached = current.step;
      current.step = null;
      const { cache } = current;
      if (cache && current.reached === nextMerge(cache.merged)) {
        this.takeIn(current, cache);
        if (chooses(options.cache) && current.reached === CHOSEN_AT) result.cache = await this.chooseCache(current, cache);
      }
    }
    result.done = true;
    return result;
  }

  /** A new render: its buffers, empty or as the checkpoint has them, and the kernels for its features */
  private async begin(scene: GpuScene, key: string, camera: Camera, options: RenderOptions, schedule: Schedule, from?: Checkpoint): Promise<Render> {
    const { device } = this;
    const pixels = options.width * options.height;
    const pool = poolPaths(options, schedule, storageLimit(device));
    if (from && from.paths.byteLength !== PATH_HEADER_BYTES + pool * PATH_BYTES) throw new Error('The checkpoint was made with another size of the pool of paths');
    const accum = storageBuffer(device, 'the image', pixels * 16, from?.accum);
    const paths = storageBuffer(device, 'the paths', PATH_HEADER_BYTES + pool * PATH_BYTES, from?.paths);
    const bindings = this.sceneBindings(scene, paths, accum);
    // A render taken up has the cache of light where the one that was stopped still had it
    const features = renderFeatures(scene.features, camera, options) & ~(from && !from.cache ? FEATURE_CACHE : 0);
    const comparing = renderComparing(options);
    const pipelines = await this.kernels({ features, comparing });
    // There where the features have the cache of light
    const { merge } = pipelines;
    // The kernels without the cache are compiled meanwhile: there when the render chooses against it
    if (merge && chooses(options.cache) && !from?.choice) void this.kernels({ features: features & ~FEATURE_CACHE, comparing });
    // A render taken up has the light's kernel where the one that was stopped still had it
    const light = (features & FEATURE_CAUSTICS) !== 0 && from?.caustics?.kept !== false ? await this.lightWork(options, { features, comparing }, gatherStart(scene.links, camera, options), from?.light) : null;
    const cache = merge ? { cells: storageBuffer(device, 'the cache of light', cacheBytes(pool), from?.cache?.cells), merge, merged: from?.cache?.merged ?? 0 } : null;
    const work = storageBuffer(device, 'what the kernels leave for each other', pool * WORK_BYTES);
    const kernels = { pipelines, work, bindings: this.workBindings(work, light?.photons, cache?.cells) };
    // The counters a checkpoint's paths begin with
    const counted = (counter: number): number => (from ? new DataView(from.paths.buffer, from.paths.byteOffset).getUint32(counter * 4, true) : 0);
    return { scene, key, pixels, pool, accum, paths, bindings, features, comparing, kernels, light, cache, reached: from?.reached ?? 0, step: from?.step ?? null, choice: from?.choice ?? null, caustics: from?.caustics ?? null, judged: from?.judged ?? null, dropped: counted(COUNTERS.dropped), cutoff: counted(COUNTERS.cutoff) };
  }

  /** Frees a render's buffers */
  private release(render: Render): void {
    render.accum.destroy();
    render.paths.destroy();
    render.kernels.work.destroy();
    render.cache?.cells.destroy();
    render.light?.sums.destroy();
    render.light?.aim.destroy();
    render.light?.photons.destroy();
  }

  /** The kernels' own bindings (group 1): what they leave for each other, and the photons and the cache of light's cells where the render has them */
  private workBindings(work: GPUBuffer, photons: GPUBuffer = this.noPhotons, cells: GPUBuffer = this.noCache): GPUBindGroup {
    return this.device.createBindGroup({
      layout: this.workLayout,
      entries: [
        { binding: 0, resource: { buffer: work } },
        { binding: 2, resource: { buffer: photons } },
        { binding: 3, resource: { buffer: cells } }
      ]
    });
  }

  /**
   * The light's kernel's part of a new render: its buffers, empty or as the checkpoint has them. `start`: the radius
   * of its first stretch.
   */
  private async lightWork(options: RenderOptions, built: Built, start: number, from?: Checkpoint['light']): Promise<LightWork> {
    const { device } = this;
    const pipeline = this.lightKernel(built);
    const paths = lightPaths(options);
    const stretch = stretchRounds(options);
    const sums = storageBuffer(device, "the light's sums", sumBytes(options.width * options.height), from?.sums);
    const photons = storageBuffer(device, 'the photons', photonBytes(stretch, paths), from?.photons);
    const aim = device.createBuffer({ size: 16, usage: UNIFORM | COPY_DST });
    device.queue.writeBuffer(aim, 0, new Uint32Array([paths, 0, 0, 0]));
    const bindings = device.createBindGroup({ layout: this.lightLayout, entries: [sums, aim, photons].map((buffer, binding) => ({ binding, resource: { buffer } })) });
    return { pipeline: await pipeline, sums, aim, photons, bindings, paths, stretch, start, rounds: from?.rounds ?? 0 };
  }

  // ---- A render's work, as the schedule cuts it up ----

  /**
   * Before a step's passes, where the light's kernel works: a stretch of its rounds goes before the samples with
   * their numbers, which gather its photons. Where every pixel has the samples of the rounds done, the next stretch
   * is done (a step that was stopped is of the last one); what the step's samples gather by goes into the uniform
   * block. The dispatches it took.
   */
  private async lightStretch(current: Render, light: LightWork, block: ArrayBuffer, schedule: Schedule): Promise<number> {
    const fresh = current.step === null && current.reached >= light.rounds;
    const first = fresh ? light.rounds : light.rounds - light.stretch;
    const { radius, span, scale } = gathering(light, first);
    const words = new Uint32Array(block);
    const floats = new Float32Array(block);
    floats[PARAMS.radius] = radius;
    words[PARAMS.span] = span;
    floats[PARAMS.gatherScale] = scale;
    if (!fresh) return 0;
    const dispatches = await this.photons(current.bindings, light, block, first, schedule);
    light.rounds = first + light.stretch;
    return dispatches;
  }

  /**
   * A stretch of rounds of the light's kernel from round 'first': its paths join the surfaces they light to the eye, and
   * leave their photons for the stretch's samples to gather. The dispatches it took.
   */
  private photons(bindings: GPUBindGroup, light: LightWork, block: ArrayBuffer, first: number, schedule: Schedule): Promise<number> {
    const { device } = this;
    // The grid is emptied; the photons' own words are written over
    const clear = device.createCommandEncoder();
    clear.clearBuffer(light.photons, 0, GRID_BYTES);
    device.queue.submit([clear.finish()]);
    new Uint32Array(block)[PARAMS.firstRound] = first;
    return this.inSlices(light.pipeline, [bindings, light.bindings], block, light.stretch * light.paths, schedule.slicePaths ?? this.slicePaths);
  }

  /**
   * One kernel over `count` paths or pixels, a slice to a dispatch: the dispatches it took. One at a time: many
   * queued at once can lose the device.
   */
  private async inSlices(pipeline: GPUComputePipeline, groups: GPUBindGroup[], block: ArrayBuffer, count: number, slice: number): Promise<number> {
    const { device } = this;
    const words = new Uint32Array(block);
    let dispatches = 0;
    for (let sliceStart = 0; sliceStart < count; sliceStart += slice) {
      const sliceCount = Math.min(slice, count - sliceStart);
      put(words, 0, PARAMS, { sliceStart, sliceCount });
      device.queue.writeBuffer(this.params, 0, block);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      for (const [index, group] of groups.entries()) pass.setBindGroup(index, group);
      pass.dispatchWorkgroups(Math.ceil(sliceCount / GROUP));
      pass.end();
      device.queue.submit([encoder.finish()]);
      dispatches++;
      await device.queue.onSubmittedWorkDone();
    }
    return dispatches;
  }

  /**
   * Passes over the pool until every block has the step's samples (`samples` more than before it), or until the
   * schedule's passes are used up: whether the step is done. The passes go in batches, and the counters are read back
   * after each.
   */
  private async step(current: Render, samples: number, block: ArrayBuffer, schedule: Schedule, result: RenderResult): Promise<boolean> {
    // As many passes as the last step took for as many samples, and one more, which finds no work left
    let count = Math.ceil(this.samplePasses * samples) + 1;
    for (;;) {
      count = Math.min(count, BATCH_LISTS * this.listPasses);
      if (schedule.maxPasses !== undefined) count = Math.min(count, schedule.maxPasses - result.passes);
      if (count <= 0) return false;
      const slice = Math.min(schedule.slicePaths ?? this.slicePaths, current.pool);
      const start = performance.now();
      const dispatches = this.passes(current, block, count, slice);
      const counters = await this.readCounters(current.paths);
      const took = performance.now() - start;
      result.passes += count;
      result.dispatches += dispatches;
      current.dropped = result.dropped = at(counters, COUNTERS.dropped);
      current.cutoff = result.cutoff = at(counters, COUNTERS.cutoff);
      const idle = at(counters, COUNTERS.idle);
      // Only the passes with work are timed: the idle ones at a step's end take next to nothing
      const busy = count - Math.min(idle, count);
      if (busy > 0) this.fitBudget(took / busy, slice, current.pool, schedule);
      if (idle > 0) {
        this.samplePasses = (at(counters, COUNTERS.passes) - idle) / samples;
        return true;
      }
      count *= 2;
    }
  }

  /**
   * `count` passes over the pool, a slice of it to a dispatch: the dispatches. In a pass plan goes once, before the
   * first slice, and the three kernels over each slice. Where one slice is the whole pool, every pass has the same
   * uniform block: passes share a list of commands.
   */
  private passes(current: Render, block: ArrayBuffer, count: number, slice: number): number {
    const { device } = this;
    const { pipelines } = current.kernels;
    const words = new Uint32Array(block);
    let dispatches = 0;
    let list: { encoder: GPUCommandEncoder; commands: GPUComputePassEncoder } | null = null;
    for (let n = 0; n < count; n++) {
      for (let sliceStart = 0; sliceStart < current.pool; sliceStart += slice) {
        const sliceCount = Math.min(slice, current.pool - sliceStart);
        if (!list) {
          put(words, 0, PARAMS, { sliceStart, sliceCount });
          device.queue.writeBuffer(this.params, 0, block);
          const encoder = device.createCommandEncoder();
          const commands = encoder.beginComputePass();
          commands.setBindGroup(0, current.bindings);
          commands.setBindGroup(1, current.kernels.bindings);
          list = { encoder, commands };
        }
        const { encoder, commands } = list;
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
          list = null;
        }
      }
    }
    return dispatches;
  }

  /**
   * What a pass with work took, in milliseconds, keeps a list of commands near the time budget: so many passes to a
   * list, and where a pass alone is longer, so many paths to a dispatch (unless the schedule sets them)
   */
  private fitBudget(took: number, slice: number, pool: number, schedule: Schedule): void {
    const budget = schedule.budgetMs ?? 30;
    const pass = Math.max(took, 0.05);
    this.listPasses = Math.max(1, Math.floor(budget / pass));
    if (schedule.slicePaths === undefined) {
      const dispatch = Math.max((pass * slice) / pool, 0.5);
      this.slicePaths = Math.max(4096, Math.min(GROUP * 65535, Math.round((slice * Math.min(4, Math.max(0.25, budget / dispatch))) / GROUP) * GROUP));
    }
  }

  /** The counters at the start of the paths' buffer, once the work given so far is done */
  private async readCounters(paths: GPUBuffer): Promise<Uint32Array> {
    const encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(paths, 0, this.counters, 0, COUNTER_BYTES);
    this.device.queue.submit([encoder.finish()]);
    await this.counters.mapAsync(MAP_MODE_READ);
    const counters = new Uint32Array(this.counters.getMappedRange().slice(0));
    this.counters.unmap();
    return counters;
  }

  /** The cache of light's cells take in what the samples left */
  private takeIn(current: Render, cache: CacheWork): void {
    const { device } = this;
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setBindGroup(0, current.bindings);
    pass.setBindGroup(1, current.kernels.bindings);
    pass.setPipeline(cache.merge);
    pass.dispatchWorkgroups(MERGE_GROUPS);
    pass.end();
    device.queue.submit([encoder.finish()]);
    cache.merged = current.reached;
  }

  /**
   * A render that chooses ('auto') does so once it has the samples the cache of light is judged over, and goes on
   * without the cache where that does not pay: with the kernels that have none of its code and without its cells
   * (the paths are all at a sample's start). What it chose.
   */
  private async chooseCache(current: Render, cache: CacheWork): Promise<CacheChoice> {
    const choice = choose(new Uint32Array(await readBuffer(this.device, cache.cells, cache.cells.size - CELL_BYTES, CELL_BYTES)), current.pixels);
    current.choice = choice;
    if (!choice.kept) {
      current.features &= ~FEATURE_CACHE;
      const { work } = current.kernels;
      current.kernels = { pipelines: await this.kernels(current), work, bindings: this.workBindings(work, current.light?.photons) };
      cache.cells.destroy();
      current.cache = null;
    }
    return choice;
  }

  /**
   * The luminance of the image so far in the judged rows, as sums over its samples: what the paths from the eye
   * added, and with `light` what the light's kernel did too
   */
  private async judged(current: Render, options: RenderOptions, light?: LightWork): Promise<Float32Array> {
    const rows = judgedRows(options.width, options.height);
    const accum = new Float32Array(await readRows(this.device, current.accum, options.width * 16, rows));
    if (!light) return judgedLight(accum);
    return judgedLight(accum, new Uint32Array(await readRows(this.device, light.sums, sumBytes(options.width), rows)), sumUnit(current.pixels, light) * current.reached);
  }

  /**
   * A render that chooses does so when it has LIGHT_CHOSEN_AT samples and goes on: the eye's paths alone
   * take the samples of the same numbers once more, into an image that starts empty, and the judged rows of both
   * kinds, each in two halves, are held against each other (light.ts chooseLight; `first`: the rows as they were
   * half-way). Those samples are not the image's: the image, the cache of light's cells and the counters are put
   * back as they were, so a render that keeps the kernel has the bits it would have without a choice. The
   * schedule's passes do not cut that trial short. Where the kernel does not pay the render goes on without it
   * (leaveLight). What it chose.
   */
  private async chooseLight(current: Render, light: LightWork, first: Float32Array, options: RenderOptions, block: ArrayBuffer, schedule: Schedule, result: RenderResult): Promise<LightChoice> {
    const { device } = this;
    const words = new Uint32Array(block);
    const image = await this.judged(current, options, light);
    const putBack = keepBuffers(device, [
      { buffer: current.accum, size: current.accum.size },
      { buffer: current.paths, size: PATH_HEADER_BYTES },
      ...(current.cache ? [{ buffer: current.cache.cells, size: current.cache.cells.size }] : [])
    ]);
    const empty = device.createCommandEncoder();
    empty.clearBuffer(current.accum);
    device.queue.submit([empty.finish()]);
    const { dropped, cutoff } = current;
    const uncut: Schedule = { ...schedule };
    delete uncut.maxPasses;
    words[PARAMS.alone] = 1;
    // Half of the trial: the judged rows after its samples
    const trial = async (samples: number): Promise<Float32Array> => {
      device.queue.writeBuffer(current.paths, STEP_OFFSET, new Uint32Array(STEP_WORDS));
      words[PARAMS.samples] = samples;
      await this.step(current, LIGHT_HALF, block, uncut, result);
      return this.judged(current, options);
    };
    const half = await trial(LIGHT_HALF);
    const whole = await trial(LIGHT_CHOSEN_AT);
    putBack();
    current.dropped = result.dropped = dropped;
    current.cutoff = result.cutoff = cutoff;
    const choice = chooseLight([halfMean(first), halfMean(image, first)], [halfMean(half), halfMean(whole, half)], options.width);
    current.caustics = choice;
    current.judged = null;
    if (!choice.kept) await this.leaveLight(current, light);
    return choice;
  }

  /**
   * A render goes on without the light's kernel: what the kernel summed goes into the image's own sums, as the
   * samples so far count it, and the kernel's buffers are freed. From here on the render has no such kernel.
   */
  private async leaveLight(current: Render, light: LightWork): Promise<void> {
    const { device } = this;
    const image = new Float32Array(await readBuffer(device, current.accum));
    addSums(image, new Uint32Array(await readBuffer(device, light.sums)), sumUnit(current.pixels, light) * current.reached);
    device.queue.writeBuffer(current.accum, 0, image);
    light.sums.destroy();
    light.aim.destroy();
    light.photons.destroy();
    current.light = null;
    current.kernels = { ...current.kernels, bindings: this.workBindings(current.kernels.work, undefined, current.cache?.cells) };
  }

  // ---- The guides, and the image out ----

  /**
   * What a denoiser is given beside the image (wgsl/guides.ts): r, g, b, 1 for each pixel of the first surface's
   * colour, then of its normal, each the mean of `samples` rays through the pixel. The same bits every time for the
   * same scene, camera, options and samples.
   */
  async guides(scene: Scene, camera: Camera, options: RenderOptions, samples = 16): Promise<{ albedo: Float32Array; normal: Float32Array }> {
    const { device } = this;
    const pixels = options.width * options.height;
    const uploaded = this.upload(scene);
    // (the first surface has nothing of the light's kernel's nor of the cache of light's: one kernel with or without them)
    const pipeline = await this.guideKernel({ features: renderFeatures(uploaded.features, camera, options) & ~(FEATURE_CAUSTICS | FEATURE_CAUSTIC_LAMPS | FEATURE_CACHE), comparing: renderComparing(options) });
    const out = storageBuffer(device, 'the guides', pixels * 32);
    // The layout's path buffer: the guides keep no paths, only its counters
    const paths = storageBuffer(device, 'the counters', PATH_HEADER_BYTES + PATH_BYTES);
    const bindings = this.sceneBindings(uploaded, paths, out);
    await this.inSlices(pipeline, [bindings], paramsBlock(uploaded.attributes, camera, { ...options, samples }), pixels, this.slicePaths);
    const both = new Float32Array(await readBuffer(device, out));
    out.destroy();
    paths.destroy();
    return { albedo: both.slice(0, pixels * 4), normal: both.slice(pixels * 4, pixels * 8) };
  }

  /** The image so far: r, g, b, 1 for each pixel, rows from the top, the mean of the samples done (linear) */
  async read(): Promise<Float32Array> {
    const { device, current } = this;
    if (!current) throw new Error('Nothing has been rendered');
    const image = new Float32Array(await readBuffer(device, current.accum)).subarray(0, current.pixels * 4);
    for (let i = 0; i < image.length; i += 4) {
      const n = Math.max(at(image, i + 3), 1);
      image[i] = at(image, i) / n;
      image[i + 1] = at(image, i + 1) / n;
      image[i + 2] = at(image, i + 2) / n;
      image[i + 3] = 1;
    }
    const { light } = current;
    if (light && light.rounds > 0) addSums(image, new Uint32Array(await readBuffer(device, light.sums)), sumUnit(current.pixels, light));
    return image;
  }

  /** The render as it stands, to take up again with render(…, from) */
  async checkpoint(): Promise<Checkpoint> {
    const { device, current } = this;
    if (!current) throw new Error('Nothing has been rendered');
    const { light, cache, choice } = current;
    return {
      accum: new Float32Array(await readBuffer(device, current.accum)),
      paths: new Uint8Array(await readBuffer(device, current.paths)),
      reached: current.reached,
      ...(current.step === null ? {} : { step: current.step }),
      ...(light ? { light: { sums: new Uint32Array(await readBuffer(device, light.sums)), rounds: light.rounds, photons: new Uint8Array(await readBuffer(device, light.photons)) } } : {}),
      ...(cache ? { cache: { cells: new Uint8Array(await readBuffer(device, cache.cells)), merged: cache.merged } } : {}),
      ...(choice ? { choice } : {}),
      ...(current.caustics ? { caustics: current.caustics } : {}),
      ...(current.judged ? { judged: current.judged } : {})
    };
  }

  /** Shows the image so far on the canvas the renderer was made with (sRGB, no tone mapping) */
  present(width: number, height: number): void {
    const { device, canvas, current } = this;
    if (!current || !canvas) throw new Error('present needs a canvas and a render');
    const { light } = current;
    const size = device.createBuffer({ size: 16, usage: UNIFORM | COPY_DST });
    const block = new ArrayBuffer(16);
    put(new Uint32Array(block), 0, SIZE, { width, height });
    new Float32Array(block)[SIZE.perUnit] = light && light.rounds > 0 ? sumUnit(current.pixels, light) : 0;
    device.queue.writeBuffer(size, 0, block);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: canvas.context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }] });
    pass.setPipeline(canvas.pipeline);
    pass.setBindGroup(
      0,
      device.createBindGroup({
        layout: canvas.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: size } },
          { binding: 1, resource: { buffer: current.accum } },
          // Without the light's kernel the sums are not read: any buffer stands in
          { binding: 2, resource: { buffer: light?.sums ?? current.accum } }
        ]
      })
    );
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
    size.destroy();
  }
}
