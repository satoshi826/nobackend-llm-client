// The nodes that make and change colors
import { at } from '../math';
import { unsupported, type Ramp, type RampStop, type ShaderNode } from '../scene';
import { each, saturate, unknown } from './math';
import type { NodeCall, NodeFn, Outputs } from './node';
import { filled, type Column, type Columns } from './points';

const { abs, floor, max, min } = Math;
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Three numbers of one point, written over at the next */
type Triple = Float64Array;
type Turn = (x: number, y: number, z: number, out: Triple) => void;
const put = (out: Triple, x: number, y: number, z: number): void => {
  out[0] = x;
  out[1] = y;
  out[2] = z;
};

/** Where a color is on the wheel: red, green and blue are a third apart */
function hue(r: number, g: number, b: number, most: number, spread: number): number {
  if (!spread) return 0;
  const h = r === most ? (g - b) / spread : g === most ? 2 + (b - r) / spread : 4 + (r - g) / spread;
  return h < 0 ? h / 6 + 1 : h / 6;
}
export const toHsv: Turn = (r, g, b, out) => {
  const most = max(r, g, b);
  const spread = most - min(r, g, b);
  const s = most ? spread / most : 0;
  put(out, s ? hue(r, g, b, most, spread) : 0, s, most);
};
export const fromHsv: Turn = (h, s, v, out) => {
  const turn = h === 1 ? 0 : h * 6;
  const i = floor(turn);
  const f = turn - i;
  const p = v * (1 - s);
  const q = v * (1 - s * f);
  const t = v * (1 - s * (1 - f));
  if (!s) put(out, v, v, v);
  else if (i === 0) put(out, v, t, p);
  else if (i === 1) put(out, q, v, p);
  else if (i === 2) put(out, p, v, t);
  else if (i === 3) put(out, p, q, v);
  else if (i === 4) put(out, t, p, v);
  else put(out, v, p, q);
};
const toHsl: Turn = (r, g, b, out) => {
  const most = max(r, g, b);
  const least = min(r, g, b);
  const spread = most - least;
  const l = min(1, (most + least) / 2);
  const around = l > 0.5 ? 2 - most - least : most + least;
  put(out, hue(r, g, b, most, spread), around ? spread / around : 0, l);
};
const fromHsl: Turn = (h, s, l, out) => {
  const chroma = (1 - abs(2 * l - 1)) * s;
  const part = (x: number): number => (saturate(x) - 0.5) * chroma + l;
  put(out, part(abs(h * 6 - 3) - 1), part(2 - abs(h * 6 - 2)), part(2 - abs(h * 6 - 4)));
};
const same: Turn = (x, y, z, out) => put(out, x, y, z);
const SEPARATE: Record<string, Turn | undefined> = { RGB: same, HSV: toHsv, HSL: toHsl };
const COMBINE: Record<string, Turn | undefined> = { RGB: same, HSV: fromHsv, HSL: fromHsl };

/** Works a color out from another at every point */
function changed([x, y, z]: Columns, f: (x: number, y: number, z: number, out: Triple, i: number) => void): Columns {
  const n = x.length;
  const out: Columns = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  const t = new Float64Array(3);
  for (let i = 0; i < n; i++) {
    f(x[i] ?? 0, y[i] ?? 0, z[i] ?? 0, t, i);
    out[0][i] = t[0] ?? 0;
    out[1][i] = t[1] ?? 0;
    out[2][i] = t[2] ?? 0;
  }
  return out;
}
const eachOf = (v: Columns, f: (x: number, b: number, c: number) => number, b?: Column, c?: Column): Columns => [each(f, v[0], b, c), each(f, v[1], b, c), each(f, v[2], b, c)];

