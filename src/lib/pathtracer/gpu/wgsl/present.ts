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

/** The mean of a pixel's samples so far, the light's kernel's part with it: the words of MEAN and PRESENT */
const MEAN_OF = /* wgsl */ `
struct Size { ${members(SIZE_FIELDS)} }
@group(0) @binding(0) var<uniform> size: Size;
@group(0) @binding(1) var<storage, read> accum: array<vec4f>;
@group(0) @binding(2) var<storage, read> sums: array<u32>;
fn meanAt(pixel: u32) -> vec3f {
  let sum = accum[pixel];
  var mean = sum.xyz / max(sum.w, 1.0);
  if (size.perUnit > 0.0) {
    let s = pixel * ${SUM_WORDS}u;
    mean += (${sum(SUM.low)} + ${sum(SUM.high)} * 4294967296.0) * size.perUnit;
  }
  return mean;
}
`;

/** The image so far into a buffer of its own (r, g, b, 1 a pixel, linear), for what goes on working on the device */
export const MEAN = /* wgsl */ `
${MEAN_OF}
@group(0) @binding(3) var<storage, read_write> light: array<vec4f>;

@compute @workgroup_size(8, 8)
fn mean(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= size.width || id.y >= size.height) { return; }
  let pixel = id.y * size.width + id.x;
  light[pixel] = vec4f(meanAt(pixel), 1.0);
}
`;

/** The fields of SHOWN's uniform block: the picture's size, how many times its light counts, and how it is tone mapped (TONES) */
const LOOK_FIELDS = { width: 'u32', height: 'u32', exposure: 'f32', tone: 'u32' } as const;
export const LOOK = offsets(LOOK_FIELDS);
/** The tone mappings SHOWN has, by their numbers in its block */
export const TONES = { none: 0, neutral: 1, agx: 2, aces: 3 } as const;

/**
 * Shows a picture held in a buffer (r, g, b, 1 a pixel, linear) on a canvas of any size: exposed, tone mapped
 * where asked (Khronos PBR Neutral, AgX or ACES filmic, each after three.js's tonemapping_pars_fragment.glsl.js, so
 * that a picture shown here and one three.js draws have one look; MIT, ../../NOTICE.txt), as sRGB
 */
export const SHOWN = /* wgsl */ `
struct Look { ${members(LOOK_FIELDS)} }
@group(0) @binding(0) var<uniform> look: Look;
@group(0) @binding(1) var<storage, read> light: array<vec4f>;

struct Corner { @builtin(position) at: vec4f, @location(0) uv: vec2f }
@vertex
fn corner(@builtin(vertex_index) i: u32) -> Corner {
  let p = vec2f(f32(i32(i & 1u) * 4 - 1), f32(i32(i >> 1u) * 4 - 1));
  return Corner(vec4f(p, 0.0, 1.0), vec2f(0.5 + 0.5 * p.x, 0.5 - 0.5 * p.y));
}

fn neutral(light: vec3f) -> vec3f {
  let start = 0.76;
  let least = min(light.r, min(light.g, light.b));
  var c = light - select(0.04, least - 6.25 * least * least, least < 0.08);
  let peak = max(c.r, max(c.g, c.b));
  if (peak < start) { return c; }
  let d = 1.0 - start;
  let to = 1.0 - d * d / (peak + d - start);
  c *= to / peak;
  return mix(c, vec3f(to), 1.0 - 1.0 / (0.15 * (peak - to) + 1.0));
}

// AgX as three.js has it (after Filament's, on Rec. 2020 primaries, with a fitted curve)
fn agx(light: vec3f) -> vec3f {
  let toRec2020 = mat3x3f(vec3f(0.6274, 0.0691, 0.0164), vec3f(0.3293, 0.9195, 0.0880), vec3f(0.0433, 0.0113, 0.8956));
  let fromRec2020 = mat3x3f(vec3f(1.6605, -0.1246, -0.0182), vec3f(-0.5876, 1.1329, -0.1006), vec3f(-0.0728, -0.0083, 1.1187));
  let inset = mat3x3f(vec3f(0.856627153315983, 0.137318972929847, 0.11189821299995), vec3f(0.0951212405381588, 0.761241990602591, 0.0767994186031903), vec3f(0.0482516061458583, 0.101439036467562, 0.811302368396859));
  let outset = mat3x3f(vec3f(1.1271005818144368, -0.1413297634984383, -0.14132976349843826), vec3f(-0.11060664309660323, 1.157823702216272, -0.11060664309660294), vec3f(-0.016493938717834573, -0.016493938717834257, 1.2519364065950405));
  let least = -12.47393;
  let most = 4.026069;
  let x = clamp((log2(max(inset * (toRec2020 * light), vec3f(1e-10))) - least) / (most - least), vec3f(0.0), vec3f(1.0));
  let x2 = x * x;
  let x4 = x2 * x2;
  let curved = 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
  return fromRec2020 * pow(max(vec3f(0.0), outset * curved), vec3f(2.2));
}

// ACES filmic as three.js has it (its light over 0.6, for a brighter room)
fn aces(light: vec3f) -> vec3f {
  let into = mat3x3f(vec3f(0.59719, 0.07600, 0.02840), vec3f(0.35458, 0.90834, 0.13383), vec3f(0.04823, 0.01566, 0.83777));
  let out = mat3x3f(vec3f(1.60475, -0.10208, -0.00327), vec3f(-0.53108, 1.10813, -0.07276), vec3f(-0.07367, -0.00605, 1.07602));
  let v = into * (light / 0.6);
  return out * ((v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081));
}

@fragment
fn show(corner: Corner) -> @location(0) vec4f {
  let at = min(vec2u(corner.uv * vec2f(f32(look.width), f32(look.height))), vec2u(look.width, look.height) - 1u);
  var c = max(light[at.y * look.width + at.x].rgb, vec3f(0.0)) * look.exposure;
  if (look.tone == ${TONES.neutral}u) { c = neutral(c); }
  if (look.tone == ${TONES.agx}u) { c = agx(c); }
  if (look.tone == ${TONES.aces}u) { c = aces(c); }
  c = clamp(c, vec3f(0.0), vec3f(1.0));
  return vec4f(select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, 12.92 * c, c <= vec3f(0.0031308)), 1.0);
}
`;
