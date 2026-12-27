// Custom properties, and those a script sets by name: a group of values of any kind
import { decimal, isRecord, plain, type ID } from './core';
import type { Fields, Rec } from './rec';
import type { BlendWriter } from './writer';

export const T = { string: 0, int: 1, float: 2, array: 5, group: 6, id: 7, double: 8, list: 9, boolean: 10 };
/** Marks the group that a thing's properties are in */
const ROOT = 16;
const words = (v: number): [number, number] => {
  const two = new Int32Array(new Float64Array([v]).buffer);
  return [two[0] ?? 0, two[1] ?? 0];
};

const isInt = (v: unknown): boolean => Number.isInteger(v) && Math.abs(Number(v)) < 2 ** 31;
const several = (f: Fields | undefined): Fields[] => (f ? [f] : []);
/** One value, with what hangs on it. A float that is whole is marked as one (`decimal`) */
function propOf(w: BlendWriter, name: string, marked: unknown): Fields | undefined {
  const v = plain(marked);
  const float = isRecord(marked) && '$f' in marked;
  if (typeof v === 'boolean') return { type: T.boolean, name, data: { val: Number(v) } };
  if (typeof v === 'number') {
    if (!float && isInt(v)) return { type: T.int, name, data: { val: v } };
    const [val, val2] = words(v);
    return { type: T.double, name, data: { val, val2 } };
  }
  if (typeof v === 'string') return stringOf(w, name, v);
  if (Array.isArray(v)) {
    const n = { len: v.length, totallen: v.length };
    if (v.every((x) => typeof x === 'number')) {
      const whole = !float && v.every(isInt);
      return { type: T.array, subtype: whole ? T.int : T.double, name, data: { pointer: w.raw(whole ? Int32Array.from(v) : Float64Array.from(v)) }, ...n };
    }
    if (v.every((x) => typeof x === 'boolean')) return { type: T.array, subtype: T.boolean, name, data: { pointer: w.raw(Uint8Array.from(v, Number)) }, ...n };
    return { type: T.list, name, data: { pointer: w.data('IDProperty', (Array.isArray(marked) ? marked : []).flatMap((x: unknown): Fields[] => several(propOf(w, '', x)))) }, ...n };
  }
  return isRecord(marked) ? groupOf(w, name, propsOf(w, Object.entries(marked))) : undefined;
}
export function stringOf(w: BlendWriter, name: string, v: string): Fields {
  const n = new TextEncoder().encode(v).length + 1;
  return { type: T.string, name, data: { pointer: w.raw(v) }, len: n, totallen: n };
}
const propsOf = (w: BlendWriter, entries: [string, unknown][]): Fields[] => entries.flatMap(([k, v]) => several(propOf(w, k, v)));
export const groupOf = (w: BlendWriter, name: string, all: Fields[]): Fields => ({ type: T.group, name, data: { group: w.listed('IDProperty', all) }, len: all.length });
export const writeProps = (w: BlendWriter, props: Map<string, unknown>): bigint => (props.size ? w.data('IDProperty', { ...groupOf(w, 'user_properties', propsOf(w, [...props])), flag: ROOT }) : 0n);

/** Whom a pointer to an ID leads to */
type Named = (r: Rec | undefined) => ID | null;
function valueOf(p: Rec, idOf?: Named): unknown {
  const d = p.inner('data');
  const bytes = d.raw('pointer').slice().buffer;
  switch (p.num('type')) {
    case T.string:
      return d.line('pointer');
    case T.int:
      return d.num('val');
    case T.boolean:
      return d.num('val') !== 0;
    case T.float:
      return decimal(new Float32Array(new Int32Array([d.num('val')]).buffer)[0]);
    case T.double:
      return decimal(new Float64Array(new Int32Array([d.num('val'), d.num('val2')]).buffer)[0]);
    case T.array:
      switch (p.num('subtype')) {
        case T.int:
          return [...new Int32Array(bytes)];
        case T.boolean:
          return Array.from(new Uint8Array(bytes), Boolean);
        case T.double:
          return decimal([...new Float64Array(bytes)]);
        default:
          return decimal([...new Float32Array(bytes)]);
      }
    case T.group:
      return Object.fromEntries(readGroupProps(p, idOf));
    case T.id:
      return idOf?.(d.id('pointer'));
    case T.list:
      return d.many('pointer').map((x) => valueOf(x, idOf));
    default:
      return undefined;
  }
}
const readGroupProps = (group: Rec, idOf?: Named): [string, unknown][] => group.inner('data').list('group').flatMap((p): [string, unknown][] => {
  const v = valueOf(p, idOf);
  return v === undefined ? [] : [[p.text('name'), v]];
});
/** idOf: where the properties may be IDs, which bpy does not have as custom ones */
export const readProps = (group: Rec | undefined, idOf?: Named): Map<string, unknown> => new Map(group ? readGroupProps(group, idOf) : []);
