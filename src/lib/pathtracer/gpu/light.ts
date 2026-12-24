// The light's kernel (RenderOptions.caustics) in the renderer: how many paths leave the lamps, the stretches its
// rounds go in, the radius its photons are gathered in, its buffers in a render (LightWork), how its sums join the
// image, and how a render chooses whether it stays. The shader's part is wgsl/light.ts and wgsl/photons.ts.
import { CAUSTIC_BALLS, FEATURE_AIMS, luminance, type PreparedScene } from '../prepare.ts';
import { cameraBasis, type Camera, type RenderOptions } from '../scene.ts';
import { at } from '../vec.ts';
import { AIM_LEARNED, aimShares, aimsRead } from './aims.ts';
import { COPY_DST, readBuffer, readRows, storageBuffer, UNIFORM } from './buffers.ts';
import type { Built, Kernels } from './kernels.ts';
import type { Pool } from './pool.ts';
import { SPLAT_UNIT, SUM, SUM_WORDS } from './wgsl/light.ts';
import { GATHER_PHOTONS, GATHER_SLOTS, PHOTON_WORDS, SLOT_WORDS } from './wgsl/photons.ts';
import { PARAMS } from './wgsl/storage.ts';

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

/**
 * What a render that chooses whether the light's kernel stays (RenderOptions.caustics) has chosen, and from what:
 * the spread of a sample with the kernel over that of a sample by the eye's paths alone
 */
export interface LightChoice {
  kept: boolean;
  noise: number;
}

/**
 * A render that chooses does so when every pixel has this many samples, by them and by the samples of the same
 * numbers that the eye's paths alone take (its trial; the image does not keep them). Each kind is read in two
 * halves.
 */
export const LIGHT_CHOSEN_AT = 8;
export const LIGHT_HALF = LIGHT_CHOSEN_AT / 2;
/** The pixels judged: whole rows spread evenly over the image, at most about this many */
const JUDGED_PIXELS = 1 << 17;
/**
 * How many samples of the eye's paths alone a sample with the kernel takes the time of (measured:
 * scripts/pathtracer/scoreboard.md)
 */
const LIGHT_COST = 3;
/**
 * What the two halves overstate the kernel's spread by, against the other kind's. The halves are of one sequence,
 * whose samples fall where the ones before left room, so the halves lie further apart than two renders do, and
 * the light's paths gain more from the sequence than the eye's (measured: scoreboard.md, the median of 8 scenes)
 */
const LIGHT_OVERSTATED = 1.2;

/** The samples at which a render that chooses next reads the judged pixels: half-way to its choice, and at it */
export const judgedAt = (reached: number): number => (reached < LIGHT_HALF ? LIGHT_HALF : reached < LIGHT_CHOSEN_AT ? LIGHT_CHOSEN_AT : Infinity);

/** The rows of an image whose pixels are judged */
export function judgedRows(width: number, height: number): number[] {
  const stride = Math.ceil((width * height) / JUDGED_PIXELS);
  const rows: number[] = [];
  for (let row = stride >> 1; row < height; row += stride) rows.push(row);
  return rows;
}

/**
 * The luminance of each pixel's sum in rows of the image (r, g, b and a count for each pixel); with the light's
 * kernel's sums of the same rows, those are added, a unit of them counting perUnit
 */
export function judgedLight(accum: Float32Array, sums?: Uint32Array, perUnit = 0): Float32Array {
  const light = new Float32Array(accum.length / 4);
  // What the light's kernel summed for a colour of a pixel: two words, the high one counting 2³² of the low one's
  const summed = (word: number): number => (sums ? (at(sums, word + SUM.low) + at(sums, word + SUM.high) * 4294967296) * perUnit : 0);
  for (let pixel = 0; pixel < light.length; pixel++) {
    const from = pixel * 4;
    const word = pixel * SUM_WORDS;
    light[pixel] = luminance([at(accum, from) + summed(word), at(accum, from + 1) + summed(word + 1), at(accum, from + 2) + summed(word + 2)]);
  }
  return light;
}

