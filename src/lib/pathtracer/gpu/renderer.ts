// The GPU renderer (WebGPU compute). It works in a page and in a dedicated worker, with or without a canvas, and
// asks the device for nothing beyond the limits every WebGPU device has.
//
// The image depends only on (scene, camera, options): not on the tile, the slice, the segments or the time budget of
// the schedule, nor on where a render was stopped and taken up again. Within one device, browser version and build
// of this code it is the same bits every time.
import { ALL_FEATURES, FEATURE_CACHE, FEATURE_CAUSTIC_LAMPS, FEATURE_CAUSTICS, FEATURE_LENS, prepareScene, type PreparedScene } from '../prepare.ts';
import { cameraBasis, type Camera, type RenderOptions, type Scene } from '../scene.ts';
import { at } from '../vec.ts';
import { BLOCK, CACHE_CELLS, CACHE_JUDGED, CACHE_JUDGE_PIXELS, CACHE_JUDGE_UNIT, CACHE_LEAVES, CELL_BYTES, FUNCTIONS, GATHER_CELLS, GATHER_PHOTONS, GROUP, GUIDES, KERNEL, LIGHT, MAX_BOUNCES, SPLAT_UNIT, PARAMS_BYTES, PATH_BYTES, PATH_HEADER_BYTES, PRESENT, QUEUED_OFFSET, WORK_BYTES } from './shader.ts';

/** The most samples a pixel takes: its sum is a 32-bit float, and past this the last samples would be rounded away */
export const MAX_SAMPLES = 65536;

// Measured on the Cornell box at 1280×720 (scripts/pathtracer/measure.ts schedule): one segment a dispatch keeps
// every invocation doing the same work and is the fastest; asking whether a tile is finished costs a read-back, so
// it is asked every few passes
const DEFAULT_SEGMENTS = 1;
const DEFAULT_CHECK_EVERY = 8;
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

export type Kernels = 'one' | 'three';

/**
 * What is timed of each kind before one kind is kept: this many dispatches, after one that is not counted, and this
 * many milliseconds of them (the time, so that dispatches with little left to do, at the end of a render, do not
 * decide); a quarter of the time is enough where one kind is faster by this share. A render's first passes are left
 * out: all its paths are as many surfaces along then, so one dispatch's work is not like the next one's.
 */
const TRIAL = 4;
const TRIAL_MS = 100;
const TRIAL_CLEAR = 0.2;
const TRIAL_AFTER = 3;

/** The trial of the two kinds of kernels, for a scene and a set of features: what was timed, and the kind kept */
interface Choice {
  kept: Kernels | null;
  tried: Record<Kernels, { ms: number; places: number; count: number }>;
}

/** How the work is cut up. None of it changes the image. */
export interface Schedule {
  /** Pixels whose paths are held at once; the device's limits may make it fewer */
  tilePixels?: number;
  /** Pixels one dispatch advances. Without it the renderer finds the number that takes about budgetMs. */
  slicePixels?: number;
  /** Segments a dispatch takes each path further, at most */
  segments?: number;
  /** Passes over a tile between two looks at whether the tile is finished */
  checkEvery?: number;
  /** The time one dispatch should take, in milliseconds */
  budgetMs?: number;
  /** Stop after this many passes over a tile, finished or not (to take the render up again later) */
  maxPasses?: number;
  /**
   * One kernel that does a segment's whole work, or three that each do a part of it over all the paths (the walk
   * through the trees for the paths' rays, the surfaces, the walk for the ways to a light). Which is faster depends
   * on the GPU and the scene; without this the renderer takes dispatches by turns, times them and keeps the faster
   * kind for the scene.
   * More than one segment a dispatch is the one kernel's.
   */
  kernels?: Kernels;
}

/**
 * Paths that leave the lamps for each pixel and sample, where the light's kernel works (RenderOptions.caustics).
 * Measured on the caustic scenes (scripts/pathtracer/scoreboard.md): with this many each sample has photons of its own
 * (GATHER_PHOTONS), and the gathered caustics have a sixth to an eighth of the blotches they had with an eighth as
 * many, for twice the time a sample; more fill the grid no better.
 */
export const CAUSTIC_PATHS = 0.5;
/**
 * The radius the paths of the eye gather photons in (shader.ts gathered) in the first stretch of rounds: this many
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
  tile: number;
  /** The light's kernel's sums and the rounds they hold, where it works; the samples its photons were for, and the last stretch's photons */
  light?: { sums: Uint32Array; rounds: number; goal: number; photons?: Uint8Array };
}

