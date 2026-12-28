// The GPU renderer (WebGPU compute). It works in a page and in a dedicated worker, with or without a canvas. It asks
// the device for no feature, and for no limit beyond those every WebGPU device has but the size of a buffer, which
// it takes as large as the device offers: what a scene may hold is then up to the device's memory.
//
// The image depends only on (scene, camera, options): not on the size of the pool of paths, the slice or the time
// budget of the schedule, nor on where a render was stopped and taken up again. Within one device, browser version and build
// of this code it is the same bits every time.
//
// What the renderer holds is made for one of four things, kept as long as that, and held by a part of its own:
// - the device: the layouts, the shaders and the uniform block every render shares (kernels.ts);
// - a set of features (prepare.ts): the pipelines compiled for it, whatever the scene and the render (kernels.ts);
// - a scene: its buffers and textures (scene.ts), whatever the camera, the options and the size of the image; one is
//   held at a time, made ready off this thread (preparing.ts);
// - a render in progress (Render): the eye's paths and the image (pool.ts), the light's kernel's part (light.ts) and
//   the cache of light's (cache.ts), and how far it is; made anew when the scene, the camera or an option other than
//   the samples changes.
// The renderer itself is the order in which these work for a sample, and what goes in and out of a render.
import { put } from '../layout.ts';
import { FEATURE_AIMS, FEATURE_CAUSTIC_LAMPS, FEATURE_CAUSTICS } from '../prepare.ts';
import { makeReady } from '../preparing.ts';
import type { Camera, RenderOptions, Scene } from '../scene.ts';
import { at } from '../vec.ts';
import { COPY_DST, keepBuffers, readBuffer, readRows, storageBuffer, UNIFORM } from './buffers.ts';
import { CacheWork, chooses, CHOSEN_AT, nextMerge, type CacheChoice, type CacheSaved } from './cache.ts';
import { builtFor, Kernels, paramsBlock, type Built } from './kernels.ts';
import { chooseLight, gatherStart, halfMean, judgedAt, judgedLight, judgedRows, LIGHT_CHOSEN_AT, LIGHT_HALF, LightWork, type LightChoice, type LightSaved } from './light.ts';
import { Pace, Pool, type Schedule } from './pool.ts';
import { moveScene, uploadScene, type GpuScene } from './scene.ts';
import { LOOK, MEAN, PRESENT, SHOWN, SIZE, TONES } from './wgsl/present.ts';
import { KEPT_HEADER_BYTES, PARAMS, PATH_BYTES, PATH_HEADER_BYTES, RENDER } from './wgsl/storage.ts';

export type { Schedule };

/** The most samples a pixel takes: its sum is a 32-bit float, and past this the last samples would be rounded away */
export const MAX_SAMPLES = 65536;

/** A render stopped part-way: everything needed to take it up again, on this device or another */
export interface Checkpoint {
  accum: Float32Array;
  paths: Uint8Array;
  /** The samples every pixel has, and those the step in progress goes to (none: no step is in progress) */
  reached: number;
  step?: number;
  /** The light's kernel's sums and the rounds they hold, where it works, and the last stretch's photons */
  light?: LightSaved;
  /** The cache of light's cells and the samples every pixel had when they last took in, where the render has it */
  cache?: CacheSaved;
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
 * A render in progress: what it renders, its parts and how far it is. What they are made from:
 * - the size of the image and of the pool of paths: the parts' buffers, empty in a new render or as a checkpoint has
 *   them;
 * - what it is built with (kernels.ts builtFor): whether it has light and cache, and the pipelines;
 * - the camera: the key, whether it is built with the lens, and the radius of the light's first stretch. The rest
 *   of the camera is in the uniform block, made for each call of render;
 * - the samples done: reached, step, choice, caustics, judged, and in the parts cache.merged and light.rounds.
 */
interface Render {
  /** What it renders: the scene, and the camera and the options but for the samples */
  scene: GpuScene;
  key: string;
  /** The eye's paths and the image */
  pool: Pool;
  /** What the kernels are built with: without the cache of light once the render went on without it */
  built: Built;
  /** Where the render is built with them; no cache of light either once a render that chooses ('auto') went on without it */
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
}

export class Renderer {
  readonly device: GPUDevice;