/** The blends that work on red, green and blue alone: the first color, the second and how much of it */
const BLENDS: Record<string, ((a: number, b: number, t: number) => number) | undefined> = {
  MIX: lerp,
  DARKEN: (a, b, t) => lerp(a, min(a, b), t),
  MULTIPLY: (a, b, t) => lerp(a, a * b, t),
  BURN: (a, b, t) => {
    const by = 1 - t + t * b;
    return by <= 0 ? 0 : saturate(1 - (1 - a) / by);
  },
  LIGHTEN: (a, b, t) => lerp(a, max(a, b), t),
  SCREEN: (a, b, t) => 1 - (1 - t + t * (1 - b)) * (1 - a),
  DODGE: (a, b, t) => {
    const by = 1 - t * b;
    return a === 0 ? 0 : by <= 0 ? 1 : min(1, a / by);
  },
  ADD: (a, b, t) => a + b * t,
  OVERLAY: (a, b, t) => (a < 0.5 ? a * (1 - t + 2 * t * b) : 1 - (1 - t + 2 * t * (1 - b)) * (1 - a)),
  SOFT_LIGHT: (a, b, t) => lerp(a, (1 - a) * a * b + a * (1 - (1 - a) * (1 - b)), t),
  LINEAR_LIGHT: (a, b, t) => a + t * (2 * b - 1),
  DIFFERENCE: (a, b, t) => lerp(a, abs(a - b), t),
  EXCLUSION: (a, b, t) => max(0, lerp(a, a + b - 2 * a * b, t)),
  SUBTRACT: (a, b, t) => a - b * t,
  DIVIDE: (a, b, t) => (b ? lerp(a, a / b, t) : a)
};
/** The blends by hue, saturation and value: each changes the first color's and gives how much of the change is taken */
const HUED: Record<string, ((a: Triple, b: Triple, t: number) => number) | undefined> = {
  HUE: (a, b, t) => {
    a[0] = at(b, 0);
    return b[1] ? t : 0;
  },
  SATURATION: (a, b, t) => {
    if (a[1]) a[1] = lerp(a[1], at(b, 1), t);
    return 1;
  },
  VALUE: (a, b, t) => {
    a[2] = lerp(at(a, 2), at(b, 2), t);
    return 1;
  },
  COLOR: (a, b, t) => {
    put(a, at(b, 0), at(b, 1), at(a, 2));
    return b[1] ? t : 0;
  }
};
function blended(node: ShaderNode, a: Columns, b: Columns, t: Column): Columns {
  const type = String(node.props.get('blend_type'));
  const f = BLENDS[type];
  if (f) return [each(f, a[0], b[0], t), each(f, a[1], b[1], t), each(f, a[2], b[2], t)];
  const change = HUED[type];
  if (!change) throw unknown(node, 'blend_type');
  const [p, q] = [new Float64Array(3), new Float64Array(3)];
  return changed(a, (x, y, z, out, i) => {
    toHsv(x, y, z, p);
    toHsv(b[0][i] ?? 0, b[1][i] ?? 0, b[2][i] ?? 0, q);
    const share = change(p, q, t[i] ?? 0);
    fromHsv(at(p, 0), at(p, 1), at(p, 2), out);
    put(out, lerp(x, at(out, 0), share), lerp(y, at(out, 1), share), lerp(z, at(out, 2), share));
  });
}

function mix(c: NodeCall): Outputs {
  const { node } = c;
  const { props } = node;
  const type = String(props.get('data_type'));
  const held = (v: Column): Column => (props.get('clamp_factor') === true ? each(saturate, v) : v);
  if (type === 'FLOAT') return { Result_Float: each(lerp, c.number('A_Float'), c.number('B_Float'), held(c.number('Factor_Float'))) };
  if (type === 'VECTOR') {
    const [a, b] = [c.vector('A_Vector'), c.vector('B_Vector')];
    const one = held(c.number('Factor_Float'));
    const t = props.get('factor_mode') === 'NON_UNIFORM' ? c.vector('Factor_Vector').map(held) : [one, one, one];
    return { Result_Vector: [each(lerp, a[0], b[0], t[0]), each(lerp, a[1], b[1], t[1]), each(lerp, a[2], b[2], t[2])] };
  }
  if (type !== 'RGBA') throw unsupported(`Baking the node "${node.name}" with data_type = '${type}'`, "Use 'FLOAT', 'VECTOR' or 'RGBA'.");
  const out = blended(node, c.vector('A_Color'), c.vector('B_Color'), held(c.number('Factor_Float')));
  return { Result_Color: props.get('clamp_result') === true ? eachOf(out, saturate) : out };
}

