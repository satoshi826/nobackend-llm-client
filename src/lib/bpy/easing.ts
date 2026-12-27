// The ways a key runs on to the next one beside the cubic: Robert Penner's easing equations (BSD licence), as functions
// of the frames since the key (t), its value (b), how much the value changes (c) and in how many frames (d)
import type { Easing, Interpolation, Key } from './scene';

type Ease = (t: number, b: number, c: number, d: number) => number;
/** An ease in, on the way from 0 to 1 in the time from 0 to 1 */
type Unit = (u: number) => number;

const power = (n: number): Unit => (u) => u ** n;
/** 2^(10(u - 1)), from 0 and not from a little above it */
const START = 2 ** -10;
const expo: Unit = (u) => (2 ** (10 * (u - 1)) - START) / (1 - START);
const bounceOut: Unit = (u) => {
  const [n, d] = [7.5625, 2.75];
  if (u < 1 / d) return n * u * u;
  if (u < 2 / d) return n * (u - 1.5 / d) ** 2 + 0.75;
  if (u < 2.5 / d) return n * (u - 2.25 / d) ** 2 + 0.9375;
  return n * (u - 2.625 / d) ** 2 + 0.984375;
};
const UNITS: Partial<Record<Interpolation, Unit>> = {
  LINEAR: (u) => u, SINE: (u) => 1 - Math.cos((u * Math.PI) / 2), QUAD: power(2), CUBIC: power(3), QUART: power(4), QUINT: power(5), EXPO: expo,
  CIRC: (u) => 1 - Math.sqrt(1 - u * u), BOUNCE: (u) => 1 - bounceOut(1 - u)
};
/** What AUTO is: out for those that swing */
const OUT = new Set<Interpolation>(['BACK', 'BOUNCE', 'ELASTIC']);

/** An ease in as an ease in, out, or in to the middle and out from there */
const turned = (unit: Unit, easing: Easing): Ease => {
  const both: Unit = (u) => (u < 0.5 ? unit(2 * u) / 2 : 1 - unit(2 - 2 * u) / 2);
  const f: Unit = easing === 'EASE_IN' ? unit : easing === 'EASE_OUT' ? (u) => 1 - unit(1 - u) : both;
  return (t, b, c, d) => b + c * f(t / d);
};

export function eased(k: Key): Ease {
  const { easing = 'AUTO', interpolation: kind } = k;
  const way = easing !== 'AUTO' ? easing : OUT.has(kind) ? 'EASE_OUT' : 'EASE_IN';
  if (kind === 'ELASTIC') return elastic(k, way);
  if (kind === 'BACK') {
    const s = (k.back ?? BACK) * (way === 'EASE_IN_OUT' ? 1.525 : 1);
    return turned((u) => u * u * ((s + 1) * u - s), way);
  }
  return turned(UNITS[kind] ?? ((u) => u), way);
}
export const [BACK, AMPLITUDE, PERIOD] = [1.70158, 0.8, 4.1];

/** A swing that grows to the next value: of an amplitude in the curve's own units, and a period in frames */
function elastic({ amplitude = AMPLITUDE, period = PERIOD }: Key, way: Easing): Ease {
  return (t, b, c, d) => {
    const p = period || d * (way === 'EASE_IN_OUT' ? 0.45 : 0.3);
    if (!c) return b;
    // One smaller than the change grows to it only near the next value
    const small = amplitude < Math.abs(c);
    const [a, s] = small ? [c, p / 4] : [amplitude, (p / (2 * Math.PI)) * Math.asin(c / amplitude)];
    const size = (away: number) => (small ? Math.max(0, amplitude / Math.abs(c) + (1 - amplitude / Math.abs(c)) * Math.max(0, 1 - away / Math.abs(s))) : 1);
    const unit: Unit = (u) => (u <= 0 ? 0 : u >= 1 ? 1 : -(a / c) * size((1 - u) * d) * 2 ** (10 * (u - 1)) * Math.sin((((u - 1) * d - s) * 2 * Math.PI) / p));
    return turned(unit, way)(t, b, c, d);
  };
}
