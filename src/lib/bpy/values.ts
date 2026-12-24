// Values as they come from Python: references to what lives here, and plain values checked and stored as Blender
// does, where a wrong type fails with the error Blender raises
import { at, f32, type Mat4, type Vec3 } from './math';
import { BpyError, ID, ID_TYPES } from './scene';

/** How an error of setting a property starts */
export const ASSIGN = 'bpy_struct: item.attr = val:';

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const pyType = (v: unknown): string =>
  v === null ? 'NoneType' : Array.isArray(v) ? 'list' : typeof v === 'number' ? (Number.isInteger(v) ? 'int' : 'float') : typeof v === 'string' ? 'str' : typeof v === 'boolean' ? 'bool' : v instanceof ID ? ID_TYPES[v.kind] : 'dict';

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

/** A vector, matrix or array property: Python writes it back through its owner when it changes */
export interface MathValue {
  $m: 'Vector' | 'Euler' | 'Color' | 'Quaternion' | 'Matrix' | 'Floats' | 'Rows' | 'Array';
  /** An Array holds whole numbers or booleans */
  v: number[] | number[][] | boolean[];
  o?: [Ref, string];
  order?: string;
}
export function mathValue(kind: MathValue['$m'], v: MathValue['v'], owner?: [Ref, string], order?: string): MathValue {
  const m: MathValue = { $m: kind, v };
  if (owner) m.o = owner;
  if (order) m.order = order;
  return m;
}

export const num = (v: unknown, what: string): number => {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  throw new BpyError('TypeError', `${what} expected a float type, not ${pyType(v)}`);
};
/** A whole number: a Python float is none, even a whole one, which JSON cannot tell (float: it came as one) */
export const int = (v: unknown, what: string, float = false): number => {
  if (typeof v === 'number' && Number.isInteger(v) && !float) {
    if (v > 0x7fffffff || v < -0x80000000) throw new BpyError('ValueError', `${what} value not in 'int' range ((-2147483647 -1), 2147483647)`);
    return v;
  }
  if (typeof v === 'boolean') return v ? 1 : 0;
  throw new BpyError('TypeError', `${what} expected an int type, not ${float ? 'float' : pyType(v)}`);
};
/** True or False, or the whole numbers 1 and 0 */
export const bool = (v: unknown, what: string, float = false): boolean => {
  if (typeof v === 'boolean') return v;
  if ((v === 0 || v === 1) && !float) return v === 1;
  throw new BpyError('TypeError', `${what} expected True/False or 0/1, not ${float ? 'float' : pyType(v)}`);
};
export const str = (v: unknown, what: string): string => {
  if (typeof v === 'string') return v;
  throw new BpyError('TypeError', `${what} expected a string type, not ${pyType(v)}`);
};
export const enumOf = <T extends string>(v: unknown, items: readonly T[], what: string): T => {
  if (typeof v !== 'string') throw new BpyError('TypeError', `${what} expected a string enum, not ${pyType(v)}`);
  const hit = items.find((x) => x === v);
  if (hit === undefined) throw new BpyError('TypeError', `${what} enum "${v}" not found in (${items.map((x) => `'${x}'`).join(', ')})`);
  return hit;
};
/** A sequence of so many values */
export const sequence = (v: unknown, n: number, what: string): unknown[] => {
  if (!Array.isArray(v)) throw new BpyError('TypeError', `${what} expected a sequence of ${n} items, not ${pyType(v)}`);
  if (v.length !== n) throw new BpyError('ValueError', `${what} sequences of dimension 0 should contain ${n} items, not ${v.length}`);
  return v;
};
/** A float on its way to Python, which JSON would make an int when it is whole; or a list of them */
export const decimal = (v: unknown): unknown => (Array.isArray(v) || (typeof v === 'number' && Number.isInteger(v)) ? { $f: v } : v);
/** A value without those marks, in what it holds too */
export const plain = (v: unknown): unknown => (Array.isArray(v) ? v.map(plain) : !isRecord(v) ? v : '$f' in v ? v.$f : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)])));
/** So many 32-bit floats */
export const floats = (v: unknown, n: number, what: string): number[] =>
  sequence(v, n, what).map((x) => {
    if (typeof x !== 'number' && typeof x !== 'boolean') throw new BpyError('TypeError', `${what} expected sequence items of type float, not ${pyType(x)}`);
    return f32(Number(x));
  });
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

type Class<T> = abstract new (...args: never[]) => T;
/** An ID of a class (Blender's name for it) or None, for a property that points to one */
export const pointer = <T extends ID>(v: unknown, cls: Class<T>, type: string, what: string): T | null => {
  if (v === null || v instanceof cls) return v;
  throw new BpyError('TypeError', `${what} expected a ${type} type, not ${pyType(v)}`);
};
/** An ID a function takes, by the names Blender gives the function and its argument */
export const argument = <T extends ID>(v: unknown, cls: Class<T>, type: string, fn: string, arg: string, n = 1): T => {
  if (v instanceof cls && ID_TYPES[v.kind] === type) return v;
  if (v === undefined) throw new BpyError('TypeError', `${fn}: required parameter "${arg}" not specified`);
  const why = v === null ? `does not support a 'None' assignment ${type} type` : `expected a ${type} type, not ${pyType(v)}`;
  throw new BpyError('TypeError', `${fn}: error with argument ${n}, "${arg}" -  Function.${arg} ${why}`);
};

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export const fromBase64 = (s: string): Uint8Array<ArrayBuffer> => {
  const text = atob(s);
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
};
