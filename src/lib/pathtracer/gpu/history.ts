// What a live picture keeps of the frames before on the device (wgsl/history.ts has the kernel): the light so far
// at each pixel and which point of which surface the pixel showed. A new frame's light is joined with it wherever
// the frame shows the same points (found as a film's frames find each other's: wgsl/frames.ts).
import { put } from '../layout.ts';
import { COPY_DST, storageBuffer, UNIFORM } from './buffers.ts';
import { FILM, FILM_BYTES, FIRST, LAST, MATCH } from './wgsl/frames.ts';
import { CARRIED, CARRY, CARRY_BYTES, LIFT, LIFT_BYTES, LIFTED, SHRUNK } from './wgsl/history.ts';

/** How far a search's steps look, one after the other (frames.ts) */
const STEPS = [8, 1, 8, 1, 1, 1];

export class History {
  private readonly device: GPUDevice;
  private readonly width: number;
  private readonly height: number;
  private readonly seek: GPUComputePipeline;
  private readonly carried: GPUComputePipeline;
  private readonly lifted: GPUComputePipeline;
  private readonly claim: GPUComputePipeline;
  private readonly shrunk: GPUComputePipeline;
  // The first colours and normals shrink leaves
  private readonly colours: GPUBuffer;
  private readonly normals: GPUBuffer;
  private readonly owners: GPUBuffer;
  private readonly film: GPUBuffer;
  private readonly carry: GPUBuffer;
  private readonly lifting: GPUBuffer;
  private readonly answers: [GPUBuffer, GPUBuffer];
  // The light so far: the one a frame is joined with, and the one it leaves
  private before: GPUBuffer;
  private after: GPUBuffer;
  // The picture to denoise, as join leaves it
  private readonly shown: GPUBuffer;
  // The surfaces of the frame `before` is of (ours to destroy), once there is one
  private surfaces: GPUBuffer | null = null;
  // Whether `after` holds a frame, and `before` one
  private left = false;
  private held = false;
  // Which of the answers are those of the last search, and whether the light so far is seen as the frame is
  private found = 0;
  private same = false;

  private constructor(device: GPUDevice, width: number, height: number, seek: GPUComputePipeline, carried: GPUComputePipeline, lifted: GPUComputePipeline, claim: GPUComputePipeline, shrunk: GPUComputePipeline) {
    this.device = device;
    this.width = width;
    this.height = height;
    this.seek = seek;
    this.carried = carried;
    this.lifted = lifted;
    this.claim = claim;
    this.shrunk = shrunk;
    this.owners = storageBuffer(device, 'the owners', width * height * 4);
    const bytes = width * height * 16;
    this.film = device.createBuffer({ size: FILM_BYTES, usage: UNIFORM | COPY_DST });
    this.carry = device.createBuffer({ size: CARRY_BYTES, usage: UNIFORM | COPY_DST });
    this.lifting = device.createBuffer({ size: LIFT_BYTES, usage: UNIFORM | COPY_DST });
    this.answers = [storageBuffer(device, 'the matches', bytes), storageBuffer(device, 'the matches', bytes)];
    this.before = storageBuffer(device, 'the light so far', bytes);
    this.after = storageBuffer(device, 'the light so far', bytes);
    this.shown = storageBuffer(device, 'the picture to denoise', bytes);
    this.colours = storageBuffer(device, 'the first colours', bytes);
    this.normals = storageBuffer(device, 'the first normals', bytes);
  }

  static async create(device: GPUDevice, width: number, height: number): Promise<History> {
    const made = (code: string, entryPoint: string): Promise<GPUComputePipeline> => device.createComputePipelineAsync({ layout: 'auto', compute: { module: device.createShaderModule({ code }), entryPoint } });
    const [seek, carried, lifted, claim, shrunk] = await Promise.all([made(MATCH, 'seek'), made(CARRIED, 'carried'), made(LIFTED, 'lifted'), made(CARRIED, 'claim'), made(SHRUNK, 'shrunk')]);
    return new History(device, width, height, seek, carried, lifted, claim, shrunk);
  }

