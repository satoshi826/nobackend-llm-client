// Compares two states of Blender's (blend.py open)
import { isRecord } from '../../src/lib/parse';

const short = (v: unknown): string => {
  const s = JSON.stringify(v);
  return s.length > 80 ? `${s.slice(0, 80)}…` : s;
};
/** Within float32 noise, and what adds up of it */
const near = (a: unknown, b: unknown): boolean => a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= 1e-4 * Math.max(1, Math.abs(a), Math.abs(b)));

/** The differences, each as `<kind>:<name>/<where>: <a>, not <b>`; an array of numbers has one at most */
export function compareStates(a: unknown, b: unknown): string[] {
  const out: string[] = [];
  const walk = (x: unknown, y: unknown, at: string): void => {
    if (isRecord(x) && isRecord(y)) {
      for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
        const inner = at ? `${at}/${k}` : k;
        if (!(k in x)) out.push(`${inner}: added, ${short(y[k])}`);
        else if (!(k in y)) out.push(`${inner}: gone`);
        else walk(x[k], y[k], inner);
      }
    } else if (Array.isArray(x) && Array.isArray(y)) {
      if (x.length !== y.length) out.push(`${at}: ${x.length} of them, now ${y.length}`);
      else {
        for (const [i, v] of x.entries()) {
          const had = out.length;
          walk(v, y[i], isRecord(v) ? `${at}/${i}` : at);
          if (out.length > had && !isRecord(v)) return;
        }
      }
    } else if (!near(x, y)) out.push(`${at}: ${short(y)}, not ${short(x)}`);
  };
  walk(a, b, '');
  return out;
}
