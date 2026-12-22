// The kernels on a device: what is made once for the device (the layouts, the shaders, the uniform block) and once
// for each set of features (the pipelines), whatever the scene and the render.
import { put } from '../layout.ts';
import { ALL_FEATURES, FEATURE_CACHE, FEATURE_CAUSTIC_LAMPS, FEATURE_CAUSTICS, FEATURE_LENS } from '../prepare.ts';
import { cameraBasis, type Camera, type RenderOptions } from '../scene.ts';
import { COPY_DST, STORAGE, UNIFORM } from './buffers.ts';
import { lightPaths } from './light.ts';
import type { GpuScene } from './scene.ts';
import { CELL_BYTES } from './wgsl/cache.ts';
import { GUIDES } from './wgsl/guides.ts';
import { FUNCTIONS } from './wgsl/index.ts';
import { KERNEL } from './wgsl/kernels.ts';
import { LIGHT } from './wgsl/light.ts';
import { MAX_BOUNCES } from './wgsl/path.ts';
import { COMPARING, GROUP, PARAMS, PARAMS_BYTES } from './wgsl/storage.ts';

// GPUShaderStage, by its value in the specification (as in buffers.ts)
const COMPUTE = 0x4;

/** What a pipeline is built with: the features, and what a comparison has in place of the renderer's own (COMPARING) */
export interface Built {
  features: number;
  comparing: number;
}

/**
 * The eye's kernels compiled for a set of features: plan and the three, and where the features have the cache of
 * light, the one by which its cells take in (merge)
 */
export type EyePipelines = Record<'plan' | 'trace' | 'shade' | 'shadow', GPUComputePipeline> & { merge?: GPUComputePipeline };

/** What a render's kernels are built with: the scene's features, or what the options ask for in their place, and the camera's; and what the options compare with */
export function builtFor(own: number, camera: Camera, options: RenderOptions): Built {
  const caustics = FEATURE_CAUSTICS | FEATURE_CAUSTIC_LAMPS;
  const features = (options.features === 'all' ? ALL_FEATURES | (own & caustics) : own) | (options.cache === false ? 0 : FEATURE_CACHE) | ((camera.lensRadius ?? 0) > 0 ? FEATURE_LENS : 0);
  return {
    features: options.caustics === false ? features & ~caustics : features,
    comparing: (options.surface === 'mitsuba' ? COMPARING.mitsuba : 0) | (options.sampler === 'independent' ? COMPARING.independent : 0)
  };
}

/**
 * The uniform block for a camera and options, and where the scene's attributes start in its tables' buffer; the slice
 * is filled in for each dispatch
 */
