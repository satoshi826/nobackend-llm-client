// The GPU renderer (WebGPU compute). It works in a page and in a dedicated worker, with or without a canvas, and
// asks the device for nothing beyond the limits every WebGPU device has.
//
// The image depends only on (scene, camera, options): not on the tile, the slice, the segments or the time budget of
// the schedule, nor on where a render was stopped and taken up again. Within one device, browser version and build
// of this code it is the same bits every time.
import { ALL_FEATURES, FEATURE_CAUSTICS, prepareScene, type PreparedScene } from '../prepare.ts';
import { cameraBasis, type Camera, type RenderOptions, type Scene } from '../scene.ts';
import { at } from '../vec.ts';
import { FUNCTIONS, GUIDES, KERNEL, LIGHT, PARAMS_BYTES, PATH_BYTES, PATH_HEADER_BYTES, PRESENT } from './shader.ts';

/** The most samples a pixel takes: its sum is a 32-bit float, and past this the last samples would be rounded away */
export const MAX_SAMPLES = 65536;

// Measured on the Cornell box at 1280×720 (scripts/pathtracer/measure.ts schedule): one segment a dispatch keeps
// every invocation doing the same work and is the fastest; asking whether a tile is finished costs a read-back, so
// it is asked every few passes
const DEFAULT_SEGMENTS = 1;
const DEFAULT_CHECK_EVERY = 8;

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
}