/**
 * The light's kernel's part of a render: its sums (8 words a pixel), the rounds done, the paths of a round and the
 * rounds of a stretch; the samples every tile goes to with the last stretch's photons (goal); the buffer its photons
 * are in (from the cell 'base' on: after the cache of light's, where the render has one), the one kernel's bindings
 * with it, and the radius of the first stretch
 */
interface LightWork {
  sums: GPUBuffer;
  bindings: GPUBindGroup;
  pipeline: GPUComputePipeline;
  rounds: number;
  goal: number;
  paths: number;
  stretch: number;
  cells: GPUBuffer;
  base: number;
  one: GPUBindGroup;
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
  /** The kernels the last dispatch ran with */
  kernels: Kernels;
  /**
   * With cache 'auto', once chosen: whether the cache of light stays, and what the choice was made from. noise: the
   * samples' spread with the cache over that without; work: the segments of a path, likewise.
   */
  cache?: { kept: boolean; noise: number; work: number };
}

/** The three kernels of a render, and what they leave for each other */
interface Three {
  pipelines: GPUComputePipeline[];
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
  /** The trial of the kernels for each set of features the scene was rendered with */
  choices: Map<number, Choice>;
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

/** The uniform block for a camera and options; the tile and the slice are filled in for each dispatch */
function paramsBlock(camera: Camera, options: RenderOptions, segments: number): ArrayBuffer {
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
  words[24] = segments;
  words[25] = options.sampler === 'independent' ? 1 : 0;
  floats.set([basis.lens, basis.focus, lightPaths(options) / (options.width * options.height)], 26);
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
  // One pipeline for each set of features (prepare.ts) scenes have used: the shader without what a scene does not use
  private readonly pipelines = new Map<number, Promise<GPUComputePipeline>>();
  // The guides' shader and pipelines, made when guides are first asked for
  private guideModule: GPUShaderModule | null = null;
  private readonly guidePipelines = new Map<number, Promise<GPUComputePipeline>>();
  // The light's kernel (caustics), made when first asked for
  private lightModule: GPUShaderModule | null = null;
  private lightLayout: GPUBindGroupLayout | null = null;
  private readonly lightPipelines = new Map<number, Promise<GPUComputePipeline>>();
  private readonly workLayout: GPUBindGroupLayout;
  private readonly noCache: GPUBuffer;
  private readonly noWorkBuffer: GPUBuffer;
  private readonly noWork: GPUBindGroup;
  private readonly threePipelines = new Map<number, Promise<GPUComputePipeline[]>>();
  private readonly params: GPUBuffer;
  private readonly counters: GPUBuffer;
  private readonly scenes = new WeakMap<Scene, GpuScene>();
  private context: GPUCanvasContext | null = null;
  private presentPipeline: GPURenderPipeline | null = null;
  // The render in progress: what it renders, its buffers and how far it is
  private current: { key: string; scene: Scene; pixels: number; tilePixels: number; accum: GPUBuffer; paths: GPUBuffer; bindings: GPUBindGroup; pipeline: GPUComputePipeline; features: number; three: Three | null; choice: Choice; making: Promise<void> | null; cache: GPUBuffer | null; merged: number; judged: RenderResult['cache'] | null; passes: number; tile: number; samples: number; light: LightWork | null } | null = null;
  private slicePixels = 65536;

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
    // The one kernel has nothing in that group; the three have no cache of light where the render keeps none
    this.noCache = device.createBuffer({ size: CELL_BYTES, usage: STORAGE });
    this.noWorkBuffer = device.createBuffer({ size: WORK_BYTES, usage: STORAGE });
    this.noWork = device.createBindGroup({ layout: this.workLayout, entries: [{ binding: 0, resource: { buffer: this.noWorkBuffer } }, { binding: 2, resource: { buffer: this.noCache } }] });
    this.params = device.createBuffer({ size: PARAMS_BYTES, usage: UNIFORM | COPY_DST });
    this.counters = device.createBuffer({ size: PATH_HEADER_BYTES, usage: MAP_READ | COPY_DST });
  }

