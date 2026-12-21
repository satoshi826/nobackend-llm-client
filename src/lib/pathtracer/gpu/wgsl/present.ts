import { members, offsets } from '../../layout.ts';
import { SUM, SUM_WORDS } from './light.ts';
import { plus } from './storage.ts';

/** The uniform block's fields, each with its type in the shader, and the word each is at */
const SIZE_FIELDS = { width: 'u32', height: 'u32', perUnit: 'f32' } as const;
export const SIZE = offsets(SIZE_FIELDS);
/** The three numbers (r, g, b) from a word of a pixel's sums on, as a vector */
const sum = (word: number): string => `vec3f(f32(sums[${plus('s', word)}]), f32(sums[${plus('s', word + 1)}]), f32(sums[${plus('s', word + 2)}]))`;

/** Shows the accumulated image on a canvas: the mean of each pixel's samples, as sRGB */
export const PRESENT = /* wgsl */ `
// perUnit: what a unit of the light's kernel's sums adds to a pixel (0: the render has none)
struct Size { ${members(SIZE_FIELDS)} }
@group(0) @binding(0) var<uniform> size: Size;
@group(0) @binding(1) var<storage, read> accum: array<vec4f>;
@group(0) @binding(2) var<storage, read> sums: array<u32>;

@vertex
fn corner(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32(i32(i & 1u) * 4 - 1), f32(i32(i >> 1u) * 4 - 1), 0.0, 1.0);
}

@fragment
fn show(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let pixel = u32(at.y) * size.width + u32(at.x);
  let sum = accum[pixel];
  var mean = sum.xyz / max(sum.w, 1.0);
  if (size.perUnit > 0.0) {
    let s = pixel * ${SUM_WORDS}u;
    mean += (${sum(SUM.low)} + ${sum(SUM.high)} * 4294967296.0) * size.perUnit;
  }
  let c = clamp(mean, vec3f(0.0), vec3f(1.0));
  return vec4f(select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, 12.92 * c, c <= vec3f(0.0031308)), 1.0);
}
`;