  // For the device and each set of features: the kernels
  private readonly kernels: Kernels;
  // The canvas the image is shown on (present), where the renderer was made with one
  private canvas: { context: GPUCanvasContext; pipeline: GPURenderPipeline; format: GPUTextureFormat; shown?: GPURenderPipeline } | null = null;
  // What puts the image so far into a buffer (light), once asked for
  private mean: GPUComputePipeline | null = null;
  private lit: GPUBuffer | null = null;
  // The cache of light's cells that go on from render to render (RenderOptions.cache 'live'), once there are
  private cells: GPUBuffer | null = null;

  // The scene on the device: the last one given, and whose it is (not held here: a page may let go of its scene)
  private held: GpuScene | null = null;
  private shown: WeakRef<Scene> | null = null;

  // The render in progress, until another begins
  private current: Render | null = null;

  // How the work was last found to fit the time budget, whatever the render
  private readonly pace = new Pace();

  private constructor(device: GPUDevice) {
    this.device = device;
    this.kernels = new Kernels(device);
  }

  /** A renderer on a device of its own; with a canvas it can show the image (present) */
  static async create(canvas?: OffscreenCanvas | HTMLCanvasElement): Promise<Renderer> {
    // (a browser without WebGPU has no navigator.gpu at all, and so has a page that is not served securely)
    const adapter = 'gpu' in navigator ? await navigator.gpu.requestAdapter() : null;
    if (!adapter) throw new Error('WebGPU is not available here');
    const { maxStorageBufferBindingSize, maxBufferSize } = adapter.limits;
    const device = await adapter.requestDevice({ requiredLimits: { maxStorageBufferBindingSize, maxBufferSize } });
    const renderer = new Renderer(device);
    // The shader of the plainest scene, so that what is wrong with the shader shows here
    await renderer.kernels.eye({ features: 0, render: 0, comparing: 0 });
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
      renderer.canvas = { context, pipeline, format };
    }
    return renderer;
  }

  destroy(): void {
    this.device.destroy();
  }

  /** What is on the device of a scene, where it is the one held */
  private uploaded(scene: Scene): GpuScene | undefined {
    return this.held && this.shown?.deref() === scene ? this.held : undefined;
  }