  private run(pipeline: GPUComputePipeline, buffers: GPUBuffer[], bindings = buffers.map((_, i) => i)): void {
    const { device } = this;
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: buffers.map((buffer, i) => ({ binding: bindings[i] ?? i, resource: { buffer } })) }));
    pass.dispatchWorkgroups(Math.ceil(this.width / 8), Math.ceil(this.height / 8));
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  /**
   * Joins a frame's light (the mean of `samples` samples) with the light so far: the picture to denoise, the
   * history's own, written anew by the next call.
   * seen: how the frame is seen. Its surfaces (Renderer.surfaces; from here on the history's) where otherwise than
   * the frame before: what that frame left is then the light so far, looked for at the same points. 'again': as the
   * frame before, which was the last of those seen otherwise: what that left is the light so far, pixel for pixel.
   * 'still': as the frame before, joined with what that was joined with.
   * most, share: the most samples the light so far counts as, and the part of it that still counts.
   */
  join(light: GPUBuffer, albedo: GPUBuffer, samples: number, seen: GPUBuffer | 'again' | 'still', most: number, share: number): GPUBuffer {
    const { device, width, height } = this;
    if (seen !== 'still') {
      if (this.left) [this.before, this.after] = [this.after, this.before];
      this.held = this.left && (seen === 'again' || this.surfaces !== null);
      this.same = seen === 'again';
    }
    if (typeof seen !== 'string') {
      if (this.held && this.surfaces) {
        for (const [i, step] of STEPS.entries()) {
          const block = new ArrayBuffer(FILM_BYTES);
          put(new Uint32Array(block), 0, FILM, { width, height, step, flags: (i === 0 ? FIRST : 0) | (i === STEPS.length - 1 ? LAST : 0) });
          device.queue.writeBuffer(this.film, 0, block);
          const [a, b] = [this.answers[this.found], this.answers[1 - this.found]];
          if (!a || !b) throw new Error('unreachable');
          this.run(this.seek, [this.film, seen, this.surfaces, a, b]);
          this.found = 1 - this.found;
        }
      }
      this.surfaces?.destroy();
      this.surfaces = seen;
    }
    const block = new ArrayBuffer(CARRY_BYTES);
    put(new Uint32Array(block), 0, CARRY, { width, height, has: this.held ? 1 : 0, same: this.same ? 1 : 0 });
    const floats = new Float32Array(block);
    floats[CARRY.samples] = samples;
    floats[CARRY.most] = most;
    floats[CARRY.share] = share;
    device.queue.writeBuffer(this.carry, 0, block);
    const found = this.answers[this.found];
    if (!found) throw new Error('unreachable');
    // Which pixel has each pixel of the frames before (wgsl/history.ts, claim)
    if (this.held && !this.same) {
      const encoder = device.createCommandEncoder();
      encoder.clearBuffer(this.owners);
      device.queue.submit([encoder.finish()]);
      this.run(this.claim, [this.carry, found, this.owners], [0, 1, 7]);
    }
    this.run(this.carried, [this.carry, found, this.before, light, albedo, this.after, this.shown, this.owners]);
    this.left = true;
    return this.shown;
  }

  /**
   * The first colours and normals of this size from a larger picture's of the same view (wgsl/history.ts, SHRUNK):
   * the history's own, written anew by the next call
   */
  shrink(width: number, height: number, albedo: GPUBuffer, normal: GPUBuffer): { albedo: GPUBuffer; normal: GPUBuffer } {
    const block = new ArrayBuffer(LIFT_BYTES);
    put(new Uint32Array(block), 0, LIFT, { width, height, smallWidth: this.width, smallHeight: this.height });
    this.device.queue.writeBuffer(this.lifting, 0, block);
    this.run(this.shrunk, [this.lifting, albedo, normal, this.colours, this.normals]);
    return { albedo: this.colours, normal: this.normals };
  }

  /** The samples the light a join left counts as: each pixel's fourth number */
  counted(): GPUBuffer {
    return this.after;
  }

  /**
   * A smaller picture of the same view at this size, as a join's picture to denoise is, but with the noise already
   * out (wgsl/history.ts, LIFTED): the history's own, written anew by the next call. It is then the light so far: a
   * frame seen 'again' goes on from it, and one seen otherwise where the view's surfaces at this size are given
   * (from then on the history's).
   * small: the picture with its noise taken out, its first colours and normals, and the samples its light counts
   * as (counted); albedo, normal: this size's first colours and normals; most: as join's.
   */
  lift(small: { width: number; height: number; picture: GPUBuffer; albedo: GPUBuffer; normal: GPUBuffer; counted: GPUBuffer }, albedo: GPUBuffer, normal: GPUBuffer, most: number, plain = false, surfaces?: GPUBuffer): GPUBuffer {
    const block = new ArrayBuffer(LIFT_BYTES);
    put(new Uint32Array(block), 0, LIFT, { width: this.width, height: this.height, smallWidth: small.width, smallHeight: small.height, plain: plain ? 1 : 0 });
    new Float32Array(block)[LIFT.most] = most;
    this.device.queue.writeBuffer(this.lifting, 0, block);
    this.run(this.lifted, [this.lifting, small.picture, small.albedo, small.normal, small.counted, albedo, normal, this.after, this.shown]);
    this.surfaces?.destroy();
    this.surfaces = surfaces ?? null;
    this.left = true;
    return this.shown;
  }

  destroy(): void {
    for (const buffer of [this.film, this.carry, this.lifting, this.owners, this.colours, this.normals, ...this.answers, this.before, this.after, this.shown, this.surfaces]) buffer?.destroy();
  }
}