const TENSION = 0.71;
/** How much each of four stops in a row gives between the middle two */
const SPLINES: Record<string, ((t: number) => number[]) | undefined> = {
  // Hermite's curve, whose slope at a stop is a share of the way between the stops beside it
  CARDINAL: (t) => {
    const [out, into] = [TENSION * t * (1 - t) ** 2, TENSION * t * t * (1 - t)];
    const on = t * t * (3 - 2 * t);
    return [-out, 1 - on + into, on + out, -into];
  },
  B_SPLINE: (t) => [(1 - t) ** 3 / 6, (3 * t ** 3 - 6 * t * t + 4) / 6, (-3 * t ** 3 + 3 * t * t + 3 * t + 1) / 6, t ** 3 / 6]
};
/** The color a ramp has at a place between 0 and 1 */
export function rampAt({ stops, interpolation, colorMode }: Ramp, x: number): number[] {
  const after = stops.findIndex((s) => s.position > x);
  const i = after < 0 ? stops.length : after;
  const color = (k: number): RampStop['color'] => stops[min(stops.length - 1, max(0, k))]?.color ?? [];
  const [a, b] = [stops[i - 1], stops[i]];
  // Splines run on to stops of the same colors at 0 and 1
  const [from, to] = [a?.position ?? 0, b?.position ?? 1];
  const t = to > from ? (x - from) / (to - from) : 0;
  if (stops.length === 1) return color(0);
  if (colorMode !== 'RGB') {
    if (!a || !b) return color(i);
    const [into, back] = colorMode === 'HSV' ? [toHsv, fromHsv] : [toHsl, fromHsl];
    const [p, q] = [new Float64Array(3), new Float64Array(3)];
    into(at(a.color, 0), at(a.color, 1), at(a.color, 2), p);
    into(at(b.color, 0), at(b.color, 1), at(b.color, 2), q);
    // The short way round the wheel
    const way = at(q, 0) - at(p, 0);
    const h = at(p, 0) + (way - Math.round(way)) * t;
    back(h - floor(h), lerp(at(p, 1), at(q, 1), t), lerp(at(p, 2), at(q, 2), t), p);
    return [...p, lerp(at(a.color, 3), at(b.color, 3), t)];
  }
  if (interpolation === 'CONSTANT') return color(i - 1);
  const spline = SPLINES[interpolation];
  if (spline) {
    const w = spline(t);
    return [0, 1, 2, 3].map((k) => saturate(w.reduce((sum, s, j) => sum + s * at(color(i - 2 + j), k), 0)));
  }
  const s = interpolation === 'EASE' ? t * t * (3 - 2 * t) : t;
  return [0, 1, 2, 3].map((k) => lerp(at(color(i - 1), k), at(color(i), k), s));
}
/** A ramp as Blender renders it: colors at 256 steps, and what is between them in a line */
function ramp(c: NodeCall): Outputs {
  const { ramp: r } = c.node;
  if (!r) return {};
  const table = Array.from({ length: 257 }, (_, i) => rampAt(r, i / 256));
  const x = c.number('Fac');
  const constant = r.interpolation === 'CONSTANT';
  const part = (k: number): Column => {
    const v = Float32Array.from(table, (color) => color[k] ?? 0);
    return each((f) => {
      const p = saturate(f) * 256;
      const i = floor(p);
      const a = v[i] ?? 0;
      return constant ? a : a + ((v[i + 1] ?? a) - a) * (p - i);
    }, x);
  };
  return { Color: () => [part(0), part(1), part(2)], Alpha: () => part(3) };
}

function hueSaturation(c: NodeCall): Columns {
  const [h, s, v, t] = [c.number('Hue'), c.number('Saturation'), c.number('Value'), c.number('Fac')];
  return changed(c.vector('Color'), (x, y, z, out, i) => {
    toHsv(x, y, z, out);
    const turn = at(out, 0) + (h[i] ?? 0) + 0.5;
    fromHsv(turn - floor(turn), saturate(at(out, 1) * (s[i] ?? 0)), at(out, 2) * (v[i] ?? 0), out);
    const share = t[i] ?? 0;
    put(out, max(0, lerp(x, at(out, 0), share)), max(0, lerp(y, at(out, 1), share)), max(0, lerp(z, at(out, 2), share)));
  });
}

/** The color of light of one wavelength, every 5 nm from 380 on: how the eye sees it (CIE 1931), measured of Blender's. Less than nothing is nothing */
const SPECTRUM: readonly (readonly number[])[] = [
  [0.0005, 0.0007, 0.0014, 0.0025, 0.0047, 0.0077, 0.0142, 0.025, 0.0427, 0.0662, 0.0839, 0.0911, 0.0882, 0.0768, 0.0586, 0.0355, 0.0071, -0.0245, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -0.0513, 0.0474, 0.1568, 0.2749, 0.3989, 0.5247, 0.6474, 0.7603, 0.8579, 0.9349, 0.981, 0.9988, 0.9825, 0.9377, 0.8664, 0.7705, 0.6645, 0.5646, 0.4693, 0.3797, 0.2993, 0.2315, 0.1749, 0.1287, 0.0929, 0.0676, 0.0498, 0.0351, 0.0242, 0.0168, 0.0122, 0.0086, 0.0062, 0.0044, 0.0031, 0.0021, 0.0015, 0.001, 0.0008, 0.0005, 0.0003, 0.0002, 0.0002, 0.0001, 0.0001, 0.0001],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -0.0164, 0.0138, 0.0463, 0.0801, 0.1139, 0.1502, 0.1927, 0.2431, 0.3058, 0.3735, 0.4434, 0.5055, 0.5493, 0.5787, 0.5948, 0.5988, 0.5916, 0.5742, 0.5476, 0.5121, 0.4676, 0.4156, 0.3574, 0.2953, 0.2313, 0.1688, 0.1109, 0.0612, 0.0198, -0.0112],
  [0.0028, 0.0044, 0.0085, 0.0153, 0.0288, 0.0467, 0.0879, 0.1573, 0.2734, 0.44, 0.5865, 0.6866, 0.7386, 0.753, 0.7476, 0.7347, 0.7017, 0.6405, 0.537, 0.431, 0.3319, 0.246, 0.179, 0.1276, 0.088, 0.0561, 0.0258, -0.0017]
];