  /** A renderer on a device of its own, made with the default limits; with a canvas it can show the image (present) */
  static async create(canvas?: OffscreenCanvas | HTMLCanvasElement): Promise<Renderer> {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new Error('WebGPU is not available here');
    const device = await adapter.requestDevice();
    const renderer = new Renderer(device);
    // The shader of the plainest scene, so that what is wrong with the shader shows here
    await renderer.pipeline(0);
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

  private pipeline(features: number): Promise<GPUComputePipeline> {
    let made = this.pipelines.get(features);
    if (!made) {
      made = this.device.createComputePipelineAsync({
        layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.layout, this.workLayout] }),
        compute: { module: this.module, entryPoint: 'main', constants: { FEATURES: features >>> 0 } }
      });
      this.pipelines.set(features, made);
    }
    return made;
  }

  /** The three kernels for the features, and the one by which the cache of light takes in what the samples left */
  private three(features: number): Promise<GPUComputePipeline[]> {
    let made = this.threePipelines.get(features);
    if (!made) {
      const layout = this.device.createPipelineLayout({ bindGroupLayouts: [this.layout, this.workLayout] });
      made = Promise.all(['trace', 'shade', 'shadow', 'merge', 'flush'].map((entryPoint) => this.device.createComputePipelineAsync({ layout, compute: { module: this.module, entryPoint, constants: { FEATURES: features >>> 0 } } })));
      this.threePipelines.set(features, made);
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
    const uploaded = { prepared, buffers, textures: uploadTextures(this.device, prepared.textures), choices: new Map<number, Choice>() };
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
    const total: RenderResult = { done: false, passes: 0, dispatches: 0, dropped: 0, cutoff: 0, kernels: 'three' };
    if (options.cache === 'auto') {
      // The kernels without the cache are compiled meanwhile: there when the render chooses against it
      const plain = this.features(scene, camera, options) & ~FEATURE_CACHE;
      void this.pipeline(plain);
      void this.three(plain);
    }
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
      const part = await this.reach(scene, camera, { ...options, samples: end }, { ...schedule, kernels: 'three', maxPasses: left });
      total.passes += part.passes;
      total.dispatches += part.dispatches;
      total.dropped = part.dropped;
      total.cutoff = part.cutoff;
      if (!part.done) return total;
      const current = this.current;
      if (end === stretch && current?.three) {
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setBindGroup(0, current.bindings);
        pass.setBindGroup(1, current.three.bindings);
        pass.setPipeline(current.three.pipelines[3] ?? current.pipeline);
        pass.dispatchWorkgroups(CACHE_CELLS / GROUP);
        pass.end();
        device.queue.submit([encoder.finish()]);
        current.merged = end;
        if (options.cache === 'auto' && end === CACHE_JUDGED[1] && current.cache) {
          current.judged = await this.judge(current.cache, options.width * options.height);
          if (!current.judged.kept) {
            // The same render without the cache's code: the paths are all at a sample's start
            current.features &= ~FEATURE_CACHE;
            current.pipeline = await this.pipeline(current.features);
            current.choice = this.choice(scene, current.features);
            // What the three kernels leave for each other is as it was; they are bound without the cache
            // The photons move to a buffer of their own, for the samples of their stretch still to come
            if (current.light) {
              const size = (GATHER_CELLS + current.light.stretch * current.light.paths) * CELL_BYTES;
              const photons = this.storage('the photons', size);
              const copy = device.createCommandEncoder();
              copy.copyBufferToBuffer(current.light.cells, current.light.base * CELL_BYTES, photons, 0, size);
              device.queue.submit([copy.finish()]);
              this.bindLight(current.light, photons, 0);
            }
            const work = current.three.work;
            const pipelines = await this.three(current.features);
            current.three = { pipelines, work, bindings: device.createBindGroup({ layout: this.workLayout, entries: [{ binding: 0, resource: { buffer: work } }, { binding: 2, resource: { buffer: current.light?.cells ?? this.noCache } }] }) };
            current.making = Promise.resolve();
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

  /** Whether the cache of light pays in this render, from the sums its kernels kept (shader.ts CACHE_JUDGED) */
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

  /** Which kernels a scene with these features is rendered with: found once, kept with the scene */
  private choice(scene: Scene, features: number): Choice {
    const choices = this.upload(scene).choices;
    const choice = choices.get(features) ?? { kept: null, tried: { one: { ms: 0, places: 0, count: -1 }, three: { ms: 0, places: 0, count: -1 } } };
    choices.set(features, choice);
    return choice;
  }

  /** The render up to options.samples, with the kernels as they are */
  private async reach(scene: Scene, camera: Camera, options: RenderOptions, schedule: Schedule, from?: Checkpoint): Promise<RenderResult> {
    const { device } = this;
    if (options.samples > MAX_SAMPLES) throw new Error(`At most ${MAX_SAMPLES} samples for a pixel`);
    const pixels = options.width * options.height;
    // The places the kernel keeps paths for: one for each pixel of each block, the blocks at the edges whole
    const places = Math.ceil(options.width / BLOCK) * Math.ceil(options.height / BLOCK) * GROUP;
    const key = JSON.stringify([camera, { ...options, samples: 0 }]);
    if (!this.current || this.current.key !== key || this.current.scene !== scene || from) {
      this.current?.accum.destroy();
      this.current?.paths.destroy();
      this.current?.three?.work.destroy();
      this.current?.cache?.destroy();
      this.current?.light?.sums.destroy();
      if (this.current?.light && this.current.light.cells !== this.current.cache) this.current.light.cells.destroy();
      const limit = Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize);
      // Whole groups of 64 places, so that a group of threads is one 8×8 block of pixels in every tile
      const tilePixels = Math.max(GROUP, Math.floor(Math.min(places, schedule.tilePixels ?? places, (limit - PATH_HEADER_BYTES) / Math.max(PATH_BYTES, WORK_BYTES)) / GROUP) * GROUP);
      const accum = this.storage('the image', pixels * 16, from?.accum);
      const paths = this.storage('the paths', PATH_HEADER_BYTES + tilePixels * PATH_BYTES, from?.paths);
      if (from && from.paths.byteLength !== PATH_HEADER_BYTES + tilePixels * PATH_BYTES) throw new Error('The checkpoint was made with another tile size');
      const bindings = device.createBindGroup({
        layout: this.layout,
        entries: [...[this.params, ...this.upload(scene).buffers, paths, accum].map((buffer, binding) => ({ binding, resource: { buffer } })), { binding: 7, resource: this.upload(scene).textures }]
      });
      const features = this.features(scene, camera, options);
      const pipeline = await this.pipeline(features);
      // The cache of light's buffer: its cells and what each path keeps, the light's kernel's photons where it works,
      // and the cell the cache is judged by
      const photons = (features & FEATURE_CAUSTICS) !== 0 ? GATHER_CELLS + stretchRounds(options) * lightPaths(options) : 0;
      const cache = (features & FEATURE_CACHE) !== 0 ? this.storage('the cache of light', (CACHE_CELLS + tilePixels + photons + 1) * CELL_BYTES) : null;
      const light = photons > 0 ? await this.lightWork(scene, camera, options, features, cache, CACHE_CELLS + tilePixels, from?.light) : null;
      const choice = this.choice(scene, features);
      this.current = { key, scene, pixels, tilePixels, accum, paths, bindings, pipeline, features, three: null, choice, making: null, cache, merged: 0, judged: null, passes: 0, tile: from?.tile ?? 0, samples: options.samples, light };
    }
    const current = this.current;
    const light = current.light;
    // More samples than the render was going for: every tile has work again (with the light's kernel, below, a
    // stretch of samples at a time)
    if (!light && current.samples !== options.samples) current.tile = 0;
    current.samples = options.samples;

    const block = paramsBlock(camera, options, schedule.segments ?? DEFAULT_SEGMENTS);
    // The kernels: as asked for, or else the faster of the two kinds, found by taking dispatches by turns. Both
    // leave the paths and the image in the same state after a dispatch, so the turns cost nothing; and the render
    // does not wait for the three kernels: until they are compiled, the one kernel works.
    // The cache of light is the three kernels'
    const asked = current.cache ? 'three' : (schedule.kernels ?? ((schedule.segments ?? DEFAULT_SEGMENTS) > 1 ? 'one' : undefined));
    const { choice } = current;
    if (!current.three && (asked ?? choice.kept) !== 'one') {
      const made = (current.making ??= this.three(current.features).then((pipelines) => {
        if (this.current !== current) return;
        const work = this.storage('what the kernels leave for each other', current.tilePixels * WORK_BYTES);
        current.three = { pipelines, work, bindings: device.createBindGroup({ layout: this.workLayout, entries: [{ binding: 0, resource: { buffer: work } }, { binding: 2, resource: { buffer: current.cache ?? current.light?.cells ?? this.noCache } }] }) };
      }));
      if (asked === 'three') await made;
    }
    const words = new Uint32Array(block);
    const floats = new Float32Array(block);

    const result: RenderResult = { done: false, passes: 0, dispatches: 0, dropped: 0, cutoff: 0, kernels: asked ?? choice.kept ?? 'one' };
    const budget = schedule.budgetMs ?? 30;
    for (;;) {
      // The samples every tile goes to. With the light's kernel a stretch of its rounds goes before the samples with
      // their numbers, which gather its photons; a render that stops within a stretch has its rounds all the same.
      let goal = options.samples;
      if (light) {
        const done = light.rounds === 0 || current.tile * current.tilePixels >= places;
        if (done && light.goal >= options.samples) break;
        const fresh = done && light.goal >= light.rounds;
        const first = fresh ? light.rounds : light.rounds - light.stretch;
        const radius = gatherRadius(light.start, first / light.stretch);
        floats[29] = radius;
        words[25] = ((words[25] ?? 0) & 0xff) | (Math.round((GATHER_SPAN * radius) / light.start) << 8);
        words[30] = light.base;
        floats[31] = 1 / (Math.PI * radius * radius * light.stretch * light.paths);
        if (fresh) {
          result.dispatches += await this.photons(current.bindings, light, block, first, schedule);
          light.rounds = first + light.stretch;
        }
        if (done) {
          light.goal = Math.min(options.samples, light.rounds);
          current.tile = 0;
        }
        goal = light.goal;
        words[11] = goal;
      }
      for (; current.tile * current.tilePixels < places; current.tile++) {
        const tileStart = current.tile * current.tilePixels;
        const tileCount = Math.min(current.tilePixels, places - tileStart);
        for (;;) {
          if (schedule.maxPasses !== undefined && result.passes >= schedule.maxPasses) return result;
          // The count of pixels with work left starts each pass at zero; the other counters keep adding up
          device.queue.writeBuffer(current.paths, 0, new Uint32Array(1));
          for (let sliceStart = 0; sliceStart < tileCount; ) {
            const sliceCount = Math.min(schedule.slicePixels ?? this.slicePixels, tileCount - sliceStart);
            words.set([tileStart, tileCount, sliceStart, sliceCount], 20);
            device.queue.writeBuffer(this.params, 0, block);
            const three = current.three;
            const trying = !asked && !choice.kept && three !== null && current.passes >= TRIAL_AFTER;
            const kernels = !three ? 'one' : (asked ?? choice.kept ?? (choice.tried.one.count <= choice.tried.three.count ? 'one' : 'three'));
            result.kernels = kernels;
            const encoder = device.createCommandEncoder();
            // The line of paths for the third kernel starts each dispatch empty
            if (kernels === 'three') encoder.clearBuffer(current.paths, QUEUED_OFFSET, 4);
            const pass = encoder.beginComputePass();
            pass.setBindGroup(0, current.bindings);
            if (kernels === 'three' && three) {
              pass.setBindGroup(1, three.bindings);
              for (const pipeline of three.pipelines.slice(0, 3)) {
                pass.setPipeline(pipeline);
                pass.dispatchWorkgroups(Math.ceil(sliceCount / GROUP));
              }
            } else {
              pass.setBindGroup(1, light?.one ?? this.noWork);
              pass.setPipeline(current.pipeline);
              pass.dispatchWorkgroups(Math.ceil(sliceCount / GROUP));
            }
            pass.end();
            // Keep each dispatch near the budget: long ones stall the page and can lose the device. A dispatch is
            // timed alone, after the ones before it are done; once a dispatch covers the whole tile, one in eight is
            const timed = trying || (schedule.slicePixels === undefined && (sliceCount < tileCount || result.dispatches % 8 === 0));
            if (timed) await device.queue.onSubmittedWorkDone();
            const start = performance.now();
            device.queue.submit([encoder.finish()]);
            result.dispatches++;
            sliceStart += sliceCount;
            if (timed) {
              await device.queue.onSubmittedWorkDone();
              const ended = performance.now() - start;
              const took = Math.max(ended, 0.5);
              if (schedule.slicePixels === undefined && (sliceCount === this.slicePixels || sliceCount === tileCount)) this.slicePixels = Math.max(4096, Math.min(GROUP * 65535, Math.round((sliceCount * Math.min(4, Math.max(0.25, budget / took))) / GROUP) * GROUP));
              if (trying) {
                // The first dispatch of each kind is not counted: its pipeline is used for the first time
                const tried = choice.tried[kernels];
                if (tried.count >= 0) {
                  tried.ms += ended;
                  tried.places += sliceCount;
                }
                tried.count++;
                const { one, three: other } = choice.tried;
                const [a, b] = [one.ms / one.places, other.ms / other.places];
                const least = Math.min(one.ms, other.ms);
                if (Math.min(one.count, other.count) >= TRIAL && (least >= TRIAL_MS || (least >= TRIAL_MS / 4 && Math.abs(a - b) > TRIAL_CLEAR * Math.max(a, b)))) {
                  choice.kept = a <= b ? 'one' : 'three';
                  // The one kernel has no use for what the three leave for each other
                  if (choice.kept === 'one') {
                    three.work.destroy();
                    current.three = null;
                    current.making = null;
                  }
                }
              }
            }
          }
          result.passes++;
          current.passes++;
          if (result.passes % (schedule.checkEvery ?? DEFAULT_CHECK_EVERY) !== 0 && result.passes !== schedule.maxPasses) continue;
          const counters = await this.readCounters(current.paths);
          result.dropped = at(counters, 1);
          result.cutoff = at(counters, 2);
          if (at(counters, 0) === 0) break;
        }
        const flush = current.three?.pipelines[4];
        if (current.cache && current.three && flush && goal % CACHE_LEAVES === CACHE_LEAVES - 1) {
          // The tile's last sample left light for the cells that no next sample is there to put in them
          words.set([tileStart, tileCount, 0, tileCount], 20);
          device.queue.writeBuffer(this.params, 0, block);
          const encoder = device.createCommandEncoder();
          const pass = encoder.beginComputePass();
          pass.setBindGroup(0, current.bindings);
          pass.setBindGroup(1, current.three.bindings);
          pass.setPipeline(flush);
          pass.dispatchWorkgroups(Math.ceil(tileCount / GROUP));
          pass.end();
          device.queue.submit([encoder.finish()]);
        }
      }
      if (!light) break;
    }
    result.done = true;
    return result;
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
      const sliceCount = Math.min(schedule.slicePixels ?? this.slicePixels, count - sliceStart);
      words.set([first, count, sliceStart, sliceCount], 20);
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
   * The light's kernel's buffers and pipeline for a render (shader.ts LIGHT). Its photons go into 'cells' from the cell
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
    const light: LightWork = { sums, bindings: this.noWork, pipeline: await made, rounds: from?.rounds ?? 0, goal: from?.goal ?? 0, paths, stretch, cells: this.noCache, base: 0, one: this.noWork, start: (GATHER_START * 2 * Math.hypot(...basis.right) * nearest) / options.width };
    this.bindLight(light, cells ?? this.storage('the photons', (GATHER_CELLS + stretch * paths) * CELL_BYTES, from?.photons), cells ? base : 0);
    return light;
  }

  /** Puts the light's kernel's photons in 'cells' from the cell 'base' on, and binds the kernels to them there */
  private bindLight(light: LightWork, cells: GPUBuffer, base: number): void {
    const { device } = this;
    const layout = this.lightLayout;
    if (!layout) throw new Error("The light's kernel has no layout yet");
    const aim = device.createBuffer({ size: 16, usage: UNIFORM | COPY_DST });
    device.queue.writeBuffer(aim, 0, new Uint32Array([light.paths, 0, 0, 0]));
    light.cells = cells;
    light.base = base;
    light.bindings = device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer: light.sums } },
        { binding: 1, resource: { buffer: aim } },
        { binding: 2, resource: { buffer: cells } }
      ]
    });
    light.one = device.createBindGroup({ layout: this.workLayout, entries: [{ binding: 0, resource: { buffer: this.noWorkBuffer } }, { binding: 2, resource: { buffer: cells } }] });
  }

  /**
   * What a denoiser is given beside the image (shader.ts GUIDES): r, g, b, 1 for each pixel of the first surface's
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
    const block = paramsBlock(camera, { ...options, samples }, 1);
    const words = new Uint32Array(block);
    for (let sliceStart = 0; sliceStart < pixels; ) {
      const sliceCount = Math.min(this.slicePixels, pixels - sliceStart);
      words.set([0, pixels, sliceStart, sliceCount], 20);
      device.queue.writeBuffer(this.params, 0, block);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindings);
      pass.dispatchWorkgroups(Math.ceil(sliceCount / GROUP));
      pass.end();
      device.queue.submit([encoder.finish()]);
      sliceStart += sliceCount;
      // One at a time, as the render's dispatches: many queued at once can lose the device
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
    encoder.copyBufferToBuffer(paths, 0, this.counters, 0, PATH_HEADER_BYTES);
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
      tile: this.current.tile,
      ...(light ? { light: { sums: new Uint32Array(await this.readBuffer(light.sums)), rounds: light.rounds, goal: light.goal, ...(light.base === 0 ? { photons: new Uint8Array(await this.readBuffer(light.cells)) } : {}) } } : {})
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