  /**
   * The scene on the device: made ready and uploaded where it is not the one held, in whose place it then is. One
   * that differs from the scene held only by where its things are, its lights or its materials (preparing.ts) is
   * written over that one.
   */
  private async upload(scene: Scene): Promise<GpuScene> {
    const known = this.uploaded(scene);
    if (known) return known;
    const shown = this.held ? this.shown?.deref() : undefined;
    const prepared = await makeReady(scene, this.held && shown ? { scene: shown, tables: this.held.placed } : undefined);
    if (!('triangles' in prepared)) {
      if (!this.held) throw new Error('A scene was made ready in part, and the rest is not held');
      moveScene(this.device, this.held, prepared);
      // No render of the scene as it was goes on
      if (this.current) this.release(this.current);
      this.current = null;
      this.shown = new WeakRef(scene);
      return this.held;
    }
    this.held?.destroy();
    this.held = null;
    this.held = await uploadScene(this.device, prepared);
    this.shown = new WeakRef(scene);
    return this.held;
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
    if (!this.current || this.current.key !== key || this.current.scene !== this.uploaded(scene) || from) {
      // No render is in progress while the new one begins: none either where it cannot
      if (this.current) this.release(this.current);
      this.current = null;
      this.current = await this.begin(await this.upload(scene), key, camera, options, schedule, from);
    }
    const current = this.current;
    const { pool } = current;
    const block = paramsBlock(current.scene, camera, options);
    const words = new Uint32Array(block);
    // Cells that go on from render to render take in after every sample: a frame has few
    const live = options.cache === 'live';

    const result: RenderResult = { done: false, passes: 0, dispatches: 0, dropped: pool.dropped, cutoff: pool.cutoff, ...(current.choice ? { cache: current.choice } : {}), ...(current.caustics ? { caustics: current.caustics } : {}) };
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
      // A stretch of the light's rounds goes before the samples with their numbers
      if (light) result.dispatches += await light.before(current.step === null && current.reached >= light.rounds, pool, block, schedule.slicePaths ?? this.pace.slicePaths);
      if (current.step === null) {
        pool.beginStep();
        current.step = Math.min(options.samples, light?.rounds ?? Infinity, current.cache ? (live ? current.reached + 1 : nextMerge(current.cache.merged)) : Infinity, choosing() ? judgedAt(current.reached) : Infinity);
      }
      words[PARAMS.samples] = current.step;
      if (!(await pool.step(current.step - current.reached, block, schedule, this.pace, result))) return result;
      current.reached = current.step;
      current.step = null;
      const { cache } = current;
      if (cache && (live || current.reached === nextMerge(cache.merged))) {
        cache.takeIn(pool, current.reached);
        if (chooses(options.cache) && current.reached === CHOSEN_AT) result.cache = await this.chooseCache(current, cache);
      }
    }
    result.done = true;
    return result;
  }

  /** A new render: its parts, empty or as the checkpoint has them, and the kernels for its features */
  private async begin(scene: GpuScene, key: string, camera: Camera, options: RenderOptions, schedule: Schedule, from?: Checkpoint): Promise<Render> {
    const { kernels } = this;
    const wanted = builtFor(scene.features, camera, options);
    // A render taken up has the cache of light where the one that was stopped still had it
    const built = { ...wanted, render: wanted.render & ~(from && !from.cache ? RENDER.cache : 0) };
    const pool = new Pool(kernels, scene, options.width, options.height, schedule, from);
    try {
      const pipelines = await kernels.eye(built);
      // There where the render is built with the cache of light
      const { merge } = pipelines;
      // The kernels without the cache are compiled meanwhile: there when the render chooses against it
      if (merge && chooses(options.cache) && !from?.choice) void kernels.eye({ ...built, render: built.render & ~RENDER.cache });
      // A render taken up has the light's kernel where the one that was stopped still had it
      const light = (built.features & FEATURE_CAUSTICS) !== 0 && from?.caustics?.kept !== false ? await LightWork.begin(kernels, options, built, gatherStart(scene.links, camera, options), from?.light) : null;
      const live = (built.render & RENDER.live) !== 0;
      if (live) this.cells = CacheWork.kept(this.device, pool.size, this.cells);
      const cache = merge ? new CacheWork(this.device, pool.size, merge, from?.cache, live && this.cells ? this.cells : undefined) : null;
      pool.bind(pipelines, light?.photons, cache?.cells);
      return { scene, key, pool, built, light, cache, reached: from?.reached ?? 0, step: from?.step ?? null, choice: from?.choice ?? null, caustics: from?.caustics ?? null, judged: from?.judged ?? null };
    } catch (error) {
      pool.release();
      throw error;
    }
  }

  /** Frees a render's buffers */
  private release(render: Render): void {
    render.pool.release();
    render.cache?.release();
    render.light?.release();
  }

  /**
   * A render that chooses ('auto') does so once it has the samples the cache of light is judged over, and goes on
   * without the cache where that does not pay: with the kernels that have none of its code and without its cells
   * (the paths are all at a sample's start). What it chose.
   */
  private async chooseCache(current: Render, cache: CacheWork): Promise<CacheChoice> {
    const choice = await cache.choose(current.pool.pixels);
    current.choice = choice;
    if (!choice.kept) {
      current.built = { ...current.built, render: current.built.render & ~RENDER.cache };
      current.pool.bind(await this.kernels.eye(current.built), current.light?.photons);
      cache.release();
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
    const accum = new Float32Array(await readRows(this.device, current.pool.accum, options.width * 16, rows));
    if (!light) return judgedLight(accum);
    return judgedLight(accum, await light.rows(options.width, rows), light.unit * current.reached);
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
    const { pool } = current;
    const words = new Uint32Array(block);
    const image = await this.judged(current, options, light);
    const putBack = keepBuffers(device, [
      { buffer: pool.accum, size: pool.accum.size },
      { buffer: pool.paths, size: KEPT_HEADER_BYTES },
      ...(current.cache ? [{ buffer: current.cache.cells, size: current.cache.cells.size }] : [])
    ]);
    const empty = device.createCommandEncoder();
    empty.clearBuffer(pool.accum);
    device.queue.submit([empty.finish()]);
    const { dropped, cutoff } = pool;
    const uncut: Schedule = { ...schedule };
    delete uncut.maxPasses;
    words[PARAMS.alone] = 1;
    // Half of the trial: the judged rows after its samples
    const trial = async (samples: number): Promise<Float32Array> => {
      pool.beginStep();
      words[PARAMS.samples] = samples;
      await pool.step(LIGHT_HALF, block, uncut, this.pace, result);
      return this.judged(current, options);
    };
    const half = await trial(LIGHT_HALF);
    const whole = await trial(LIGHT_CHOSEN_AT);
    putBack();
    pool.dropped = result.dropped = dropped;
    pool.cutoff = result.cutoff = cutoff;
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
    const { pool } = current;
    const image = new Float32Array(await readBuffer(device, pool.accum));
    await light.addTo(image, light.unit * current.reached);
    device.queue.writeBuffer(pool.accum, 0, image);
    light.release();
    current.light = null;
    pool.bind(await this.kernels.eye(current.built), undefined, current.cache?.cells);
  }

  // ---- The guides, and the image out ----

  /**
   * What a denoiser is given beside the image (wgsl/guides.ts): r, g, b, 1 for each pixel of the first surface's
   * colour, then of its normal, each the mean of `samples` rays through the pixel. The same bits every time for the
   * same scene, camera, options and samples.
   */
  async guides(scene: Scene, camera: Camera, options: RenderOptions, samples = 16): Promise<{ albedo: Float32Array; normal: Float32Array }> {
    const out = await this.guidesBoth(scene, camera, options, samples);
    const both = new Float32Array(await readBuffer(this.device, out));
    out.destroy();
    const pixels = options.width * options.height;
    return { albedo: both.slice(0, pixels * 4), normal: both.slice(pixels * 4, pixels * 8) };
  }

  /** The same, left on the device: the colours and the normals, each a buffer of the caller's to destroy */
  async guidesOn(scene: Scene, camera: Camera, options: RenderOptions, samples = 16): Promise<{ albedo: GPUBuffer; normal: GPUBuffer }> {
    const { device } = this;
    const both = await this.guidesBoth(scene, camera, options, samples);
    const bytes = options.width * options.height * 16;
    const [albedo, normal] = [storageBuffer(device, 'the first colours', bytes), storageBuffer(device, 'the first normals', bytes)];
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(both, 0, albedo, 0, bytes);
    encoder.copyBufferToBuffer(both, bytes, normal, 0, bytes);
    device.queue.submit([encoder.finish()]);
    both.destroy();
    return { albedo, normal };
  }

  /**
   * As guidesOn, a part at a time: `more` takes the next share of the pixels and says whether all are done; the
   * guides are there then, once. `drop` lets go of a work that is not taken to its end.
   */
  async guidesIn(scene: Scene, camera: Camera, options: RenderOptions, samples = 16): Promise<{ more(share: number): Promise<boolean>; guides(): { albedo: GPUBuffer; normal: GPUBuffer }; drop(): void }> {
    const { device } = this;
    const work = await this.guidesWork(scene, camera, options, samples);
    const bytes = options.width * options.height * 16;
    return {
      more: (share) => work.more(share),
      guides: () => {
        const [albedo, normal] = [storageBuffer(device, 'the first colours', bytes), storageBuffer(device, 'the first normals', bytes)];
        const encoder = device.createCommandEncoder();
        encoder.copyBufferToBuffer(work.both, 0, albedo, 0, bytes);
        encoder.copyBufferToBuffer(work.both, bytes, normal, 0, bytes);
        device.queue.submit([encoder.finish()]);
        work.end();
        work.both.destroy();
        return { albedo, normal };
      },
      drop: () => {
        work.end();
        work.both.destroy();
      }
    };
  }

  /** The guides in one buffer, the colours and then the normals: the caller's to destroy */
  private async guidesBoth(scene: Scene, camera: Camera, options: RenderOptions, samples: number): Promise<GPUBuffer> {
    const work = await this.guidesWork(scene, camera, options, samples);
    await work.more(1);
    work.end();
    return work.both;
  }

  /** The guides' buffer (guidesBoth) and what fills it, a share of the pixels at a call; `end` once no more is asked */
  private async guidesWork(scene: Scene, camera: Camera, options: RenderOptions, samples: number): Promise<{ both: GPUBuffer; more(share: number): Promise<boolean>; end(): void }> {
    const { device, kernels } = this;
    const pixels = options.width * options.height;
    const uploaded = await this.upload(scene);
    const built = builtFor(uploaded.features, camera, options);
    // (the first surface has nothing of the light's kernel's nor of the cache of light's: one kernel with or without them)
    const pipeline = await kernels.guides({ ...built, features: built.features & ~(FEATURE_CAUSTICS | FEATURE_CAUSTIC_LAMPS | FEATURE_AIMS), render: built.render & ~(RENDER.cache | RENDER.live | RENDER.twice) });
    const both = storageBuffer(device, 'the guides', pixels * 32);
    // The layout's path buffer: the guides keep no paths, only its counters
    const paths = storageBuffer(device, 'the counters', PATH_HEADER_BYTES + PATH_BYTES);
    const bindings = kernels.sceneBindings(uploaded, paths, both);
    const block = paramsBlock(uploaded, camera, { ...options, samples });
    let next = 0;
    return {
      both,
      more: async (share) => {
        const count = Math.min(pixels - next, Math.max(Math.ceil(pixels * share), 1));
        await kernels.inSlices(pipeline, [bindings], block, count, this.pace.slicePaths, next);
        next += count;
        return next >= pixels;
      },
      end: () => paths.destroy()
    };
  }

  /**
   * Which point of which surface each pixel shows (wgsl/surfaces.ts), by which a film's frames are matched: a buffer
   * of one vec4f a pixel, the caller's to destroy. The same bits every time for the same scene, camera and options.
   */
  async surfaces(scene: Scene, camera: Camera, options: RenderOptions): Promise<GPUBuffer> {
    const { device, kernels } = this;
    const pixels = options.width * options.height;
    const uploaded = await this.upload(scene);
    const built = builtFor(uploaded.features, camera, options);
    const pipeline = await kernels.surfaces({ ...built, features: built.features & ~(FEATURE_CAUSTICS | FEATURE_CAUSTIC_LAMPS), render: built.render & ~(RENDER.cache | RENDER.live | RENDER.lens | RENDER.twice) });
    const out = storageBuffer(device, 'the surfaces', pixels * 16);
    const paths = storageBuffer(device, 'the counters', PATH_HEADER_BYTES + PATH_BYTES);
    await kernels.inSlices(pipeline, [kernels.sceneBindings(uploaded, paths, out), kernels.restBindings(uploaded)], paramsBlock(uploaded, camera, options), pixels, this.pace.slicePaths);
    paths.destroy();
    return out;
  }

  /** The image so far: r, g, b, 1 for each pixel, rows from the top, the mean of the samples done (linear) */
  async read(): Promise<Float32Array> {
    const { device, current } = this;
    if (!current) throw new Error('Nothing has been rendered');
    const image = new Float32Array(await readBuffer(device, current.pool.accum)).subarray(0, current.pool.pixels * 4);
    for (let i = 0; i < image.length; i += 4) {
      const n = Math.max(at(image, i + 3), 1);
      image[i] = at(image, i) / n;
      image[i + 1] = at(image, i + 1) / n;
      image[i + 2] = at(image, i + 2) / n;
      image[i + 3] = 1;
    }
    const { light } = current;
    if (light && light.rounds > 0) await light.addTo(image, light.unit);
    return image;
  }

  /**
   * The image so far, as read gives it, in a buffer on the device (r, g, b, 1 for each pixel): the renderer's own,
   * written anew by the next call
   */
  light(width: number, height: number): GPUBuffer {
    const { device, current } = this;
    if (!current) throw new Error('Nothing has been rendered');
    if (this.lit?.size !== width * height * 16) {
      this.lit?.destroy();
      this.lit = storageBuffer(device, 'the image so far', width * height * 16);
    }
    const into = this.lit;
    this.mean ??= device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: MEAN }), entryPoint: 'mean' } });
    const { light, pool } = current;
    const size = device.createBuffer({ size: 16, usage: UNIFORM | COPY_DST });
    const block = new ArrayBuffer(16);
    put(new Uint32Array(block), 0, SIZE, { width, height });
    new Float32Array(block)[SIZE.perUnit] = light && light.rounds > 0 ? light.unit : 0;
    device.queue.writeBuffer(size, 0, block);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.mean);
    const buffers = [size, pool.accum, light?.sums ?? pool.accum, into];
    pass.setBindGroup(0, device.createBindGroup({ layout: this.mean.getBindGroupLayout(0), entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) }));
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
    pass.end();
    device.queue.submit([encoder.finish()]);
    size.destroy();
    return into;
  }

  /**
   * Shows a picture held on the device (r, g, b, 1 for each pixel, linear) on the canvas the renderer was made with,
   * whatever the canvas's size: its light times `exposure`, tone mapped where asked (Khronos PBR Neutral, or `tone`
   * in its place), as sRGB
   */
  show(picture: GPUBuffer, width: number, height: number, look: { exposure: number; neutral: boolean; tone?: 'agx' | 'aces' }): void {
    const { device, canvas } = this;
    if (!canvas) throw new Error('show needs a canvas');
    if (!canvas.shown) {
      const module = device.createShaderModule({ code: SHOWN });
      canvas.shown = device.createRenderPipeline({ layout: 'auto', vertex: { module, entryPoint: 'corner' }, fragment: { module, entryPoint: 'show', targets: [{ format: canvas.format }] } });
    }
    const block = new ArrayBuffer(16);
    put(new Uint32Array(block), 0, LOOK, { width, height, tone: look.tone ? TONES[look.tone] : look.neutral ? TONES.neutral : TONES.none });
    new Float32Array(block)[LOOK.exposure] = look.exposure;
    const uniform = device.createBuffer({ size: 16, usage: UNIFORM | COPY_DST });
    device.queue.writeBuffer(uniform, 0, block);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: canvas.context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }] });
    pass.setPipeline(canvas.shown);
    pass.setBindGroup(0, device.createBindGroup({ layout: canvas.shown.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uniform } }, { binding: 1, resource: { buffer: picture } }] }));
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
    uniform.destroy();
  }

  /** The render as it stands, to take up again with render(…, from) */
  async checkpoint(): Promise<Checkpoint> {
    const { current } = this;
    if (!current) throw new Error('Nothing has been rendered');
    const { light, cache, choice } = current;
    return {
      ...(await current.pool.save()),
      reached: current.reached,
      ...(current.step === null ? {} : { step: current.step }),
      ...(light ? { light: await light.save() } : {}),
      ...(cache ? { cache: await cache.save() } : {}),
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
    const { accum } = current.pool;
    const size = device.createBuffer({ size: 16, usage: UNIFORM | COPY_DST });
    const block = new ArrayBuffer(16);
    put(new Uint32Array(block), 0, SIZE, { width, height });
    new Float32Array(block)[SIZE.perUnit] = light && light.rounds > 0 ? light.unit : 0;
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
          { binding: 1, resource: { buffer: accum } },
          // Without the light's kernel the sums are not read: any buffer stands in
          { binding: 2, resource: { buffer: light?.sums ?? accum } }
        ]
      })
    );
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
    size.destroy();
  }
}
