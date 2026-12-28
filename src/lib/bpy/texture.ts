// The textures that modifiers go by, as Blender 5.3 has them: gradients, waves and images give Blender's values, what
// is made of noise its range and spread (texture-noise.ts)
import RNA from './texture-rna.json';
import { at, scale, type Vec3 } from './math';
import type { Ramp, Texture } from './scene';
import { defaultSettings, Settings, settingsRna } from './settings';
import { fromHsv, rampAt, toHsv } from './shader/color';
import { MAGIC } from './shader/pattern';
import { imageShade } from './texture-image';
import { enumOf } from './values';
import { cells, distanceOf, nearest, noiseOf, octaves } from './texture-noise';

export const TEXTURE_RNA = settingsRna(RNA);

const TYPES = ['NONE', 'BLEND', 'CLOUDS', 'DISTORTED_NOISE', 'IMAGE', 'MAGIC', 'MARBLE', 'MUSGRAVE', 'NOISE', 'STUCCI', 'VORONOI', 'WOOD'];
export const textureType = (v: unknown, what: string): string => enumOf(v, TYPES, what);
/** Makes a texture one of a type: what types have alike stays */
export function retype(t: Texture, type: string): Texture {
  t.type = type;
  for (const [k, v] of defaultSettings(TEXTURE_RNA[type])) if (typeof t.settings.get(k) !== typeof v) t.settings.set(k, v);
  return t;
}
/** The colors of a texture that had none */
export const newRamp = (): Ramp => ({ stops: [{ position: 0, color: [0, 0, 0, 0] }, { position: 1, color: [1, 1, 1, 1] }], interpolation: 'LINEAR', colorMode: 'RGB' });

/** What a texture gives at a place */
export interface Shade {
  /** What a modifier takes for one number: of a color the mean */
  value: number;
  /** The number it gives beside its color: of an image the alpha */
  intensity: number;
  rgb: Vec3;
  /** Whether that is a color of its own, not the number three times */
  colored: boolean;
  alpha: number;
}
/** What a kind of texture gives before its colors are changed: a number, or a number and a color */
type Raw = number | { intensity: number; rgb: Vec3; alpha?: number };
type Kind = (s: Settings) => (p: Vec3) => Raw;

const clamp = (x: number): number => Math.min(1, Math.max(0, x));
const smooth = (t: number): number => t * t * (3 - 2 * t);
const sum = ([x, y, z]: Vec3): number => x + y + z;
const long = (p: Vec3): number => Math.hypot(...p);

const GRADIENTS: Record<string, ((x: number, y: number, z: number) => number) | undefined> = {
  LINEAR: (x) => (1 + x) / 2,
  QUADRATIC: (x) => Math.max(0, (1 + x) / 2) ** 2,
  EASING: (x) => smooth(clamp((1 + x) / 2)),
  DIAGONAL: (x, y) => (2 + x + y) / 4,
  RADIAL: (x, y) => Math.atan2(y, x) / (2 * Math.PI) + 0.5,
  SPHERICAL: (x, y, z) => Math.max(0, 1 - Math.hypot(x, y, z)),
  QUADRATIC_SPHERE: (x, y, z) => Math.max(0, 1 - Math.hypot(x, y, z)) ** 2
};
const blend: Kind = (s) => {
  const f = GRADIENTS[s.str('progression')] ?? ((x) => x);
  return s.str('use_flip_axis') === 'VERTICAL' ? ([x, y, z]) => f(y, x, z) : ([x, y, z]) => f(x, y, z);
};

/** The waves of Wood and Marble, by noise_basis_2 */
const WAVES: Record<string, ((a: number) => number) | undefined> = {
  SIN: (a) => 0.5 + 0.5 * Math.sin(a),
  SAW: (a) => a / (2 * Math.PI) - Math.floor(a / (2 * Math.PI)),
  TRI: (a) => Math.abs(1 - 2 * (a / (2 * Math.PI) - Math.floor(a / (2 * Math.PI))))
};
const waveOf = (s: Settings): ((a: number) => number) => WAVES[s.str('noise_basis_2')] ?? Math.sin;
/** The noise a texture is made of, with as many octaves more */
const noiseIn = (s: Settings, depth = 0): ((p: Vec3) => number) => octaves(noiseOf(s.str('noise_basis')), s.num('noise_scale'), depth, s.str('noise_type') === 'HARD_NOISE');