/** What a body glows in at a temperature: polynomials of ln(T / 1000), fitted to Blender's from 800 to 12000 K, within 0.001 */
const GLOW: readonly (readonly number[])[] = [
  [4.60112, -3.59731, 0.450106, 0.961334, -0.652431, 0.179444, -0.0190768],
  [0.0391648, 1.06185, -0.105945, -0.359802, 0.219946, -0.0530309, 0.00479667],
  [-0.119483, 0.183931, -0.416962, 0.871876, -0.37136, 0.0483902]
];

/** A color from a function of one number for each of red, green and blue */
const threeOf = (x: Column, by: readonly (readonly number[])[], f: (x: number, of: readonly number[]) => number): Columns => {
  const part = (k: number): Column => {
    const of = by[k] ?? [];
    return each((v) => max(0, f(v, of)), x);
  };
  return [part(0), part(1), part(2)];
};
const glow = (t: number, of: readonly number[]): number => {
  const x = Math.log(min(12000, max(800, t)) / 1000);
  let sum = 0;
  for (let i = of.length - 1; i >= 0; i--) sum = sum * x + (of[i] ?? 0);
  return sum;
};
const spectral = (nm: number, of: readonly number[]): number => {
  const p = (nm - 380) / 5;
  // Blender draws the first line on for one step below 380 nm
  if (p <= -1) return 0;
  const i = Math.trunc(p);
  return lerp(of[i] ?? 0, of[i + 1] ?? 0, p - i);
};

export const COLOR_NODES: Record<string, NodeFn> = {
  ShaderNodeRGB: ({ n, node }) => {
    const v = node.outputValue('Color');
    const [r = 0, g = 0, b = 0] = Array.isArray(v) ? v : [];
    return { Color: [filled(n, r), filled(n, g), filled(n, b)] };
  },
  ShaderNodeRGBToBW: (c) => ({ Val: each((r, g, b) => r * 0.2126391 + g * 0.7151691 + b * 0.0721927, ...c.vector('Color')) }),
  ShaderNodeMix: mix,
  ShaderNodeMixRGB: (c) => {
    const out = blended(c.node, c.vector('Color1'), c.vector('Color2'), each(saturate, c.number('Fac')));
    return { Color: c.node.props.get('use_clamp') === true ? eachOf(out, saturate) : out };
  },
  ShaderNodeValToRGB: ramp,
  ShaderNodeGamma: (c) => ({ Color: eachOf(c.vector('Color'), (x, g) => (g === 0 ? 1 : x > 0 ? x ** g : x), c.number('Gamma')) }),
  ShaderNodeBrightContrast: (c) => ({ Color: eachOf(c.vector('Color'), (x, bright, contrast) => max(0, x * (1 + contrast) + bright - contrast / 2), c.number('Bright'), c.number('Contrast')) }),
  ShaderNodeHueSaturation: (c) => ({ Color: hueSaturation(c) }),
  ShaderNodeInvert: (c) => ({ Color: eachOf(c.vector('Color'), (x, t) => lerp(x, 1 - x, t), c.number('Fac')) }),
  ShaderNodeCombineColor: (c) => {
    const f = COMBINE[String(c.node.props.get('mode'))];
    if (!f) throw unknown(c.node, 'mode');
    return { Color: changed([c.number('Red'), c.number('Green'), c.number('Blue')], f) };
  },
  ShaderNodeSeparateColor: (c) => {
    const f = SEPARATE[String(c.node.props.get('mode'))];
    if (!f) throw unknown(c.node, 'mode');
    const [Red, Green, Blue] = changed(c.vector('Color'), f);
    return { Red, Green, Blue };
  },
  ShaderNodeBlackbody: (c) => ({ Color: threeOf(c.number('Temperature'), GLOW, glow) }),
  ShaderNodeWavelength: (c) => ({ Color: threeOf(c.number('Wavelength'), SPECTRUM, spectral) })
};