/** What a sample gave in each judged pixel, in the mean, over the LIGHT_HALF samples between two readings of the sums (none before: the first) */
export function halfMean(after: Float32Array, before?: Float32Array): Float32Array {
  return after.map((sum, pixel) => (sum - (before ? at(before, pixel) : 0)) / LIGHT_HALF);
}

/** The pixels on each side of a judged pixel, in its row, that give the image it is counted against */
const LIGHT_AROUND = 4;

/**
 * Whether the light's kernel pays in a render, from what the two halves of its first LIGHT_CHOSEN_AT samples gave
 * in the judged pixels (halfMean; whole rows of `width` pixels): with the kernel, and by the eye's paths alone,
 * whose samples have the same numbers and so the same paths from the eye.
 *
 * The two halves of a kind held against each other give the spread of a sample of that kind. A pixel counts as
 * relMSE counts it against the image with the kernel, and that image is the mean of the pixels beside it in its
 * row (LIGHT_AROUND on each side), not the pixel's own: a bright sample would make its own pixel bright and so
 * count for little, and the bright samples both kinds share (the same paths from the eye bring them) would be
 * missing from both, which makes the kernel look better than it is. So a bright sample in a dark place counts in
 * full, whichever kind brings it. The kernel stays where the error it leaves after some time is the smaller: a
 * sample with it takes LIGHT_COST times as long, and the halves overstate its spread LIGHT_OVERSTATED times.
 */
export function chooseLight([kernel1, kernel2]: readonly [Float32Array, Float32Array], [alone1, alone2]: readonly [Float32Array, Float32Array], width: number): LightChoice {
  const image = (pixel: number): number => (at(kernel1, pixel) + at(kernel2, pixel)) / 2;
  let kernel = 0;
  let alone = 0;
  for (let row = 0; row < kernel1.length; row += width) {
    const last = Math.min(row + width, kernel1.length) - 1;
    for (let pixel = row; pixel <= last; pixel++) {
      let around = 0;
      let count = 0;
      for (let near = Math.max(row, pixel - LIGHT_AROUND); near <= Math.min(last, pixel + LIGHT_AROUND); near++) {
        if (near === pixel) continue;
        around += image(near);
        count++;
      }
      // A row of one pixel has nothing beside it
      const against = count > 0 ? around / count : image(pixel);
      const weight = 1 / (against * against + 0.01);
      kernel += (at(kernel1, pixel) - at(kernel2, pixel)) ** 2 * weight;
      alone += (at(alone1, pixel) - at(alone2, pixel)) ** 2 * weight;
    }
  }
  // No spread without the kernel (or nothing to judge by): nothing tells that the eye's paths alone do as well
  return alone > 0 ? { kept: kernel * LIGHT_COST < alone * LIGHT_OVERSTATED, noise: kernel / alone } : { kept: true, noise: 1 };
}

/** The paths the light's kernel sends for each sample (a round), where it works */
export function lightPaths(options: RenderOptions): number {
  return Math.max(64, Math.round(options.width * options.height * (typeof options.caustics === 'number' ? options.caustics : CAUSTIC_PATHS)));
}

/** The rounds of the light's kernel in a stretch: as many as make the photons the grid holds (GATHER_PHOTONS) */
function stretchRounds(options: RenderOptions): number {
  return Math.max(1, Math.round((GATHER_PHOTONS * options.width * options.height) / lightPaths(options)));
}

/** The radius photons are gathered in in the first stretch: GATHER_START pixels at the distance of the nearest links' middle */
export function gatherStart(links: PreparedScene['links'], camera: Camera, options: RenderOptions): number {
  const basis = cameraBasis(camera, options.width, options.height);
  const nearest = Math.min(...links.map(([x, y, z]) => Math.hypot(x - basis.position[0], y - basis.position[1], z - basis.position[2])));
  return (GATHER_START * 2 * Math.hypot(...basis.right) * nearest) / options.width;
}

/** The radius photons are gathered in in a stretch of rounds, from the first stretch's (GATHER_SHRINK) */
function gatherRadius(start: number, stretch: number): number {
  let square = 1;
  for (let i = 1; i <= stretch; i++) square *= (i + GATHER_SHRINK) / (i + 1);
  return start * Math.sqrt(square);
}

