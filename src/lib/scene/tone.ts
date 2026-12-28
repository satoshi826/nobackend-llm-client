// From linear light to the picture's 8-bit sRGB: exposure, then tone mapping with three.js's own formulas
// (src/renderers/shaders/ShaderChunk/tonemapping_pars_fragment.glsl.js, r187), so the path tracer's picture has the
// colours of the three.js preview drawn with the same settings.
import type { ToneMapping } from './model';

type Rgb = [number, number, number];
/** A 3 × 3 matrix as GLSL's mat3 is written: three columns */
type Columns = readonly [Rgb, Rgb, Rgb];

const times = (m: Columns, [r, g, b]: Rgb): Rgb => [m[0][0] * r + m[1][0] * g + m[2][0] * b, m[0][1] * r + m[1][1] * g + m[2][1] * b, m[0][2] * r + m[1][2] * g + m[2][2] * b];
const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

function neutral(color: Rgb): Rgb {
  const start = 0.8 - 0.04;
  const desaturation = 0.15;
  const x = Math.min(...color);
  const offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
  let c: Rgb = [color[0] - offset, color[1] - offset, color[2] - offset];
  const peak = Math.max(...c);
  if (peak < start) return c;
  const d = 1 - start;
  const newPeak = 1 - (d * d) / (peak + d - start);
  c = [(c[0] * newPeak) / peak, (c[1] * newPeak) / peak, (c[2] * newPeak) / peak];
  const g = 1 - 1 / (desaturation * (peak - newPeak) + 1);
  return [c[0] + (newPeak - c[0]) * g, c[1] + (newPeak - c[1]) * g, c[2] + (newPeak - c[2]) * g];
}

const ACES_IN: Columns = [
  [0.59719, 0.076, 0.0284],
  [0.35458, 0.90834, 0.13383],
  [0.04823, 0.01566, 0.83777]
];
const ACES_OUT: Columns = [
  [1.60475, -0.10208, -0.00327],
  [-0.53108, 1.10813, -0.07276],
  [-0.07367, -0.00605, 1.07602]
];
const rrtAndOdtFit = (v: number): number => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081);

function aces(color: Rgb): Rgb {
  const c = times(ACES_IN, [color[0] / 0.6, color[1] / 0.6, color[2] / 0.6]);
  const out = times(ACES_OUT, [rrtAndOdtFit(c[0]), rrtAndOdtFit(c[1]), rrtAndOdtFit(c[2])]);
  return [clamp01(out[0]), clamp01(out[1]), clamp01(out[2])];
}

const SRGB_TO_REC2020: Columns = [
  [0.6274, 0.0691, 0.0164],
  [0.3293, 0.9195, 0.088],
  [0.0433, 0.0113, 0.8956]
];
const REC2020_TO_SRGB: Columns = [
  [1.6605, -0.1246, -0.0182],
  [-0.5876, 1.1329, -0.1006],
  [-0.0728, -0.0083, 1.1187]
];
const AGX_INSET: Columns = [
  [0.856627153315983, 0.137318972929847, 0.11189821299995],
  [0.0951212405381588, 0.761241990602591, 0.0767994186031903],
  [0.0482516061458583, 0.101439036467562, 0.811302368396859]
];
const AGX_OUTSET: Columns = [
  [1.1271005818144368, -0.1413297634984383, -0.14132976349843826],
  [-0.11060664309660323, 1.157823702216272, -0.11060664309660294],
  [-0.016493938717834573, -0.016493938717834257, 1.2519364065950405]
];
const AGX_MIN_EV = -12.47393;
const AGX_MAX_EV = 4.026069;
function agxContrast(x: number): number {
  const x2 = x * x;
  const x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}

function agx(color: Rgb): Rgb {
  const inset = times(AGX_INSET, times(SRGB_TO_REC2020, color));
  const curved = inset.map((v) => agxContrast(clamp01((Math.log2(Math.max(v, 1e-10)) - AGX_MIN_EV) / (AGX_MAX_EV - AGX_MIN_EV))));
  const out = times(AGX_OUTSET, [curved[0] ?? 0, curved[1] ?? 0, curved[2] ?? 0]);
  const linear = times(REC2020_TO_SRGB, [Math.max(0, out[0]) ** 2.2, Math.max(0, out[1]) ** 2.2, Math.max(0, out[2]) ** 2.2]);
  return [clamp01(linear[0]), clamp01(linear[1]), clamp01(linear[2])];
}

const CURVES: Record<ToneMapping, (c: Rgb) => Rgb> = { neutral, aces, agx };

/**
 * The light (linear r, g, b, exposed) that the tone mapping shows as `shown` (linear): what a picture that is tone
 * mapped as a whole holds where a colour is to come out as it is, as a plain colour behind a scene does in three.js,
 * which leaves that one out of its tone mapping. Found step by step, each channel moved by half of what it misses: a
 * colour the mapping cannot show (AgX and ACES show no pure one) comes out as near as it gets
 */
export function untoned(shown: Readonly<Rgb>, mapping: ToneMapping): Rgb {
  const curve = CURVES[mapping];
  let light: Rgb = [shown[0], shown[1], shown[2]];
  for (let step = 0; step < 300; step++) {
    const now = curve(light);
    light = [Math.max(0, light[0] + (shown[0] - now[0]) / 2), Math.max(0, light[1] + (shown[1] - now[1]) / 2), Math.max(0, light[2] + (shown[2] - now[2]) / 2)];
  }
  return light;
}

/** sRGB's transfer curve, as a byte */
function srgbByte(linear: number): number {
  const v = clamp01(linear);
  return Math.round((v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055) * 255);
}

/**
 * Linear r, g, b, a floats (alpha ignored) as 8-bit sRGB r, g, b, 255: light times 2^exposure, then the tone mapping.
 * Writes into `out` when given (its length the same as `pixels`').
 */
export function toneMap(pixels: Float32Array, exposure: number, mapping: ToneMapping, out: Uint8ClampedArray<ArrayBuffer> = new Uint8ClampedArray(pixels.length)): Uint8ClampedArray<ArrayBuffer> {
  const scale = 2 ** exposure;
  const curve = CURVES[mapping];
  for (let i = 0; i < pixels.length; i += 4) {
    const [r, g, b] = curve([(pixels[i] ?? 0) * scale, (pixels[i + 1] ?? 0) * scale, (pixels[i + 2] ?? 0) * scale]);
    out[i] = srgbByte(r);
    out[i + 1] = srgbByte(g);
    out[i + 2] = srgbByte(b);
    out[i + 3] = 255;
  }
  return out;
}
