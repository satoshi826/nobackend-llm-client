// Where the light's kernel aims its paths, among the balls around the links (FEATURE_AIMS): by what each ball's paths
// brought the picture.
import { CAUSTIC_BALLS } from '../prepare.ts';

/**
 * Both kernels count, for each ball, the light that the paths aimed at it added to the picture: the light's kernel
 * what it joins to the eye, the paths of the eye what they gather of its photons. A pixel that gets a luminance of 1
 * in a sample counts this many units over the picture's pixels: a picture 4 bright all over fills a counter of 32
 * bits in the samples that are counted (AIM_LEARNED).
 */
export const AIM_UNIT = 2 ** 24;
/** Of the paths that bring light, one in this many is counted, for as many times its light (a power of two) */
export const AIM_THIN = 8;
/** The counts are read before the samples with these numbers, and no longer added to from the last on */
const AIM_READ = [1, 2, 4, 8, 16, 32];
export const AIM_LEARNED = 32;
/**
 * The share of its paths the kernel goes on aiming as at the start, by the solid angle or the disc of each ball: what
 * a ball brings may not have shown yet, and a ball that brings little must keep paths for it.
 */
const AIM_EVEN = 0.25;

/** Whether the counts are read before a stretch of so many samples that starts with the sample of this number */
export const aimsRead = (sample: number, stretch: number): boolean => AIM_READ.some((at) => sample - stretch < at && at <= sample);

/**
 * The paths are aimed anew only where the counts promise this many times less noise for the same paths: aimed anew
 * they meet more of the links, which takes up to a quarter more time for a sample (measured:
 * scripts/pathtracer/scoreboard.md), and where the aim at the start is near the best that time buys nothing.
 */
const AIM_WORTH = 2;

/**
 * How many times its share at the start each ball is aimed at, from the counters (PathBuffer.aims): what each ball's
 * paths brought the picture, then how many of the first round's paths fell to each. A ball gets the part AIM_EVEN of
 * its paths as at the start, and of the rest the share of the light it brought. Nothing counted yet, or too little
 * to gain (AIM_WORTH): as at the start.
 */
export function aimShares(counted: Uint32Array): Float32Array {
  const even = new Float32Array(CAUSTIC_BALLS).fill(1);
  const brought = [...counted.subarray(0, CAUSTIC_BALLS)];
  const fell = [...counted.subarray(CAUSTIC_BALLS, 2 * CAUSTIC_BALLS)];
  const [light, paths] = [brought.reduce((sum, x) => sum + x, 0), fell.reduce((sum, x) => sum + x, 0)];
  if (light === 0 || paths === 0) return even;
  const shares = even.map((_, ball) => {
    const first = fell[ball] ?? 0;
    return AIM_EVEN + (first > 0 ? ((1 - AIM_EVEN) * ((brought[ball] ?? 0) / light)) / (first / paths) : 0);
  });
  // The noise of the sum, as far as the counts tell: each ball's light squared over its share of the paths
  const noise = (times: Float32Array): number => brought.reduce((sum, x, ball) => sum + (x > 0 ? (x / light) ** 2 / (((fell[ball] ?? 0) / paths) * (times[ball] ?? 1)) : 0), 0);
  return noise(even) >= AIM_WORTH * noise(shares) ? shares : even;
}
