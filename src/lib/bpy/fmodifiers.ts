// The modifiers of F-curves: some change which frame of the curve is read, some the value it gives. Each may work in
// part (influence) and only between two frames, coming in and going out over some
import RNA from './fmodifier-rna.json';
import { hash2 } from './geometry/hash';
import { defaultSettings, settingsRna } from './settings';
import { numbered, type FCurve, type FModifier } from './scene';

export const FMODIFIER_RNA = settingsRna(RNA);
export const FMODIFIERS = Object.keys(RNA);
const TITLES: Record<string, string> = { CYCLES: 'Cycles', NOISE: 'Noise', GENERATOR: 'Generator', FNGENERATOR: 'Built-In Function', LIMITS: 'Limits', STEPPED: 'Stepped', ENVELOPE: 'Envelope', SMOOTH: 'Smooth' };

export function newModifier(curve: FCurve, type: string): FModifier {
  const all = (curve.modifiers ??= []);
  const m: FModifier = { type, name: numbered(TITLES[type] ?? type, (n) => all.some((x) => x.name === n)), mute: false, ranged: false, start: 0, end: 0, blendIn: 0, blendOut: 0, partly: false, influence: 1, settings: defaultSettings(FMODIFIER_RNA[type]) };
  all.push(m);
  return m;
}

const num = (m: FModifier, k: string): number => Number(m.settings.get(k));
const on = (m: FModifier, k: string): boolean => m.settings.get(k) === true;
const list = (m: FModifier, k: string): number[] => {
  const v = m.settings.get(k);
  return Array.isArray(v) ? v.map(Number) : [];
};

const cyclesOf = ({ modifiers: [m] = [] }: FCurve): FModifier | undefined => (m?.type === 'CYCLES' && !m.mute && !(m.partly && m.influence < 1) && !m.ranged ? m : undefined);
/** Whether the last key runs on into the first */
export function loops(curve: FCurve): boolean {
  const m = cyclesOf(curve);
  return !!m && !num(m, 'cycles_before') && !num(m, 'cycles_after') && ['mode_before', 'mode_after'].every((k) => String(m.settings.get(k)).startsWith('REPEAT'));
}

/** How much of a modifier there is at a frame */
function share(m: FModifier, frame: number): number {
  const influence = m.partly ? m.influence : 1;
  if (!m.ranged) return influence;
  if (frame < m.start || frame > m.end) return 0;
  if (m.blendIn && frame <= m.start + m.blendIn) return (influence * (frame - m.start)) / m.blendIn;
  if (m.blendOut && frame >= m.end - m.blendOut) return (influence * (m.end - frame)) / m.blendOut;
  return influence;
}

/** Gradient noise in two dimensions, about -0.5 to 0.5, by the hash and the slopes of Cycles (from OSL, BSD licence) */
function noise(x: number, y: number): number {
  const [cx, cy] = [Math.floor(x), Math.floor(y)];
  const [fx, fy] = [x - cx, y - cy];
  const slope = (i: number, j: number) => {
    const h = hash2(cx + i, cy + j) & 7;
    const [a, b] = h < 4 ? [fx - i, fy - j] : [fy - j, fx - i];
    return (h & 1 ? -a : a) + 2 * (h & 2 ? -b : b);
  };
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const mix = (a: number, b: number, t: number) => a + (b - a) * t;
  return 0.3308 * mix(mix(slope(0, 0), slope(1, 0), fade(fx)), mix(slope(0, 1), slope(1, 1), fade(fx)), fade(fy));
}
/** Where the noise is read at its offset: the golden section, as its zeros in Blender show */
const START = 0.618034;
/** The noise of a modifier at a frame, 0 to 1 */
function noiseOf(m: FModifier, frame: number): number {
  const x = (frame - num(m, 'offset')) / (num(m, 'scale') || 1) + START;
  let [sum, weight, part, by] = [0, 0, 1, 1];
  for (let i = 0; i <= num(m, 'depth'); i++) {
    sum += part * noise(x * by, num(m, 'phase') * by);
    weight += part;
    part *= num(m, 'roughness');
    by *= num(m, 'lacunarity');
  }
  return 0.5 + (weight ? sum / weight : 0);
}

/** The frame of the curve that one shows at a frame, and what it adds to the value there */
interface At {
  frame: number;
  add?: number;
}
type Timed = (m: FModifier, frame: number, curve: FCurve, value: (frame: number) => number) => At;
const TIMED: Record<string, Timed | undefined> = {
  CYCLES: (m, t, { keys }, value) => {
    const [first, last] = [keys[0]?.frame ?? 0, keys.at(-1)?.frame ?? 0];
    const length = last - first;
    const after = t > last;
    const mode = String(m.settings.get(after ? 'mode_after' : 'mode_before'));
    const past = after ? t - last : first - t;
    const nth = Math.ceil(past / length);
    const times = num(m, after ? 'cycles_after' : 'cycles_before');
    if (!length || past <= 0 || mode === 'NONE' || (times && nth > times)) return { frame: t };
    // How far into its cycle, from the end it is entered by: up to the whole length, which is the other end
    const into = past - (nth - 1) * length;
    const fromFirst = after !== (mode === 'MIRROR' && nth % 2 === 1);
    return { frame: fromFirst ? first + into : last - into, ...(mode === 'REPEAT_OFFSET' && { add: (after ? nth : -nth) * (value(last) - value(first)) }) };
  },
  LIMITS: (m, t) => ({ frame: Math.min(on(m, 'use_max_x') ? num(m, 'max_x') : Infinity, Math.max(on(m, 'use_min_x') ? num(m, 'min_x') : -Infinity, t)) }),
  STEPPED: (m, t) => {
    if ((on(m, 'use_frame_start') && t < num(m, 'frame_start')) || (on(m, 'use_frame_end') && t > num(m, 'frame_end'))) return { frame: t };
    const [step, offset] = [num(m, 'frame_step'), num(m, 'frame_offset')];
    return { frame: step ? Math.trunc((t - offset) / step) * step + offset : t };
  }
};

