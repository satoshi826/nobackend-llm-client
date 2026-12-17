// The path tracer in WGSL. The same steps as the CPU reference (cpu/render.ts, cpu/trace.ts, cpu/bsdf.ts, rng.ts),
// function for function: a change to one is made to the other, and scripts/pathtracer compares them.
//
// Storage buffers: the four of prepare.ts, the paths and the accumulated image — six, and the light's kernel's sums
// a seventh, under the 8 a device gives a shader stage by default. The textures' pixels are one array texture, read pixel by pixel (textureLoad), so no
// sampler and no optional feature is needed and the CPU reference can do exactly the same (texture.ts).
import { BSDF } from './bsdf.ts';
import { CACHE } from './cache.ts';
import { CAMERA } from './camera.ts';
import { CAUSTICS } from './caustics.ts';
import { MEDIA } from './media.ts';
import { PATH } from './path.ts';
import { PHOTONS } from './photons.ts';
import { RANDOM } from './random.ts';
import { SKY } from './sky.ts';
import { STORAGE } from './storage.ts';
import { SURFACE } from './surface.ts';
import { TEXTURES } from './textures.ts';
import { TRAVERSE } from './traverse.ts';

/** Declarations and functions: everything but the entry point, so that a test can call the functions one by one */
export const FUNCTIONS = STORAGE + RANDOM + TEXTURES + TRAVERSE + BSDF + CAUSTICS + MEDIA + SKY + CAMERA + SURFACE + PHOTONS + CACHE + PATH;