/**
 * What the samples of the stretch that starts at round `first` gather its photons by: the radius, how many rows of
 * the wavelengths' table a photon's wavelength may be from the path's (GATHER_SPAN), and what a photon's light is
 * worth there, 1 / (π radius² × the stretch's paths)
 */
function gathering({ start, stretch, paths }: { start: number; stretch: number; paths: number }, first: number): { radius: number; span: number; scale: number } {
  const radius = gatherRadius(start, first / stretch);
  return { radius, span: Math.round((GATHER_SPAN * radius) / start), scale: 1 / (Math.PI * radius * radius * stretch * paths) };
}

/** Bytes of the kernel's sums for an image of so many pixels */
const sumBytes = (pixels: number): number => pixels * SUM_WORDS * 4;

/** Bytes of the photons' grid, which their buffer starts with and which is emptied for each stretch */
const GRID_BYTES = GATHER_SLOTS * SLOT_WORDS * 4;

/** Bytes of the photons' buffer: the grid, then the photons of a stretch of so many rounds of so many paths */
const photonBytes = (stretch: number, paths: number): number => (GATHER_SLOTS * SLOT_WORDS + stretch * paths * PHOTON_WORDS) * 4;

/** Adds the kernel's sums to an image (r, g, b, 1 for each pixel): 64 bits for each colour, the low words first */
function addSums(image: Float32Array, sums: Uint32Array, perUnit: number): void {
  for (let pixel = 0; pixel < image.length / 4; pixel++) {
    for (let c = 0; c < 3; c++) image[pixel * 4 + c] = at(image, pixel * 4 + c) + (at(sums, pixel * SUM_WORDS + SUM.low + c) + at(sums, pixel * SUM_WORDS + SUM.high + c) * 4294967296) * perUnit;
  }
}

/** What a checkpoint keeps of the light's kernel: its sums and the rounds they hold, and the last stretch's photons */
export interface LightSaved {
  sums: Uint32Array;
  rounds: number;
  photons: Uint8Array;
  /** How many times its share each of the links' balls is aimed at (aims.ts) */
  shares: Float32Array;
}

/**
 * The light's kernel's part of a render: its sums (8 words a pixel), the paths of a round as the kernel reads them
 * (aim), the buffer its photons are in and its own bindings (group 1); the paths of a round, the rounds of a stretch
 * and the radius of the first stretch; the rounds done.
 */
export class LightWork {
  readonly sums: GPUBuffer;
  readonly photons: GPUBuffer;
  /** The rounds done */
  rounds: number;
  private readonly kernels: Kernels;
  private readonly pipeline: GPUComputePipeline;
  private readonly aim: GPUBuffer;
  private readonly bindings: GPUBindGroup;
  /** The image's pixels; the paths of a round, the rounds of a stretch, and the radius photons are gathered in in the first stretch */
  private readonly pixels: number;
  private readonly paths: number;
  private readonly stretch: number;
  private readonly start: number;
  /** Whether the links are in several balls (FEATURE_AIMS), and how many times its share each is aimed at */
  private readonly aims: boolean;
  private shares: Float32Array;

  private constructor(kernels: Kernels, pipeline: GPUComputePipeline, buffers: { sums: GPUBuffer; aim: GPUBuffer; photons: GPUBuffer }, numbers: { pixels: number; paths: number; stretch: number; start: number; rounds: number; aims: boolean; shares: Float32Array }) {
    this.kernels = kernels;
    this.pipeline = pipeline;
    this.sums = buffers.sums;
    this.aim = buffers.aim;
    this.photons = buffers.photons;
    this.bindings = kernels.lightBindings(buffers.sums, buffers.aim, buffers.photons);
    this.pixels = numbers.pixels;
    this.paths = numbers.paths;
    this.stretch = numbers.stretch;
    this.start = numbers.start;
    this.rounds = numbers.rounds;
    this.aims = numbers.aims;
    this.shares = numbers.shares;
  }

