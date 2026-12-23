// A film's frames put together on the device (wgsl/frames.ts has the kernels): each frame is kept as its surfaces
// and its light, and a frame's light is joined with that of the frames around it where they show the same points
// of the same surfaces in the same light.
import { COPY_DST, readBuffer, storageBuffer, UNIFORM } from './buffers.ts';
import { BLOCK, BRING, FILM, FILM_BYTES, FIRST, JOIN, KEEP, LAST, LEVELS, MATCH, MEDIAN, MIDDLE, NEAR, REACH_MAX } from './wgsl/frames.ts';

/** A frame as it is kept on the device */
export interface KeptFrame {
  surfaces: GPUBuffer;
  light: GPUBuffer;
}

/**
 * How far a search's steps look, one after the other: the neighbours' answers come from 8 pixels away while the
 * search is coarse (an answer spreads over a surface in a few steps), then from the next pixel
 */
const STEPS = [8, 1, 8, 1, 1, 1];
/** A frame counts in full up to K1 times the noise from what the nearest frames agree on, not at all from K2 times */
const K1 = 1.25;
const K2 = 2.5;
/**
 * The least and the most the noise is taken to be, in steps of an 8-bit picture. The most: where light changes in
 * every row of frames (a lamp that flickers), what is taken for noise stays too small to carry the change over
 */
const LEAST = 0.6;
const MOST = 4;

/** The bytes the device holds for a film of that size and reach: the frames kept and what joining them works in */
export const filmBytes = (pixels: number, reach: number): number => pixels * ((2 * reach + 1) * 24 + 2 * reach * 8 + 8 + 2 * 16 + 16 + 16);

type Kernel = 'keep' | 'seek' | 'bring' | 'middleOf' | 'levelsOf' | 'medianOf' | 'join';
const SHADERS: Record<Kernel, string> = { keep: KEEP, seek: MATCH, bring: BRING, middleOf: MIDDLE, levelsOf: LEVELS, medianOf: MEDIAN, join: JOIN };

export class Frames {
  private readonly params: GPUBuffer;
  private readonly fresh: GPUBuffer;
  private readonly answers: [GPUBuffer, GPUBuffer];
  private readonly brought: GPUBuffer;
  private readonly middle: GPUBuffer;
  private readonly levels: GPUBuffer;
  private readonly joined: GPUBuffer;

  private readonly device: GPUDevice;
  private readonly width: number;
  private readonly height: number;
  /** The frames on each side a frame is joined with, at most */
  readonly reach: number;
  private readonly pipelines: Record<Kernel, GPUComputePipeline>;

  private constructor(device: GPUDevice, width: number, height: number, reach: number, pipelines: Record<Kernel, GPUComputePipeline>) {
    this.device = device;
    this.width = width;
    this.height = height;
    this.reach = reach;
    this.pipelines = pipelines;
    const pixels = width * height;
    const squares = Math.ceil(width / BLOCK) * Math.ceil(height / BLOCK);
    this.params = device.createBuffer({ size: FILM_BYTES, usage: UNIFORM | COPY_DST });
    this.fresh = storageBuffer(device, "a frame's light", pixels * 16);
    this.answers = [storageBuffer(device, 'the matches', pixels * 16), storageBuffer(device, 'the matches', pixels * 16)];
    this.brought = storageBuffer(device, 'the frames brought together', pixels * 8 * 2 * reach);
    this.middle = storageBuffer(device, "the frames' middle", pixels * 8);
    this.levels = storageBuffer(device, "the noise's levels", (squares + 1) * 4);
    this.joined = storageBuffer(device, 'the frame joined', pixels * 16);
  }

  static async create(device: GPUDevice, width: number, height: number, reach: number): Promise<Frames> {
    if (!(reach >= 1 && reach <= REACH_MAX)) throw new Error(`A film's frames are joined with 1 to ${REACH_MAX} on each side`);
    const made = (entryPoint: Kernel): Promise<GPUComputePipeline> => device.createComputePipelineAsync({ layout: 'auto', compute: { module: device.createShaderModule({ code: SHADERS[entryPoint] }), entryPoint } });
    const [keep, seek, bring, middleOf, levelsOf, medianOf, join] = await Promise.all([made('keep'), made('seek'), made('bring'), made('middleOf'), made('levelsOf'), made('medianOf'), made('join')]);
    const pipelines = { keep, seek, bring, middleOf, levelsOf, medianOf, join };
    return new Frames(device, width, height, reach, pipelines);
  }