const wood: Kind = (s) => {
  const wave = waveOf(s);
  const type = s.str('wood_type');
  const [noise, much] = [noiseIn(s), type.endsWith('NOISE') ? s.num('turbulence') : 0];
  return (p) => wave((type.startsWith('RING') ? 20 * long(p) : 10 * sum(p)) + (much && much * noise(p)));
};
const marble: Kind = (s) => {
  const wave = waveOf(s);
  const noise = noiseIn(s, s.num('noise_depth'));
  const root = { SHARP: 1 / 2, SHARPER: 1 / 4 }[s.str('marble_type')] ?? 1;
  return (p) => wave(5 * sum(p) + s.num('turbulence') * noise(p)) ** root;
};

const magic: Kind = (s) => {
  const [depth, much] = [s.num('noise_depth'), s.num('turbulence') / 5];
  return ([x, y, z]) => {
    const v = [Math.sin((x + y + z) * 5), Math.cos((-x + y - z) * 5), -Math.cos((-x - y + z) * 5)].map((a) => (depth ? a * much : a));
    for (const [into, wave, sign, a, b, c] of MAGIC.slice(0, depth)) v[into] = sign * wave(at(v, 0) * a + at(v, 1) * b + at(v, 2) * c) * much;
    const color = (k: number): number => 0.5 - at(v, k) / (2 * much || 1);
    const rgb: Vec3 = [color(0), color(1), color(2)];
    return { rgb, intensity: sum(rgb) / 3 };
  };
};

const clouds: Kind = (s) => {
  const noise = noiseIn(s, s.num('noise_depth'));
  return s.str('cloud_type') === 'COLOR' ? (p) => ({ intensity: noise(p), rgb: [noise(p), noise([p[1], p[0], p[2]]), noise([p[1], p[2], p[0]])] }) : noise;
};
const stucci: Kind = (s) => {
  const noise = noiseIn(s);
  return s.str('stucci_type') === 'WALL_OUT' ? (p) => 1 - noise(p) : noise;
};

/** The distances to the four nearest points, summed by their weights; or the points' colors, dark or not where two are as far */
const voronoi: Kind = (s) => {
  const weights = [1, 2, 3, 4].map((n) => s.num(`weight_${n}`));
  const all = weights.reduce((x, w) => x + Math.abs(w), 0);
  const [size, strength] = [s.num('noise_scale'), all && s.num('noise_intensity') / all];
  const far = distanceOf(s.str('distance_metric'), s.num('minkovsky_exponent'));
  const mode = s.str('color_mode');
  return (p) => {
    const near = nearest(scale(p, 1 / size), far);
    const value = strength * Math.abs(near.reduce((x, n, i) => x + n.far * at(weights, i), 0));
    if (mode === 'INTENSITY') return value;
    const outline = mode === 'POSITION' ? 1 : Math.min(1, 10 * ((near[1]?.far ?? 0) - (near[0]?.far ?? 0)));
    const much = strength * outline * (mode === 'POSITION_OUTLINE_INTENSITY' ? value : 1);
    const color = (k: number): number => much * near.reduce((x, n, i) => x + at(n.color, k) * Math.abs(at(weights, i)), 0);
    return { intensity: value, rgb: [color(0), color(1), color(2)] };
  };
};

/** Octaves of noise from -1 to 1, each lacunarity times finer and that ** -dimension_max as strong, as each musgrave_type puts them together */
const musgrave: Kind = (s) => {
  const noise = noiseOf(s.str('noise_basis'));
  const [size, type, finer, count, offset, gain, strength] = [s.num('noise_scale'), s.str('musgrave_type'), s.num('lacunarity'), s.num('octaves'), s.num('offset'), s.num('gain'), s.num('noise_intensity')];
  const weaker = finer ** -s.num('dimension_max');
  const [whole, rest] = [Math.floor(count), count % 1];
  return (p) => {
    const octave = (i: number): number => 2 * noise(scale(p, finer ** i / size)) - 1;
    const share = (i: number): number => (i < whole ? 1 : rest) * weaker ** i;
    const last = rest ? whole + 1 : whole;
    if (type === 'FBM' || type === 'MULTIFRACTAL') {
      const many = type === 'MULTIFRACTAL';
      let v = many ? 1 : 0;
      for (let i = 0; i < last; i++) v = many ? v * (octave(i) * share(i) + 1) : v + octave(i) * share(i);
      return v * strength;
    }
    if (type === 'RIDGED_MULTIFRACTAL') {
      let signal = (offset - Math.abs(octave(0))) ** 2;
      let v = signal;
      for (let i = 1; i < whole; i++) {
        signal = (offset - Math.abs(octave(i))) ** 2 * clamp(signal * gain);
        v += signal * weaker ** i;
      }
      return v * strength;
    }
    let v = octave(0) + offset;
    let weight = gain * v;
    for (let i = 1; i < last; i++) {
      const signal = (octave(i) + offset) * share(i);
      if (type === 'HETERO_TERRAIN') v += signal * v;
      else {
        weight = Math.min(1, weight);
        v += weight * signal;
        weight *= gain * signal;
      }
    }
    return v * strength;
  };
};

