// The GPU renderer (WebGPU compute). It works in a page and in a dedicated worker, with or without a canvas, and
// asks the device for nothing beyond the limits every WebGPU device has.
//
// The image depends only on (scene, camera, options): not on the size of the pool of paths, the slice or the time
// budget of the schedule, nor on where a render was stopped and taken up again. Within one device, browser version and build
// of this code it is the same bits every time.
import { ALL_FEATURES, FEATURE_CACHE, FEATURE_CAUSTIC_LAMPS, FEATURE_CAUSTICS, FEATURE_LENS, prepareScene, type PreparedScene } from '../prepare.ts';
import { cameraBasis, type Camera, type RenderOptions, type Scene } from '../scene.ts';
import { at } from '../vec.ts';
import { CACHE_CELLS, CACHE_JUDGED, CACHE_JUDGE_PIXELS, CACHE_JUDGE_UNIT, CACHE_LEAVES } from './wgsl/cache.ts';
import { GUIDES } from './wgsl/guides.ts';
import { FUNCTIONS } from './wgsl/index.ts';
import { KERNEL, WORK_BYTES } from './wgsl/kernels.ts';
import { LIGHT, SPLAT_UNIT } from './wgsl/light.ts';
import { MAX_BOUNCES } from './wgsl/path.ts';
import { CELL_BYTES, GATHER_CELLS, GATHER_PHOTONS } from './wgsl/photons.ts';
import { PRESENT } from './wgsl/present.ts';
import { BLOCK, COUNTER_BYTES, GROUP, MAX_GROUPS, PARAMS_BYTES, PATH_BYTES, PATH_HEADER_BYTES, STEP_OFFSET } from './wgsl/storage.ts';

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
/**
 * The cache of light takes in what the samples left when every pixel has 4, 8 and 16 samples and then every so many:
 * a sample reads only what the stretches of samples before its own left, so the image does not depend on how the
 * work is cut up
 */
const CACHE_STRETCH = 16;
/**
 * The cache of light's own work, as a factor on a sample's time where it ends no path (measured: 1.09 to 1.16 on an
 * M2 Max; scripts/pathtracer/scoreboard.md). With cache 'auto' it stays only where it gains more than this.
 */
const CACHE_COST = 1.1;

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
  light?: { sums: Uint32Array; rounds: number; photons?: Uint8Array };
}

/**
 * The light's kernel's part of a render: its sums (8 words a pixel), the rounds done, the paths of a round and the
 * rounds of a stretch; the buffer its photons are in (from the cell 'base' on: after the cache of light's, where the
 * render has one), and the radius of the first stretch
 */
interface LightWork {
  sums: GPUBuffer;
  bindings: GPUBindGroup;
  pipeline: GPUComputePipeline;
  rounds: number;
  paths: number;
  stretch: number;
  cells: GPUBuffer;
  base: number;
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
   * With cache 'auto', once chosen: whether the cache of light stays, and what the choice was made from. noise: the
   * samples' spread with the cache over that without; work: the segments of a path, likewise.
   */
  cache?: { kept: boolean; noise: number; work: number };
}

