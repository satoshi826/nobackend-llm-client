// The cache of light (RenderOptions.cache) in the renderer: its cells in a render (CacheWork), when they take in what
// the samples left, and whether it pays in a render. The shader's part is wgsl/cache.ts.
import { at } from '../vec.ts';
import { readBuffer, storageBuffer } from './buffers.ts';
import type { Pool } from './pool.ts';
import { CACHE_CELLS, CACHE_JUDGED, CACHE_JUDGE_PIXELS, CACHE_JUDGE_UNIT, CACHE_LEAVES, CELL, CELL_BYTES } from './wgsl/cache.ts';
import { GROUP } from './wgsl/storage.ts';

/**
 * The cells take in what the samples left when every pixel has 4, 8 and 16 samples and then every so many: a sample
 * reads only what the stretches of samples before its own left, so the image does not depend on how the work is cut
 * up
 */
const STRETCH = 16;
/**
 * The cache's own work, as a factor on a sample's time where it ends no path (measured: 1.01 to 1.12 on an M2 Max;
 * scripts/pathtracer/scoreboard.md). Where the render chooses, the cache stays only where it gains more than this.
 */
const COST = 1.1;

/** What a render that chooses chose, and from what (RenderResult.cache) */
export interface CacheChoice {
  kept: boolean;
  noise: number;
  work: number;
}

/** Whether the render itself chooses if the cache stays: unless RenderOptions.cache says it does or does not */
export const chooses = (cache: boolean | 'auto' | 'live' | undefined): boolean => cache === undefined || cache === 'auto';

/** Bytes of the cache's buffer for a pool of so many paths: its cells, one for what each path keeps, and the one it is judged by */
const cacheBytes = (pool: number): number => (CACHE_CELLS + pool + 1) * CELL_BYTES;

/** Groups of threads of the kernel by which the cells take in (merge) */
const MERGE_GROUPS = CACHE_CELLS / GROUP;

/** The samples every pixel has when the cells next take in, after they did at `merged` (0: not yet) */
export const nextMerge = (merged: number): number => (merged < 4 ? 4 : merged < STRETCH ? merged * 2 : merged + STRETCH);

/** The samples every pixel has when a render that chooses does so */
export const CHOSEN_AT = CACHE_JUDGED[1];

/**
 * Whether the cache pays in a render of so many pixels, from the sums its kernels kept over the samples judged
 * (wgsl/cache.ts CACHE_JUDGED): the words of its buffer's last cell
 */
function choose(sums: Uint32Array, pixels: number): CacheChoice {
  const [from, to] = CACHE_JUDGED;
  // Samples of a pixel among those judged that end in no cell, and the others
  let whole = 0;
  for (let index = from; index < to; index++) if (index % CACHE_LEAVES === CACHE_LEAVES - 2) whole++;
  const ended = to - from - whole;
  // How far a sample is from the mean of those before it: its own spread and the mean's. The mean is of about
  // `before` samples of the mix, so the mix's spread is in all of them 1/before times.
  const before = (from + to - 1) / 2;
  const judged = Math.ceil(pixels / Math.ceil(pixels / CACHE_JUDGE_PIXELS));
  const farWhole = at(sums, CELL.red) / (CACHE_JUDGE_UNIT * whole * judged);
  const farEnded = at(sums, CELL.green) / (CACHE_JUDGE_UNIT * ended * judged);
  const mix = (whole * farWhole + ended * farEnded) / (to - from) / (1 + 1 / before);
  const plain = Math.max(farWhole - mix / before, 0);
  const workWhole = at(sums, CELL.blue) / (whole * pixels);
  const workMix = (at(sums, CELL.blue) + at(sums, CELL.count)) / ((to - from) * pixels);
  const noise = plain > 0 ? mix / plain : 1;
  const work = workWhole > 0 ? workMix / workWhole : 1;
  return { kept: noise * work * COST < 1, noise, work };
}

/** What a checkpoint keeps of the cache of light: its cells, and the samples every pixel had when they last took in */
export interface CacheSaved {
  cells: Uint8Array;
  merged: number;
}

/**
 * The cache of light's part of a render: its cells, the kernel by which they take in what the samples left (merge),
 * and the samples every pixel had when they last did
 */
export class CacheWork {
  readonly cells: GPUBuffer;
  merged: number;
  private readonly device: GPUDevice;
  private readonly merge: GPUComputePipeline;

  // Whether the cells are the render's own (not the renderer's, which go on from render to render)
  private readonly own: boolean;

  /** For a pool of so many paths: the cells, empty or as the checkpoint has them; or `kept`, the renderer's */
  constructor(device: GPUDevice, pool: number, merge: GPUComputePipeline, from?: CacheSaved, kept?: GPUBuffer) {
    this.device = device;
    this.merge = merge;
    this.own = !kept;
    this.cells = kept ?? storageBuffer(device, 'the cache of light', cacheBytes(pool), from?.cells);
    this.merged = from?.merged ?? 0;
  }

  /** The cells that go on from render to render for a pool of so many paths: `kept` where it is of that size, or new ones */
  static kept(device: GPUDevice, pool: number, kept: GPUBuffer | null): GPUBuffer {
    if (kept?.size === cacheBytes(pool)) return kept;
    kept?.destroy();
    return storageBuffer(device, 'the cache of light', cacheBytes(pool));
  }

  /** The cells take in what the samples left, every pixel having `reached` samples */
  takeIn(pool: Pool, reached: number): void {
    pool.dispatch(this.merge, MERGE_GROUPS);
    this.merged = reached;
  }

  /** Whether the cache pays in a render of so many pixels, from what its kernels counted over the samples judged */
  async choose(pixels: number): Promise<CacheChoice> {
    return choose(new Uint32Array(await readBuffer(this.device, this.cells, this.cells.size - CELL_BYTES, CELL_BYTES)), pixels);
  }

  async save(): Promise<CacheSaved> {
    return { cells: new Uint8Array(await readBuffer(this.device, this.cells)), merged: this.merged };
  }

  release(): void {
    if (this.own) this.cells.destroy();
  }
}
