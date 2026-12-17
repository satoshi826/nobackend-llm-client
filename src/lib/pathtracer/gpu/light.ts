// The light's kernel (RenderOptions.caustics) in the renderer: how many paths leave the lamps, the stretches its
// rounds go in, the radius its photons are gathered in, the sizes of its buffers and how its sums join the image.
// The shader's part is wgsl/light.ts and wgsl/photons.ts.
import type { PreparedScene } from '../prepare.ts';
import { cameraBasis, type Camera, type RenderOptions } from '../scene.ts';
import { at } from '../vec.ts';
import { SPLAT_UNIT, SUM, SUM_WORDS } from './wgsl/light.ts';
import { GATHER_PHOTONS, GATHER_SLOTS, PHOTON_WORDS, SLOT_WORDS } from './wgsl/photons.ts';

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

/** The paths the light's kernel sends for each sample (a round), where it works */
export function lightPaths(options: RenderOptions): number {
  return Math.max(64, Math.round(options.width * options.height * (typeof options.caustics === 'number' ? options.caustics : CAUSTIC_PATHS)));
}

/** The rounds of the light's kernel in a stretch: as many as make the photons the grid holds (GATHER_PHOTONS) */
export function stretchRounds(options: RenderOptions): number {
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
export function gathering({ start, stretch, paths }: { start: number; stretch: number; paths: number }, first: number): { radius: number; span: number; scale: number } {
  const radius = gatherRadius(start, first / stretch);
  return { radius, span: Math.round((GATHER_SPAN * radius) / start), scale: 1 / (Math.PI * radius * radius * stretch * paths) };
}

/** Bytes of the kernel's sums for an image of so many pixels */
export const sumBytes = (pixels: number): number => pixels * SUM_WORDS * 4;

/** Bytes of the photons' grid, which their buffer starts with and which is emptied for each stretch */
export const GRID_BYTES = GATHER_SLOTS * SLOT_WORDS * 4;

/** Bytes of the photons' buffer: the grid, then the photons of a stretch of so many rounds of so many paths */
export const photonBytes = (stretch: number, paths: number): number => (GATHER_SLOTS * SLOT_WORDS + stretch * paths * PHOTON_WORDS) * 4;

/** What a unit of the kernel's sums adds to a pixel of an image of so many, after so many rounds of so many paths */
export const sumUnit = (pixels: number, { paths, rounds }: { paths: number; rounds: number }): number => pixels / (paths * rounds * SPLAT_UNIT);

/** Adds the kernel's sums to an image (r, g, b, 1 for each pixel): 64 bits for each colour, the low words first */
export function addSums(image: Float32Array, sums: Uint32Array, perUnit: number): void {
  for (let pixel = 0; pixel < image.length / 4; pixel++) {
    for (let c = 0; c < 3; c++) image[pixel * 4 + c] = at(image, pixel * 4 + c) + (at(sums, pixel * SUM_WORDS + SUM.low + c) + at(sums, pixel * SUM_WORDS + SUM.high + c) * 4294967296) * perUnit;
  }
}