export function paramsBlock(attributes: number, camera: Camera, options: RenderOptions): ArrayBuffer {
  const basis = cameraBasis(camera, options.width, options.height);
  const block = new ArrayBuffer(PARAMS_BYTES);
  put(new Float32Array(block), 0, PARAMS, { camPos: basis.position, camRight: basis.right, camUp: basis.up, camForward: basis.forward, lens: basis.lens, focus: basis.focus, lightPaths: lightPaths(options) / (options.width * options.height) });
  put(new Uint32Array(block), 0, PARAMS, {
    width: options.width, height: options.height, samples: options.samples, maxBounces: Math.min(options.maxBounces, MAX_BOUNCES),
    rrStart: options.rrStart, seed: options.seed, frame: options.frame, attributes
  });
  return block;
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

export class Kernels {
  readonly device: GPUDevice;

  // The layouts of what every kernel is bound to (group 0), and of the own bindings (group 1) of the eye's kernels
  // and of the light's kernel
  private readonly layout: GPUBindGroupLayout;
  private readonly workLayout: GPUBindGroupLayout;
  private readonly lightLayout: GPUBindGroupLayout;
  // The eye's kernels' shader; the guides' and the light's kernel's (caustics), made when first asked for
  private readonly module: GPUShaderModule;
  private guideModule: GPUShaderModule | null = null;
  private lightModule: GPUShaderModule | null = null;
  // The uniform block
  private readonly params: GPUBuffer;
  // Bound where a render has no photons, and where it has no cache of light
  private readonly noPhotons: GPUBuffer;
  private readonly noCache: GPUBuffer;

  // For each set of features (prepare.ts) scenes have used, and each comparison asked for: the pipelines, compiled
  // when first asked for. Their shader is without what a scene does not use.
  private readonly eyePipelines = new Map<number, Promise<EyePipelines>>();
  private readonly guidePipelines = new Map<number, Promise<GPUComputePipeline>>();
  private readonly lightPipelines = new Map<number, Promise<GPUComputePipeline>>();

  constructor(device: GPUDevice) {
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
    // The eye's kernels': what they leave for each other, the photons, the cache of light's cells
    this.workLayout = device.createBindGroupLayout({ entries: [storage(0, 'storage'), storage(2, 'read-only-storage'), storage(3, 'storage')] });
    // The light's kernel's: its sums, the paths of a round, and the buffer its photons go into
    this.lightLayout = device.createBindGroupLayout({ entries: [storage(0, 'storage'), { binding: 1, visibility: COMPUTE, buffer: { type: 'uniform' } }, storage(2, 'storage')] });
    this.noPhotons = device.createBuffer({ size: 16, usage: STORAGE });
    this.noCache = device.createBuffer({ size: CELL_BYTES, usage: STORAGE });
    this.params = device.createBuffer({ size: PARAMS_BYTES, usage: UNIFORM | COPY_DST });
  }

  // ---- For a set of features: the pipelines ----

  /** The eye's kernels built with that: the three and plan, and with the cache of light the one by which its cells take in */
  eye(built: Built): Promise<EyePipelines> {
    return once(this.eyePipelines, built, () => {
      const layout = this.device.createPipelineLayout({ bindGroupLayouts: [this.layout, this.workLayout] });
      const one = (entryPoint: string): Promise<GPUComputePipeline> => this.device.createComputePipelineAsync({ layout, compute: { module: this.module, entryPoint, constants: constants(built) } });
      const merge = (built.features & FEATURE_CACHE) !== 0 ? one('merge') : undefined;
      return Promise.all([one('plan'), one('trace'), one('shade'), one('shadow'), merge]).then(([plan, trace, shade, shadow, merge]) => ({ plan, trace, shade, shadow, ...(merge ? { merge } : {}) }));
    });
  }

  /** The guides' kernel built with that (wgsl/guides.ts) */
  guides(built: Built): Promise<GPUComputePipeline> {
    return once(this.guidePipelines, built, () => {
      const module = (this.guideModule ??= this.device.createShaderModule({ code: FUNCTIONS + GUIDES }));
      return this.device.createComputePipelineAsync({
        layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
        compute: { module, entryPoint: 'guides', constants: constants(built) }
      });
    });
  }

  /** The light's kernel built with that (wgsl/light.ts) */
  light(built: Built): Promise<GPUComputePipeline> {
    return once(this.lightPipelines, built, () => {
      const module = (this.lightModule ??= this.device.createShaderModule({ code: FUNCTIONS + LIGHT }));
      return this.device.createComputePipelineAsync({
        layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.layout, this.lightLayout] }),
        compute: { module, entryPoint: 'light', constants: constants(built) }
      });
    });
  }

  // ---- What a kernel is bound to ----

  /** What every kernel is bound to (group 0): the uniform block, the scene, the paths' buffer and what the kernel writes for each pixel */
  sceneBindings(scene: GpuScene, paths: GPUBuffer, out: GPUBuffer): GPUBindGroup {
    return this.device.createBindGroup({
      layout: this.layout,
      entries: [...[this.params, ...scene.buffers, paths, out].map((buffer, binding) => ({ binding, resource: { buffer } })), { binding: 6, resource: scene.textures }]
    });
  }

  /** The eye's kernels' own bindings (group 1): what they leave for each other, and the photons and the cache of light's cells where the render has them */
  workBindings(work: GPUBuffer, photons: GPUBuffer = this.noPhotons, cells: GPUBuffer = this.noCache): GPUBindGroup {
    return this.device.createBindGroup({
      layout: this.workLayout,
      entries: [
        { binding: 0, resource: { buffer: work } },
        { binding: 2, resource: { buffer: photons } },
        { binding: 3, resource: { buffer: cells } }
      ]
    });
  }

  /** The light's kernel's own bindings (group 1): its sums, the paths of a round, and the buffer its photons go into */
  lightBindings(sums: GPUBuffer, aim: GPUBuffer, photons: GPUBuffer): GPUBindGroup {
    return this.device.createBindGroup({ layout: this.lightLayout, entries: [sums, aim, photons].map((buffer, binding) => ({ binding, resource: { buffer } })) });
  }

  // ---- Work for a kernel ----

  /** The uniform block as the work given from here on reads it */
  setParams(block: ArrayBuffer): void {
    this.device.queue.writeBuffer(this.params, 0, block);
  }

  /**
   * One kernel over `count` paths or pixels, a slice to a dispatch: the dispatches it took. One at a time: many
   * queued at once can lose the device.
   */
  async inSlices(pipeline: GPUComputePipeline, groups: GPUBindGroup[], block: ArrayBuffer, count: number, slice: number): Promise<number> {
    const { device } = this;
    const words = new Uint32Array(block);
    let dispatches = 0;
    for (let sliceStart = 0; sliceStart < count; sliceStart += slice) {
      const sliceCount = Math.min(slice, count - sliceStart);
      put(words, 0, PARAMS, { sliceStart, sliceCount });
      this.setParams(block);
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
}