  /** One kernel over the picture (or `over`: so many by so many), with the uniform block's fields as given */
  private run(kernel: Kernel, buffers: GPUBuffer[], fields: Partial<Record<keyof typeof FILM, number>> = {}, has = 0, over: [number, number, number] = [this.width, this.height, 8]): void {
    const { device } = this;
    const block = new ArrayBuffer(FILM_BYTES);
    const words = new Uint32Array(block);
    const floats = new Float32Array(block);
    words[FILM.width] = this.width;
    words[FILM.height] = this.height;
    words[FILM.step] = fields.step ?? 0;
    words[FILM.flags] = fields.flags ?? 0;
    words[FILM.layer] = fields.layer ?? 0;
    words[FILM.has] = has;
    floats[FILM.k1] = K1;
    floats[FILM.k2] = K2;
    floats[FILM.least] = LEAST;
    floats[FILM.most] = MOST;
    // The frames further away count for less, so that one that comes into reach changes little
    for (let k = 1; k <= this.reach; k++) floats[FILM.weights + k - 1] = Math.exp(-(k * k) / (2 * (this.reach / 2) ** 2));
    device.queue.writeBuffer(this.params, 0, block);
    const pipeline = this.pipelines[kernel];
    const entries = [this.params, ...buffers].map((buffer, binding) => ({ binding, resource: { buffer } }));
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries }));
    const [across, down, group] = over;
    pass.dispatchWorkgroups(Math.ceil(across / group), group === 8 ? Math.ceil(down / group) : 1);
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  /**
   * Keeps a frame: its surfaces (Renderer.surfaces: from here on this frame's, destroyed with it) and its light
   * (r, g, b, 1 for each pixel)
   */
  keep(surfaces: GPUBuffer, light: Float32Array): KeptFrame {
    const { device, width, height } = this;
    device.queue.writeBuffer(this.fresh, 0, light);
    const kept = { surfaces, light: storageBuffer(device, "a frame's light", width * height * 8) };
    this.run('keep', [this.fresh, kept.light]);
    return kept;
  }

  /** Lets a kept frame go */
  drop(frame: KeptFrame): void {
    frame.surfaces.destroy();
    frame.light.destroy();
  }

  /**
   * A frame's light joined with that of the frames before and after it (the nearest first; up to `reach` of each,
   * fewer at a film's ends): r, g, b and the frames that counted for each pixel
   */
  async join(frame: KeptFrame, before: KeptFrame[], after: KeptFrame[]): Promise<Float32Array> {
    const { device, answers } = this;
    let has = 0;
    for (const [side, others] of [before, after].entries()) {
      // A frame's search starts from the answers of the frame before it on that side
      let from = 0;
      for (const [k, other] of others.slice(0, this.reach).entries()) {
        for (const [i, step] of STEPS.entries()) {
          const flags = (k === 0 && i === 0 ? FIRST : 0) | (i === STEPS.length - 1 ? LAST : 0);
          const [a, b] = [answers[from], answers[1 - from]];
          if (!a || !b) throw new Error('unreachable');
          this.run('seek', [frame.surfaces, other.surfaces, a, b], { step, flags });
          from = 1 - from;
        }
        const found = answers[from];
        if (!found) throw new Error('unreachable');
        const layer = 2 * k + side;
        this.run('bring', [found, other.light, this.brought], { layer });
        has |= 1 << layer;
      }
      // (one at a time: many queued at once can lose the device)
      await device.queue.onSubmittedWorkDone();
    }
    const squares: [number, number, number] = [Math.ceil(this.width / BLOCK), Math.ceil(this.height / BLOCK), 8];
    this.run('middleOf', [frame.light, this.brought, this.middle], {}, has & ((1 << (2 * NEAR)) - 1));
    this.run('levelsOf', [frame.light, this.brought, this.levels], {}, has, squares);
    this.run('medianOf', [this.levels], {}, has, [squares[0] * squares[1], 1, 64]);
    this.run('join', [frame.light, this.brought, this.middle, this.levels, this.joined], {}, has);
    return new Float32Array(await readBuffer(device, this.joined));
  }

  destroy(): void {
    for (const buffer of [this.params, this.fresh, ...this.answers, this.brought, this.middle, this.levels, this.joined]) buffer.destroy();
  }
}
