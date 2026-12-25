// Modifiers: the switches all have, and the settings of each type (modifier-rna.json)
import { f32 } from '../math';
import { MODIFIER_RNA, MODIFIERS, SMOOTH_BY_ANGLE } from '../modifiers';
import { titled } from '../rna';
import { BpyError, Collection, ID, numbered, Obj, Texture, unsupported, type Modifier } from '../scene';
import type { PropRna } from '../settings';
import { ASSIGN, bool, decimal, enumOf, floats, int, num, pyType, sequence, str } from '../values';
import { flag, onlyAs, type Prop, type Props } from './struct';

/** Blender's class of a modifier type */
export const modifierClass = (type: string): string => `${{ SUBSURF: 'Subsurf', LAPLACIANSMOOTH: 'LaplacianSmooth', UV_WARP: 'UVWarp' }[type] ?? type.split('_').map(titled).join('')}Modifier`;

/** A modifier's properties: its name and switches, and the settings of its type (modifier-rna.json) */
export function modifierProps(type: string): Props<Modifier> {
  const t = modifierClass(type);
  const kept = (value: boolean): Prop<unknown> => ({ get: () => value, set: () => undefined });
  const props: Props<Modifier> = {
    name: { get: (o) => o.name, set: (o, v, p) => (o.name = numbered(str(v, p.what), (n) => p.s.blend.objects.some(({ modifiers }) => modifiers.includes(o) && modifiers.some((m) => m !== o && m.name === n)))) },
    type: { get: (o) => o.type },
    show_viewport: flag('showViewport'),
    show_render: flag('showRender'),
    show_in_editmode: kept(true),
    show_on_cage: kept(false),
    show_expanded: kept(true),
    use_pin_to_last: onlyAs(`${t}.use_pin_to_last`, type === SMOOTH_BY_ANGLE, 'Leave it as it is; order the modifiers with obj.modifiers.move(from, to).')
  };
  for (const [k, rna] of Object.entries(MODIFIER_RNA[type] ?? {})) {
    const prop = settingProp<Modifier>(k, rna, t, MODIFIERS.get(type)?.fixed[k]);
    props[k] = {
      ...prop,
      set: (o, v, p) => {
        if (v instanceof Obj && v.modifiers.includes(o)) throw new BpyError('TypeError', `${p.what} ID type does not support assignment to itself`);
        prop.set?.(o, v, p);
        // Simple Deform keeps one value for its angle (twist, bend) and its factor (taper, stretch)
        if (type === 'SIMPLE_DEFORM' && (k === 'angle' || k === 'factor')) o.settings.set(k === 'angle' ? 'factor' : 'angle', o.settings.get(k));
      }
    };
  }
  return props;
}

/** A setting of a modifier or a constraint. One that must keep Blender's default says what to do instead */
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
      if (v === null || (p.fixed === 'Object' && v instanceof Obj) || (p.fixed === 'Collection' && v instanceof Collection) || (p.fixed === 'Texture' && v instanceof Texture)) return v;
      throw new BpyError('TypeError', `${what} expected a ${p.fixed ?? 'ID'} type, not ${pyType(v)}`);
  }
}