/** The kernels of a render, and what they leave for each other */
interface Kernels {
  pipelines: Record<'plan' | 'trace' | 'shade' | 'shadow' | 'merge', GPUComputePipeline>;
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

interface GpuScene {
  prepared: PreparedScene;
  buffers: GPUBuffer[];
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

/** The uniform block for a camera and options; the slice is filled in for each dispatch */
function paramsBlock(camera: Camera, options: RenderOptions): ArrayBuffer {
  const basis = cameraBasis(camera, options.width, options.height);
  const block = new ArrayBuffer(PARAMS_BYTES);
  const floats = new Float32Array(block);
  const words = new Uint32Array(block);
  floats.set(basis.position, 0);
  floats.set(basis.right, 4);
  floats.set(basis.up, 8);
  floats.set(basis.forward, 12);
  words[3] = options.width;
  words[7] = options.height;
  words[11] = options.samples;
  words[15] = Math.min(options.maxBounces, MAX_BOUNCES);
  words.set([options.rrStart, options.seed, options.frame, options.surface === 'mitsuba' ? 1 : 0], 16);
  words[24] = options.sampler === 'independent' ? 1 : 0;
  floats.set([basis.lens, basis.focus, lightPaths(options) / (options.width * options.height)], 25);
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
  private readonly noCache: GPUBuffer;
  // The kernels for each set of features (prepare.ts) scenes have used: the shader without what a scene does not use
  private readonly pipelines = new Map<number, Promise<Kernels['pipelines']>>();
  private readonly params: GPUBuffer;
  private readonly counters: GPUBuffer;
  private readonly scenes = new WeakMap<Scene, GpuScene>();
  private context: GPUCanvasContext | null = null;
  private presentPipeline: GPURenderPipeline | null = null;
  // The render in progress: what it renders, its buffers and how far it is
  private current: { key: string; scene: Scene; pixels: number; pool: number; accum: GPUBuffer; paths: GPUBuffer; bindings: GPUBindGroup; features: number; kernels: Kernels; cache: GPUBuffer | null; merged: number; judged: RenderResult['cache'] | null; reached: number; step: number | null; light: LightWork | null } | null = null;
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
        ...[1, 2, 3, 4].map((binding) => storage(binding, 'read-only-storage')),
        storage(5, 'storage'),
        storage(6, 'storage'),
        { binding: 7, visibility: COMPUTE, texture: { sampleType: 'float', viewDimension: '2d-array' } }
      ]
    });
    this.workLayout = device.createBindGroupLayout({ entries: [storage(0, 'storage'), storage(2, 'storage')] });
    // Bound where a render has neither the cache of light nor photons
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

  /** The kernels for the features: the three and plan, and the one by which the cache of light takes in what the samples left */
  private kernels(features: number): Promise<Kernels['pipelines']> {
    let made = this.pipelines.get(features);
    if (!made) {
      const layout = this.device.createPipelineLayout({ bindGroupLayouts: [this.layout, this.workLayout] });
      const one = (entryPoint: string): Promise<GPUComputePipeline> => this.device.createComputePipelineAsync({ layout, compute: { module: this.module, entryPoint, constants: { FEATURES: features >>> 0 } } });
      made = Promise.all([one('plan'), one('trace'), one('shade'), one('shadow'), one('merge')]).then(([plan, trace, shade, shadow, merge]) => ({ plan, trace, shade, shadow, merge }));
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
    const buffers = [
      this.storage('the BVH', prepared.nodes.byteLength, prepared.nodes),
      this.storage('the triangles', prepared.triangles.byteLength, prepared.triangles),
      this.storage("the triangles' attributes", prepared.attributes.byteLength, prepared.attributes),
      this.storage('the instances, materials and lights', prepared.tables.byteLength, prepared.tables)
    ];
    const uploaded = { prepared, buffers, textures: uploadTextures(this.device, prepared.textures) };
    this.scenes.set(scene, uploaded);
    return uploaded;
  }

  /**
   * Renders until every pixel has options.samples samples. Called again with the same scene, camera and options but
   * more samples, it goes on from where it is; with anything else changed it starts anew. `from` takes up a render
   * another renderer stopped.
   */
  async render(scene: Scene, camera: Camera, options: RenderOptions, schedule: Schedule = {}, from?: Checkpoint): Promise<RenderResult> {
    if (!options.cache) return this.reach(scene, camera, options, schedule, from);
    if (from) throw new Error('A render with the cache of light is not taken up from a checkpoint');
    const { device } = this;
    const key = JSON.stringify([camera, { ...options, samples: 0 }]);
    const total: RenderResult = { done: false, passes: 0, dispatches: 0, dropped: 0, cutoff: 0 };
    // The kernels without the cache are compiled meanwhile: there when the render chooses against it
    if (options.cache === 'auto') void this.kernels(this.features(scene, camera, options) & ~FEATURE_CACHE);
    for (;;) {
      const before = this.current;
      const same = before && before.key === key && before.scene === scene ? before : null;
      if (same && !same.cache) {
        // 'auto' chose against the cache: the render goes on without it
        const left = schedule.maxPasses === undefined ? undefined : schedule.maxPasses - total.passes;
        const rest = await this.reach(scene, camera, options, { ...schedule, maxPasses: left });
        return { ...rest, passes: total.passes + rest.passes, dispatches: total.dispatches + rest.dispatches, cache: same.judged ?? undefined };
      }
      const merged = same ? same.merged : 0;
      const stretch = merged < 4 ? 4 : merged < CACHE_STRETCH ? merged * 2 : merged + CACHE_STRETCH;
      const end = Math.min(options.samples, stretch);
      const left = schedule.maxPasses === undefined ? undefined : schedule.maxPasses - total.passes;
      const part = await this.reach(scene, camera, { ...options, samples: end }, { ...schedule, maxPasses: left });
      total.passes += part.passes;
      total.dispatches += part.dispatches;
      total.dropped = part.dropped;
      total.cutoff = part.cutoff;
      if (!part.done) return total;
      const current = this.current;
      if (end === stretch && current) {
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setBindGroup(0, current.bindings);
        pass.setBindGroup(1, current.kernels.bindings);
        pass.setPipeline(current.kernels.pipelines.merge);
        pass.dispatchWorkgroups(CACHE_CELLS / GROUP);
        pass.end();
        device.queue.submit([encoder.finish()]);
        current.merged = end;
        if (options.cache === 'auto' && end === CACHE_JUDGED[1] && current.cache) {
          current.judged = await this.judge(current.cache, options.width * options.height);
          if (!current.judged.kept) {
            // The same render without the cache's code: the paths are all at a sample's start
            current.features &= ~FEATURE_CACHE;
            // What the kernels leave for each other is as it was; they are bound without the cache
            // The photons move to a buffer of their own, for the samples of their stretch still to come
            if (current.light) {
              const size = (GATHER_CELLS + current.light.stretch * current.light.paths) * CELL_BYTES;
              const photons = this.storage('the photons', size);
              const copy = device.createCommandEncoder();
              copy.copyBufferToBuffer(current.light.cells, current.light.base * CELL_BYTES, photons, 0, size);
              device.queue.submit([copy.finish()]);
              current.light.cells = photons;
              current.light.base = 0;
              current.light.bindings = this.lightBindings(current.light.sums, current.light.paths, photons);
            }
            const work = current.kernels.work;
            const pipelines = await this.kernels(current.features);
            current.kernels = { pipelines, work, bindings: device.createBindGroup({ layout: this.workLayout, entries: [{ binding: 0, resource: { buffer: work } }, { binding: 2, resource: { buffer: current.light?.cells ?? this.noCache } }] }) };
            current.cache.destroy();
            current.cache = null;
          }
        }
      }
      total.cache = this.current?.judged ?? undefined;
      if (end >= options.samples) break;
    }
    total.done = true;
    return total;
  }

  /** Whether the cache of light pays in this render, from the sums its kernels kept (wgsl/cache.ts CACHE_JUDGED) */
  private async judge(cache: GPUBuffer, pixels: number): Promise<{ kept: boolean; noise: number; work: number }> {
    const copy = this.device.createBuffer({ size: CELL_BYTES, usage: MAP_READ | COPY_DST });
    const encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(cache, cache.size - CELL_BYTES, copy, 0, CELL_BYTES);
    this.device.queue.submit([encoder.finish()]);
    await copy.mapAsync(MAP_MODE_READ);
    const sums = new Uint32Array(copy.getMappedRange().slice(0));
    copy.destroy();
    const [from, to] = CACHE_JUDGED;
    // Samples of a pixel among those judged that end in no cell, and the others
    let whole = 0;
    for (let index = from; index < to; index++) if (index % CACHE_LEAVES === CACHE_LEAVES - 2) whole++;
    const ended = to - from - whole;
    // How far a sample is from the mean of those before it: its own spread and the mean's. The mean is of about
    // `before` samples of the mix, so the mix's spread is in all of them 1/before times.
    const before = (from + to - 1) / 2;
    const judged = Math.ceil(pixels / Math.ceil(pixels / CACHE_JUDGE_PIXELS));
    const farWhole = at(sums, 4) / (CACHE_JUDGE_UNIT * whole * judged);
    const farEnded = at(sums, 5) / (CACHE_JUDGE_UNIT * ended * judged);
    const mix = (whole * farWhole + ended * farEnded) / (to - from) / (1 + 1 / before);
    const plain = Math.max(farWhole - mix / before, 0);
    const workWhole = at(sums, 6) / (whole * pixels);
    const workMix = (at(sums, 6) + at(sums, 2)) / ((to - from) * pixels);
    const noise = plain > 0 ? mix / plain : 1;
    const work = workWhole > 0 ? workMix / workWhole : 1;
    return { kept: noise * work * CACHE_COST < 1, noise, work };
  }

  /** The render up to options.samples, with the features as they are */
  private async reach(scene: Scene, camera: Camera, options: RenderOptions, schedule: Schedule, from?: Checkpoint): Promise<RenderResult> {
    const { device } = this;
    if (options.samples > MAX_SAMPLES) throw new Error(`At most ${MAX_SAMPLES} samples for a pixel`);
    const pixels = options.width * options.height;
    const key = JSON.stringify([camera, { ...options, samples: 0 }]);
    if (!this.current || this.current.key !== key || this.current.scene !== scene || from) {
      this.current?.accum.destroy();
      this.current?.paths.destroy();
      this.current?.kernels.work.destroy();
      this.current?.cache?.destroy();
      this.current?.light?.sums.destroy();
      if (this.current?.light && this.current.light.cells !== this.current.cache) this.current.light.cells.destroy();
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
        entries: [...[this.params, ...this.upload(scene).buffers, paths, accum].map((buffer, binding) => ({ binding, resource: { buffer } })), { binding: 7, resource: this.upload(scene).textures }]
      });
      const features = this.features(scene, camera, options);
      const pipelines = await this.kernels(features);
      // The cache of light's buffer: its cells and what each path keeps, the light's kernel's photons where it works,
      // and the cell the cache is judged by
      const photons = (features & FEATURE_CAUSTICS) !== 0 ? GATHER_CELLS + stretchRounds(options) * lightPaths(options) : 0;
      const cache = (features & FEATURE_CACHE) !== 0 ? this.storage('the cache of light', (CACHE_CELLS + pool + photons + 1) * CELL_BYTES) : null;
      const light = photons > 0 ? await this.lightWork(scene, camera, options, features, cache, CACHE_CELLS + pool, from?.light) : null;
      const work = this.storage('what the kernels leave for each other', pool * WORK_BYTES);
      const kernels = { pipelines, work, bindings: device.createBindGroup({ layout: this.workLayout, entries: [{ binding: 0, resource: { buffer: work } }, { binding: 2, resource: { buffer: cache ?? light?.cells ?? this.noCache } }] }) };
      this.current = { key, scene, pixels, pool, accum, paths, bindings, features, kernels, cache, merged: 0, judged: null, reached: from?.reached ?? 0, step: from?.step ?? null, light };
    }
    const current = this.current;
    const light = current.light;

    const block = paramsBlock(camera, options);
    const words = new Uint32Array(block);
    const floats = new Float32Array(block);

    const result: RenderResult = { done: false, passes: 0, dispatches: 0, dropped: 0, cutoff: 0 };
    // Step by step: a step hands every block of pixels out once and takes it to the step's samples. One that was
    // stopped goes on to those it began for, whatever is asked for now: its paths are part-way through them.
    while (current.step !== null || current.reached < options.samples) {
      if (light) {
        // A stretch of the light's rounds goes before the samples with their numbers, which gather its photons
        const fresh = current.step === null && current.reached >= light.rounds;
        const first = fresh ? light.rounds : light.rounds - light.stretch;
        const radius = gatherRadius(light.start, first / light.stretch);
        floats[28] = radius;
        words[24] = ((words[24] ?? 0) & 0xff) | (Math.round((GATHER_SPAN * radius) / light.start) << 8);
        words[29] = light.base;
        floats[30] = 1 / (Math.PI * radius * radius * light.stretch * light.paths);
        if (fresh) {
          result.dispatches += await this.photons(current.bindings, light, block, first, schedule);
          light.rounds = first + light.stretch;
        }
      }
      if (current.step === null) {
        device.queue.writeBuffer(current.paths, STEP_OFFSET, new Uint32Array(3));
        current.step = light ? Math.min(options.samples, light.rounds) : options.samples;
      }
      words[11] = current.step;
      if (!(await this.step(current, current.step - current.reached, block, schedule, result))) return result;
      current.reached = current.step;
      current.step = null;
    }
    result.done = true;
    return result;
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
            words.set([sliceStart, sliceCount], 22);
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
      result.dropped = at(counters, 2);
      result.cutoff = at(counters, 3);
      const idle = at(counters, 6);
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
        this.samplePasses = (at(counters, 5) - idle) / samples;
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
    // The grid is emptied; the photons' own cells are written over
    const clear = device.createCommandEncoder();
    clear.clearBuffer(light.cells, light.base * CELL_BYTES, GATHER_CELLS * CELL_BYTES);
    device.queue.submit([clear.finish()]);
    let dispatches = 0;
    const count = light.stretch * light.paths;
    for (let sliceStart = 0; sliceStart < count; ) {
      const sliceCount = Math.min(schedule.slicePaths ?? this.slicePaths, count - sliceStart);
      words.set([first, 0, sliceStart, sliceCount], 20);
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

  /**
   * The light's kernel's buffers and pipeline for a render (wgsl/light.ts). Its photons go into 'cells' from the cell
   * 'base' on where the render has the cache of light's buffer, else into a buffer of their own.
   */
  private async lightWork(scene: Scene, camera: Camera, options: RenderOptions, features: number, cells: GPUBuffer | null, base: number, from?: Checkpoint['light']): Promise<LightWork> {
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
    const sums = this.storage("the light's sums", pixels * 32, from?.sums);
    // The first round's radius: GATHER_START pixels at the distance of the nearest links' middle
    const basis = cameraBasis(camera, options.width, options.height);
    const nearest = Math.min(...this.upload(scene).prepared.links.map(([x, y, z]) => Math.hypot(x - basis.position[0], y - basis.position[1], z - basis.position[2])));
    const photons = cells ?? this.storage('the photons', (GATHER_CELLS + stretch * paths) * CELL_BYTES, from?.photons);
    return { sums, bindings: this.lightBindings(sums, paths, photons), pipeline: await made, rounds: from?.rounds ?? 0, paths, stretch, cells: photons, base: cells ? base : 0, start: (GATHER_START * 2 * Math.hypot(...basis.right) * nearest) / options.width };
  }

  /** The light's kernel's own bindings: its sums, the paths of a round, and the buffer its photons go into */
  private lightBindings(sums: GPUBuffer, paths: number, cells: GPUBuffer): GPUBindGroup {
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
        { binding: 2, resource: { buffer: cells } }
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
      entries: [...[this.params, ...this.upload(scene).buffers, paths, out].map((buffer, binding) => ({ binding, resource: { buffer } })), { binding: 7, resource: this.upload(scene).textures }]
    });
    const block = paramsBlock(camera, { ...options, samples });
    const words = new Uint32Array(block);
    for (let sliceStart = 0; sliceStart < pixels; ) {
      const sliceCount = Math.min(this.slicePaths, pixels - sliceStart);
      words.set([sliceStart, sliceCount], 22);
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
    const features = (options.features === 'all' ? ALL_FEATURES | (own & caustics) : own) | (options.cache ? FEATURE_CACHE : 0) | ((camera.lensRadius ?? 0) > 0 ? FEATURE_LENS : 0);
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

  private async readBuffer(buffer: GPUBuffer): Promise<ArrayBuffer> {
    const copy = this.device.createBuffer({ size: buffer.size, usage: MAP_READ | COPY_DST });
    const encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(buffer, 0, copy, 0, buffer.size);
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
      for (let i = 0; i < image.length; i += 4) {
        for (let c = 0; c < 3; c++) image[i + c] = at(image, i + c) + (at(sums, i * 2 + c) + at(sums, i * 2 + 4 + c) * 4294967296) * perUnit;
      }
    }
    return image;
  }

  /** The render as it stands, to take up again with render(…, from) */
  async checkpoint(): Promise<Checkpoint> {
    if (!this.current) throw new Error('Nothing has been rendered');
    const light = this.current.light;
    return {
      accum: new Float32Array(await this.readBuffer(this.current.accum)),
      paths: new Uint8Array(await this.readBuffer(this.current.paths)),
      reached: this.current.reached,
      ...(this.current.step === null ? {} : { step: this.current.step }),
      ...(light ? { light: { sums: new Uint32Array(await this.readBuffer(light.sums)), rounds: light.rounds, ...(light.base === 0 ? { photons: new Uint8Array(await this.readBuffer(light.cells)) } : {}) } } : {})
    };
  }

  /** Shows the image so far on the canvas the renderer was made with (sRGB, no tone mapping) */
  present(width: number, height: number): void {
    if (!this.current || !this.context || !this.presentPipeline) throw new Error('present needs a canvas and a render');
    const size = this.device.createBuffer({ size: 16, usage: UNIFORM | COPY_DST });
    const light = this.current.light;
    const block = new ArrayBuffer(16);
    new Uint32Array(block).set([width, height]);
    new Float32Array(block)[2] = light && light.rounds > 0 ? this.current.pixels / (light.paths * light.rounds * SPLAT_UNIT) : 0;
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