/** How far from the place the noise is read that moves its x, its y and its z, so that each goes its own way: any three will do */
const APART: Vec3 = [17.3, 41.9, 73.1];
/** Noise at a place that another noise moves */
const distorted: Kind = (s) => {
  const [noise, by] = [noiseOf(s.str('noise_basis')), noiseOf(s.str('noise_distortion'))];
  const [size, much] = [s.num('noise_scale'), s.num('distortion')];
  const way = ([x, y, z]: Vec3, d: number): number => (2 * by([x + d, y + d, z + d]) - 1) * much;
  return (place) => {
    const p = scale(place, 1 / size);
    return 2 * noise([p[0] + way(p, APART[0]), p[1] + way(p, APART[1]), p[2] + way(p, APART[2])]) - 1;
  };
};

/** Any value at each place: three draws of 0, 1/3, 2/3 or 1, multiplied. Blender draws others each time, here a place keeps its own */
const speckled: Kind = () => (p) => [1, 2, 3].reduce((v, n) => (v * Math.floor(4 * cells(scale(p, n * 7919.3)))) / 3, 1);

const KINDS: Record<string, Kind | undefined> = {
  BLEND: blend,
  CLOUDS: clouds,
  DISTORTED_NOISE: distorted,
  IMAGE: imageShade,
  MAGIC: magic,
  MARBLE: marble,
  MUSGRAVE: musgrave,
  NOISE: speckled,
  STUCCI: stucci,
  VORONOI: voronoi,
  WOOD: wood
};

/** What the texture gives at each place, with its colors changed as its settings say */
export function shadeOf(t: Texture): (p: Vec3) => Shade {
  const s = new Settings(t.settings);
  const kind = KINDS[t.type]?.(s);
  if (!kind) return () => ({ value: 0, intensity: 0, rgb: [0, 0, 0], colored: false, alpha: 0 });
  const [contrast, bright, saturation, clamped] = [s.num('contrast'), s.num('intensity'), s.num('saturation'), s.bool('use_clamp')];
  const factors = [s.num('factor_red'), s.num('factor_green'), s.num('factor_blue')];
  const strong = (v: number): number => (v - 0.5) * contrast + bright - 0.5;
  const above = (rgb: Vec3): Vec3 => (clamped ? [Math.max(0, rgb[0]), Math.max(0, rgb[1]), Math.max(0, rgb[2])] : rgb);
  const ramp = s.bool('use_color_ramp') ? t.ramp : undefined;
  return (p) => {
    const raw = kind(p);
    const one = strong(typeof raw === 'number' ? raw : raw.intensity);
    const intensity = clamped ? clamp(one) : one;
    if (ramp) {
      const [r = 0, g = 0, b = 0, alpha = 1] = rampAt(ramp, clamp(one));
      return { value: (r + g + b) / 3, intensity, rgb: [r, g, b], colored: true, alpha };
    }
    if (typeof raw === 'number') return { value: intensity, intensity, rgb: [intensity, intensity, intensity], colored: false, alpha: 0 };
    let rgb = above([strong(raw.rgb[0]) * at(factors, 0), strong(raw.rgb[1]) * at(factors, 1), strong(raw.rgb[2]) * at(factors, 2)]);
    if (saturation !== 1) {
      const out = new Float64Array(3);
      toHsv(...rgb, out);
      fromHsv(at(out, 0), at(out, 1) * saturation, at(out, 2), out);
      rgb = above([at(out, 0), at(out, 1), at(out, 2)]);
    }
    return { value: sum(rgb) / 3, intensity, rgb, colored: true, alpha: raw.alpha ?? 1 };
  };
}
