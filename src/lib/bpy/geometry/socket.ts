// What a socket holds when nothing is linked to it
import { at, eulerToQuat } from '../math';
import { Collection, ID, Image, Material, Obj, VectorFont } from '../scene';
import { constant, convert, Field } from './field';
import { Closure, List, Thing, type Value } from './node';
import { Bundle, Geo, WIDTH, type Kind } from './set';

const KINDS: Record<string, Kind | undefined> = { VALUE: 'VALUE', INT: 'INT', BOOLEAN: 'BOOLEAN', VECTOR: 'VECTOR', RGBA: 'RGBA', ROTATION: 'ROTATION', MATRIX: 'MATRIX', MENU: 'MENU' };
export const kindOf = (t: string): Kind | undefined => KINDS[t];

/** What a socket holds by itself, as a value */
export function socketValue(t: string, v: unknown): Value {
  const kind = kindOf(t);
  if (t === 'GEOMETRY') return new Geo();
  if (t === 'BUNDLE') return new Bundle();
  if (t === 'CLOSURE') return new Closure();
  if (!kind) return new Thing(typeof v === 'string' || v instanceof ID ? thing(v) : null);
  const list = Array.isArray(v) ? v.map(Number) : [typeof v === 'boolean' ? Number(v) : typeof v === 'number' ? v : 0];
  if (kind === 'ROTATION') return constant(kind, list.length === 4 ? list : eulerToQuat([at(list, 0), at(list, 1), at(list, 2)]));
  if (kind === 'MATRIX' && list.length < 16) return constant(kind, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  return constant(kind, Array.from({ length: WIDTH[kind] }, (_, k) => list[k] ?? (kind === 'RGBA' && k === 3 ? 1 : 0)));
}
const thing = (v: string | ID): Thing['v'] => (typeof v === 'string' || v instanceof Material || v instanceof Obj || v instanceof Collection || v instanceof Image || v instanceof VectorFont ? v : null);

const isValue = (v: unknown): v is Value => v instanceof Geo || v instanceof Field || v instanceof Thing || v instanceof Bundle || v instanceof Closure || v instanceof List;
/** What a socket of a type takes of a value: a field as its kind, anything of another sort as the type's own nothing */
export function fitted(t: string, v: unknown): Value | undefined {
  const kind = kindOf(t);
  if (v instanceof Field) return kind && (kind === 'MENU') === (v.t === 'MENU') ? convert(v, kind) : undefined;
  if (v instanceof Geo) return t === 'GEOMETRY' ? v : undefined;
  if (v instanceof Bundle) return t === 'BUNDLE' ? v : undefined;
  if (v instanceof Closure) return t === 'CLOSURE' ? v : undefined;
  if (v instanceof List) {
    const items = v.items.flatMap((x) => fitted(t, x) ?? []);
    return items.length === v.items.length ? new List(items) : undefined;
  }
  return isValue(v) && !kind && !['GEOMETRY', 'BUNDLE', 'CLOSURE'].includes(t) ? v : undefined;
}