/** A render stopped part-way: everything needed to take it up again, on this device or another */
export interface Checkpoint {
  accum: Float32Array;
  paths: Uint8Array;
  tile: number;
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
  words[15] = options.maxBounces;
  words.set([options.rrStart, options.seed, options.frame, options.surface === 'mitsuba' ? 1 : 0], 16);
  words[24] = segments;
  words[25] = options.sampler === 'independent' ? 1 : 0;
  return block;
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
  private splatLayout: GPUBindGroupLayout | null = null;
  private readonly lightPipelines = new Map<string, Promise<GPUComputePipeline>>();
  private readonly params: GPUBuffer;
  private readonly counters: GPUBuffer;
  private readonly scenes = new WeakMap<Scene, GpuScene>();
  private context: GPUCanvasContext | null = null;
  private presentPipeline: GPURenderPipeline | null = null;
  // The render in progress: what it renders, its buffers and how far it is
  private current: { key: string; scene: Scene; pixels: number; tilePixels: number; accum: GPUBuffer; paths: GPUBuffer; bindings: GPUBindGroup; pipeline: GPUComputePipeline; tile: number; samples: number } | null = null;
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
        layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
        compute: { module: this.module, entryPoint: 'main', constants: { FEATURES: features } }
      });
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
    const { device } = this;
    if (options.samples > MAX_SAMPLES) throw new Error(`At most ${MAX_SAMPLES} samples for a pixel`);
    const pixels = options.width * options.height;
    const key = JSON.stringify([camera, { ...options, samples: 0 }]);
    if (!this.current || this.current.key !== key || this.current.scene !== scene || from) {
      this.current?.accum.destroy();
      this.current?.paths.destroy();
      const limit = Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize);
      const tilePixels = Math.max(1, Math.min(pixels, schedule.tilePixels ?? pixels, Math.floor((limit - PATH_HEADER_BYTES) / PATH_BYTES)));
      const accum = this.storage('the image', pixels * 16, from?.accum);
      const paths = this.storage('the paths', PATH_HEADER_BYTES + tilePixels * PATH_BYTES, from?.paths);
      if (from && from.paths.byteLength !== PATH_HEADER_BYTES + tilePixels * PATH_BYTES) throw new Error('The checkpoint was made with another tile size');
      const bindings = device.createBindGroup({
        layout: this.layout,
        entries: [...[this.params, ...this.upload(scene).buffers, paths, accum].map((buffer, binding) => ({ binding, resource: { buffer } })), { binding: 7, resource: this.upload(scene).textures }]
      });
      const pipeline = await this.pipeline(this.features(scene, options));
      this.current = { key, scene, pixels, tilePixels, accum, paths, bindings, pipeline, tile: from?.tile ?? 0, samples: options.samples };
    }
    const current = this.current;
    // More samples than the render was going for: every tile has work again
    if (current.samples !== options.samples) current.tile = 0;
    current.samples = options.samples;

    const block = paramsBlock(camera, options, schedule.segments ?? DEFAULT_SEGMENTS);
    const words = new Uint32Array(block);

    const result: RenderResult = { done: false, passes: 0, dispatches: 0, dropped: 0, cutoff: 0 };
    const budget = schedule.budgetMs ?? 30;
    for (; current.tile * current.tilePixels < pixels; current.tile++) {
      const tileStart = current.tile * current.tilePixels;
      const tileCount = Math.min(current.tilePixels, pixels - tileStart);
      for (;;) {
        if (schedule.maxPasses !== undefined && result.passes >= schedule.maxPasses) return result;
        // The count of pixels with work left starts each pass at zero; the other counters keep adding up
        device.queue.writeBuffer(current.paths, 0, new Uint32Array(1));
        for (let sliceStart = 0; sliceStart < tileCount; ) {
          const sliceCount = Math.min(schedule.slicePixels ?? this.slicePixels, tileCount - sliceStart);
          words.set([tileStart, tileCount, sliceStart, sliceCount], 20);
          device.queue.writeBuffer(this.params, 0, block);
          const encoder = device.createCommandEncoder();
          const pass = encoder.beginComputePass();
          pass.setPipeline(current.pipeline);
          pass.setBindGroup(0, current.bindings);
          pass.dispatchWorkgroups(Math.ceil(sliceCount / 64));
          pass.end();
          // Keep each dispatch near the budget: long ones stall the page and can lose the device. A dispatch is
          // timed alone, after the ones before it are done; once a dispatch covers the whole tile, one in eight is
          const timed = schedule.slicePixels === undefined && (sliceCount < tileCount || result.dispatches % 8 === 0);
          if (timed) await device.queue.onSubmittedWorkDone();
          const start = performance.now();
          device.queue.submit([encoder.finish()]);
          result.dispatches++;
          sliceStart += sliceCount;
          if (timed) {
            await device.queue.onSubmittedWorkDone();
            const took = Math.max(performance.now() - start, 0.5);
            if (sliceCount === this.slicePixels || sliceCount === tileCount) this.slicePixels = Math.max(4096, Math.min(64 * 65535, Math.round((sliceCount * Math.min(4, Math.max(0.25, budget / took))) / 64) * 64));
          }
        }
        result.passes++;
        if (result.passes % (schedule.checkEvery ?? DEFAULT_CHECK_EVERY) !== 0 && result.passes !== schedule.maxPasses) continue;
        const counters = await this.readCounters(current.paths);
        result.dropped = at(counters, 1);
        result.cutoff = at(counters, 2);
        if (at(counters, 0) === 0) break;
      }
    }
    result.done = true;
    return result;
  }

  /**
   * What a denoiser is given beside the image (shader.ts GUIDES): r, g, b, 1 for each pixel of the first surface's
   * colour, then of its normal, each the mean of `samples` rays through the pixel. The same bits every time for the
   * same scene, camera, options and samples.
   */
  async guides(scene: Scene, camera: Camera, options: RenderOptions, samples = 16): Promise<{ albedo: Float32Array; normal: Float32Array }> {
    const { device } = this;
    const pixels = options.width * options.height;
    const features = this.features(scene, options) & ~FEATURE_CAUSTICS;
    let made = this.guidePipelines.get(features);
    if (!made) {
      this.guideModule ??= device.createShaderModule({ code: FUNCTIONS + GUIDES });
      made = device.createComputePipelineAsync({
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
        compute: { module: this.guideModule, entryPoint: 'guides', constants: { FEATURES: features } }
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
      pass.dispatchWorkgroups(Math.ceil(sliceCount / 64));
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

  /** The features a render's shader is built with: the scene's, and what the options ask for */
  private features(scene: Scene, options: RenderOptions): number {
    return (options.features === 'all' ? ALL_FEATURES : this.upload(scene).prepared.features) | (options.caustics ? FEATURE_CAUSTICS : 0);
  }

  /**
   * The light a render with options.caustics leaves to the light's kernel (shader.ts LIGHT): r, g, b, 1 for each
   * pixel, to add to that render's image. `passes` times `paths` paths leave the lamps. The same bits every time.
   */
  async caustics(scene: Scene, camera: Camera, options: RenderOptions, passes: number, paths: number): Promise<Float32Array> {
    const { device } = this;
    const pixels = options.width * options.height;
    const features = this.features(scene, { ...options, caustics: true });
    this.lightModule ??= device.createShaderModule({ code: FUNCTIONS + LIGHT });
    const splatLayout = (this.splatLayout ??= device.createBindGroupLayout({ entries: [{ binding: 0, visibility: COMPUTE, buffer: { type: 'storage' } }] }));
    const pipeline = (entryPoint: string): Promise<GPUComputePipeline> => {
      const key = `${entryPoint} ${features}`;
      let made = this.lightPipelines.get(key);
      if (!made) {
        made = device.createComputePipelineAsync({
          layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout, splatLayout] }),
          compute: { module: this.lightModule ?? device.createShaderModule({ code: FUNCTIONS + LIGHT }), entryPoint, constants: { FEATURES: features } }
        });
        this.lightPipelines.set(key, made);
      }
      return made;
    };
    const [light, settle] = [await pipeline('light'), await pipeline('settle')];
    const out = this.storage("the light's image", pixels * 16);
    const splats = this.storage('the sums', pixels * 16);
    const counters = this.storage('the counters', PATH_HEADER_BYTES + PATH_BYTES);
    const bindings = device.createBindGroup({
      layout: this.layout,
      entries: [...[this.params, ...this.upload(scene).buffers, counters, out].map((buffer, binding) => ({ binding, resource: { buffer } })), { binding: 7, resource: this.upload(scene).textures }]
    });
    const splatBindings = device.createBindGroup({ layout: splatLayout, entries: [{ binding: 0, resource: { buffer: splats } }] });
    const block = paramsBlock(camera, options, 1);
    const words = new Uint32Array(block);
    const run = async (which: GPUComputePipeline, pass: number, count: number): Promise<void> => {
      for (let sliceStart = 0; sliceStart < count; ) {
        const sliceCount = Math.min(this.slicePixels, count - sliceStart);
        words.set([pass, count, sliceStart, sliceCount], 20);
        device.queue.writeBuffer(this.params, 0, block);
        const encoder = device.createCommandEncoder();
        const compute = encoder.beginComputePass();
        compute.setPipeline(which);
        compute.setBindGroup(0, bindings);
        compute.setBindGroup(1, splatBindings);
        compute.dispatchWorkgroups(Math.ceil(sliceCount / 64));
        compute.end();
        device.queue.submit([encoder.finish()]);
        sliceStart += sliceCount;
        await device.queue.onSubmittedWorkDone();
      }
    };
    for (let pass = 0; pass < passes; pass++) {
      await run(light, pass, paths);
      await run(settle, pass, pixels);
    }
    const image = new Float32Array(await this.readBuffer(out));
    for (const buffer of [out, splats, counters]) buffer.destroy();
    const scale = pixels / (passes * paths);
    for (let i = 0; i < image.length; i += 4) {
      image[i] = at(image, i) * scale;
      image[i + 1] = at(image, i + 1) * scale;
      image[i + 2] = at(image, i + 2) * scale;
      image[i + 3] = 1;
    }
    return image;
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
    return image;
  }

  /** The render as it stands, to take up again with render(…, from) */
  async checkpoint(): Promise<Checkpoint> {
    if (!this.current) throw new Error('Nothing has been rendered');
    return { accum: new Float32Array(await this.readBuffer(this.current.accum)), paths: new Uint8Array(await this.readBuffer(this.current.paths)), tile: this.current.tile };
  }

  /** Shows the image so far on the canvas the renderer was made with (sRGB, no tone mapping) */
  present(width: number, height: number): void {
    if (!this.current || !this.context || !this.presentPipeline) throw new Error('present needs a canvas and a render');
    const size = this.device.createBuffer({ size: 8, usage: UNIFORM | COPY_DST });
    this.device.queue.writeBuffer(size, 0, new Uint32Array([width, height]));
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: this.context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }] });
    pass.setPipeline(this.presentPipeline);
    pass.setBindGroup(
      0,
      this.device.createBindGroup({
        layout: this.presentPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: size } },
          { binding: 1, resource: { buffer: this.current.accum } }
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
