// Values as they come from Python: references to what lives here, and plain values checked and stored as Blender
// does, where a wrong type fails with the error Blender raises
import { at, f32, type Mat4, type Vec3 } from './math';
import { BpyError } from './scene';

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const pyType = (v: unknown): string =>
  v === null ? 'NoneType' : Array.isArray(v) ? 'list' : typeof v === 'number' ? (Number.isInteger(v) ? 'int' : 'float') : typeof v === 'string' ? 'str' : typeof v === 'boolean' ? 'bool' : 'object';

/** A reference as Python holds it: a handle, the type it shows as, and which item of what the handle names */
export interface Ref {
  h: number;
  t: string;
  i?: number;
  j?: number;
}
/** The reference a value from Python is, if it is one */
export function refOf(v: unknown): Ref | undefined {
  const r = isRecord(v) ? v.$r : undefined;
  if (!isRecord(r) || typeof r.h !== 'number' || typeof r.t !== 'string') return undefined;
  const out: Ref = { h: r.h, t: r.t };
  if (typeof r.i === 'number') out.i = r.i;
  if (typeof r.j === 'number') out.j = r.j;
  return out;
}

export const num = (v: unknown, what: string): number => {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  throw new BpyError('TypeError', `${what} expected a float type, not ${pyType(v)}`);
};
export const int = (v: unknown, what: string): number => {
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  throw new BpyError('TypeError', `${what} expected an int type, not ${pyType(v)}`);
};
export const bool = (v: unknown, what: string): boolean => {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  throw new BpyError('TypeError', `${what} expected True/False or 0/1, not ${pyType(v)}`);
};
export const str = (v: unknown, what: string): string => {
  if (typeof v === 'string') return v;
  throw new BpyError('TypeError', `${what} expected a string type, not ${pyType(v)}`);
};
export const enumOf = <T extends string>(v: unknown, items: readonly T[], what: string): T => {
  const s = str(v, what);
  const hit = items.find((x) => x === s);
  if (hit === undefined) throw new BpyError('TypeError', `${what} enum "${s}" not found in (${items.map((x) => `'${x}'`).join(', ')})`);
  return hit;
};
/** So many 32-bit floats */
export const floats = (v: unknown, n: number, what: string): number[] => {
  if (!Array.isArray(v) || v.length !== n) throw new BpyError('ValueError', `${what} sequences of size ${n} expected`);
  return v.map((x) => f32(num(x, what)));
};
export const vec3 = (v: unknown, what: string): Vec3 => {
  const a = floats(v, 3, what);
  return [at(a, 0), at(a, 1), at(a, 2)];
};
export const vec4 = (v: unknown, what: string): [number, number, number, number] => {
  const a = floats(v, 4, what);
  return [at(a, 0), at(a, 1), at(a, 2), at(a, 3)];
};
/** A 4x4 matrix, or a 3x3 one made 4x4 */
export const matrix = (v: unknown, what: string): Mat4 => {
  if (!Array.isArray(v)) throw new BpyError('TypeError', `${what} expected a Matrix`);
  const rows = v.map((r) => (Array.isArray(r) ? r.map((x) => num(x, what)) : []));
  if (rows.length === 3 && rows.every((r) => r.length === 3)) return [...(rows[0] ?? []), 0, ...(rows[1] ?? []), 0, ...(rows[2] ?? []), 0, 0, 0, 0, 1];
  if (rows.length !== 4 || !rows.every((r) => r.length === 4)) throw new BpyError('ValueError', `${what} expected a 4x4 matrix`);
  return rows.flat();
};
