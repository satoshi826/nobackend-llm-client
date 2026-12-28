// The properties of what has its settings in a table read from Blender: modifiers, constraints, textures and others
import { f32 } from '../math';
import { BpyError, Collection, ID, Image, Obj, Texture, unsupported } from '../scene';
import type { PropRna } from '../settings';
import { ASSIGN, bool, decimal, enumOf, floats, int, num, pyType, sequence, str } from '../values';
import type { Prop } from './struct';

/** A setting of one of them. One that must keep Blender's default says what to do instead */
export const settingProp = <T extends { settings: Map<string, unknown> }>(k: string, rna: PropRna, t: string, only?: string): Prop<T> => ({
  get: (o, p) => {
    const v = o.settings.get(k);
    if (v instanceof ID) return p.s.id(v);
    if (!Array.isArray(v) || rna.flag) return rna.t === 'float' ? decimal(v) : v;
    return p.bound(rna.t !== 'float' ? 'Array' : v.length === 3 ? 'Vector' : 'Floats', rna.t === 'bool' ? v.map((x) => x === true) : v.map(Number));
  },
  set: (o, raw, { what, float: isFloat }) => {
    const v = settingValue(rna, raw, what, isFloat);
    if (only !== undefined && (v instanceof ID || JSON.stringify(v) !== JSON.stringify(rna.d))) throw unsupported(`${t}.${k} other than ${JSON.stringify(rna.d)}`, only);
    o.settings.set(k, v);
  }
});

/** A value for a setting, checked and stored as Blender stores it */
function settingValue(p: PropRna, v: unknown, what: string, isFloat = false): unknown {
  const clamp = (x: number) => Math.min(p.max ?? Infinity, Math.max(p.min ?? -Infinity, x));
  if (Array.isArray(p.d) && !p.flag) {
    const n = p.d.length;
    if (p.t === 'bool') {
      return sequence(v, n, ASSIGN).map((x) => bool(x, what));
    }
    return floats(v, n, ASSIGN).map((x) => (p.t === 'int' ? Math.trunc(clamp(x)) : f32(clamp(x))));
  }
  switch (p.t) {
    case 'bool':
      return bool(v, what, isFloat);
    case 'int':
      return clamp(int(v, what, isFloat));
    case 'float':
      return f32(clamp(num(v, what)));
    case 'str':
      return str(v, what);
    case 'enum': {
      const items = p.items ?? [];
      return p.flag ? [...new Set((Array.isArray(v) ? v : []).map((x) => enumOf(x, items, ASSIGN)))].sort() : enumOf(v, items, ASSIGN);
    }
    case 'ptr':
      if (v === null || (p.fixed === 'Object' && v instanceof Obj) || (p.fixed === 'Collection' && v instanceof Collection) || (p.fixed === 'Texture' && v instanceof Texture) || (p.fixed === 'Image' && v instanceof Image)) return v;
      throw new BpyError('TypeError', `${what} expected a ${p.fixed ?? 'ID'} type, not ${pyType(v)}`);
  }
}