  /** For a new render: its buffers, empty or as the checkpoint has them. `start`: the radius of its first stretch */
  static async begin(kernels: Kernels, options: RenderOptions, built: Built, start: number, from?: LightSaved): Promise<LightWork> {
    const { device } = kernels;
    const pipeline = kernels.light(built);
    const pixels = options.width * options.height;
    const paths = lightPaths(options);
    const stretch = stretchRounds(options);
    const sums = storageBuffer(device, "the light's sums", sumBytes(pixels), from?.sums);
    const photons = storageBuffer(device, 'the photons', photonBytes(stretch, paths), from?.photons);
    const aim = device.createBuffer({ size: 16, usage: UNIFORM | COPY_DST });
    device.queue.writeBuffer(aim, 0, new Uint32Array([paths, 0, 0, 0]));
    return new LightWork(kernels, await pipeline, { sums, aim, photons }, { pixels, paths, stretch, start, rounds: from?.rounds ?? 0, aims: (built.features & FEATURE_AIMS) !== 0, shares: from?.shares ?? aimShares(new Uint32Array(2 * CAUSTIC_BALLS)) });
  }

  /**
   * Before a step's passes: a stretch of the kernel's rounds goes before the samples with their numbers, which
   * gather its photons. Where every pixel has the samples of the rounds done (`fresh`), the next stretch is done: its
   * paths join the surfaces they light to the eye, and leave their photons (a step that was stopped is of the last
   * stretch). What the step's samples gather by goes into the uniform block, and how the stretch is aimed: both
   * kernels weigh by it, so it changes only before a stretch, by what the pool has counted until then. `slice`: the
   * paths of a dispatch. The dispatches it took.
   */
  async before(fresh: boolean, pool: Pool, block: ArrayBuffer, slice: number): Promise<number> {
    const { device } = this.kernels;
    const first = fresh ? this.rounds : this.rounds - this.stretch;
    const { radius, span, scale } = gathering({ start: this.start, stretch: this.stretch, paths: this.paths }, first);
    const words = new Uint32Array(block);
    const floats = new Float32Array(block);
    floats[PARAMS.radius] = radius;
    words[PARAMS.span] = span;
    floats[PARAMS.gatherScale] = scale;
    if (fresh && this.aims && aimsRead(first, this.stretch)) this.shares = aimShares(await pool.aims());
    floats.set(this.shares, PARAMS.shares);
    words[PARAMS.learns] = this.aims && first < AIM_LEARNED ? 1 : 0;
    if (!fresh) return 0;
    // The grid is emptied; the photons' own words are written over
    const clear = device.createCommandEncoder();
    clear.clearBuffer(this.photons, 0, GRID_BYTES);
    device.queue.submit([clear.finish()]);
    words[PARAMS.firstRound] = first;
    const dispatches = await this.kernels.inSlices(this.pipeline, [pool.bindings, this.bindings], block, this.stretch * this.paths, slice);
    this.rounds = first + this.stretch;
    return dispatches;
  }

  /** What a unit of the sums adds to a pixel of the image (the mean of its samples), after the rounds done */
  get unit(): number {
    return this.pixels / (this.paths * this.rounds * SPLAT_UNIT);
  }

  /** Adds what the kernel summed to an image (r, g, b, 1 for each pixel), a unit of its sums counting perUnit */
  async addTo(image: Float32Array, perUnit: number): Promise<void> {
    addSums(image, new Uint32Array(await readBuffer(this.kernels.device, this.sums)), perUnit);
  }

  /** The sums of rows of an image `width` pixels wide */
  async rows(width: number, rows: number[]): Promise<Uint32Array> {
    return new Uint32Array(await readRows(this.kernels.device, this.sums, sumBytes(width), rows));
  }

  async save(): Promise<LightSaved> {
    const { device } = this.kernels;
    return { sums: new Uint32Array(await readBuffer(device, this.sums)), rounds: this.rounds, photons: new Uint8Array(await readBuffer(device, this.photons)), shares: this.shares };
  }

  release(): void {
    this.sums.destroy();
    this.aim.destroy();
    this.photons.destroy();
  }
}