/** Nothing where there is no such value */
const FUNCTIONS: Record<string, ((x: number) => number | undefined) | undefined> = {
  SIN: Math.sin, COS: Math.cos, TAN: Math.tan,
  SQRT: (x) => (x > 0 ? Math.sqrt(x) : undefined), LN: (x) => (x > 1 ? Math.log(x) : undefined),
  SINC: (x) => (x ? Math.sin(Math.PI * x) / (Math.PI * x) : 1)
};
type Valued = (m: FModifier, v: number, frame: number) => number;
const VALUED: Record<string, Valued | undefined> = {
  NOISE: (m, v, t) => {
    const by = noiseOf(m, t) * num(m, 'strength');
    const how = m.settings.get('blend_type');
    return how === 'ADD' ? v + by : how === 'SUBTRACT' ? v - by : how === 'MULTIPLY' ? v * by : v + by - num(m, 'strength') / 2;
  },
  GENERATOR: (m, v, t) => {
    const c = list(m, 'coefficients');
    const made = m.settings.get('mode') === 'POLYNOMIAL' ? c.reduceRight((sum, x) => sum * t + x, 0) : c.reduce((product, x, i) => (i % 2 ? product : product * (x * t + (c[i + 1] ?? 0))), 1);
    return on(m, 'use_additive') ? v + made : made;
  },
  FNGENERATOR: (m, v, t) => {
    const f = FUNCTIONS[String(m.settings.get('function_type'))]?.(num(m, 'phase_multiplier') * t + num(m, 'phase_offset'));
    const made = f === undefined ? 0 : num(m, 'amplitude') * f + num(m, 'value_offset');
    return on(m, 'use_additive') ? v + made : made;
  },
  LIMITS: (m, v) => Math.min(on(m, 'use_max_y') ? num(m, 'max_y') : Infinity, Math.max(on(m, 'use_min_y') ? num(m, 'min_y') : -Infinity, v)),
  ENVELOPE: (m, v, t) => {
    const points = m.points ?? [];
    const [first, last] = [points[0], points.at(-1)];
    if (!first || !last) return v;
    const i = points.findLastIndex((p) => p.frame <= t);
    const [a, b] = [points[i] ?? first, points[i + 1] ?? last];
    const u = a === b || b.frame === a.frame ? 0 : Math.max(0, Math.min(1, (t - a.frame) / (b.frame - a.frame)));
    const [low, high] = [a.min + (b.min - a.min) * u, a.max + (b.max - a.max) * u];
    const middle = num(m, 'reference_value');
    const [from, to] = [middle + num(m, 'default_min'), middle + num(m, 'default_max')];
    return low + ((v - from) / (to - from)) * (high - low);
  }
};

/** What a Smooth modifier gives: the values at whole frames, each the mean of those around it, and straight from one to the next */
function smoothed(m: FModifier, value: (frame: number) => number): (frame: number) => number {
  const width = num(m, 'filter_width');
  const spread = num(m, 'sigma') * width;
  const weights = Array.from({ length: 2 * width + 1 }, (_, i) => (spread ? Math.exp(-((i - width) ** 2) / (2 * spread ** 2)) : Number(i === width)));
  const all = weights.reduce((a, b) => a + b, 0);
  const kept = new Map<number, number>();
  const at = (frame: number): number => {
    const v = kept.get(frame) ?? weights.reduce((sum, w, i) => sum + w * value(frame + i - width), 0) / all;
    kept.set(frame, v);
    return v;
  };
  return (t) => {
    const whole = Math.floor(t);
    return whole === t ? at(t) : at(whole) + (at(whole + 1) - at(whole)) * (t - whole);
  };
}

/** What a curve gives through its modifiers. keyed: what it gives by its keys */
export function modified(curve: FCurve, keyed: (frame: number) => number): (frame: number) => number {
  const [first] = curve.modifiers ?? [];
  // Cycles and Smooth work on the keys alone: only where they come first
  const all = (curve.modifiers ?? []).filter((m) => !m.mute && (m === first || (m.type !== 'CYCLES' && m.type !== 'SMOOTH')));
  if (!all.length) return keyed;
  const smooth = first?.type === 'SMOOTH' && !first.mute ? smoothed(first, keyed) : undefined;
  const value = first && smooth ? (t: number) => keyed(t) + (smooth(t) - keyed(t)) * share(first, t) : keyed;
  return (frame) => {
    let [t, add] = [frame, 0];
    // The last says first which frame is read
    for (const m of all.toReversed()) {
      const timed = TIMED[m.type];
      const part = timed ? share(m, frame) : 0;
      if (!timed || !part) continue;
      const to = timed(m, t, curve, value);
      t += (to.frame - t) * part;
      add += (to.add ?? 0) * part;
    }
    let v = value(t) + add;
    for (const m of all) {
      const part = VALUED[m.type] ? share(m, frame) : 0;
      if (part) v += ((VALUED[m.type]?.(m, v, t) ?? v) - v) * part;
    }
    return v;
  };
}
