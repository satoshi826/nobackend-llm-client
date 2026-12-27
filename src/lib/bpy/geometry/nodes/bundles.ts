// Bundles (values under names, carried as one), the bundle a geometry carries along, and one part of a geometry
import { unsupported, type SocketType } from '../../scene';
import { convert, Field, flag } from '../field';
import type { NodeCall, NodeFn, Out, Value } from '../node';
import { Closure, Thing } from '../node';
import { Bundle, Geo } from '../set';
import { kindOf, socketValue } from '../socket';

const isValue = (v: unknown): v is Value => v instanceof Geo || v instanceof Field || v instanceof Thing || v instanceof Bundle || v instanceof Closure;
const own = (sockets: SocketType[]): SocketType[] => sockets.filter((s) => s.id !== '__extend__' && s.id !== 'Bundle');
const bundle = (c: NodeCall, id = 'Bundle'): Bundle => {
  const v = c.raw(id);
  return v instanceof Bundle ? v : new Bundle();
};

/** What a socket of a type takes of a value: a field as its kind, anything of another sort as the type's own nothing */
function fitted(t: string, v: unknown): Value | undefined {
  const kind = kindOf(t);
  if (v instanceof Field) return kind ? convert(v, kind) : undefined;
  if (v instanceof Geo) return t === 'GEOMETRY' ? v : undefined;
  if (v instanceof Bundle) return t === 'BUNDLE' ? v : undefined;
  if (v instanceof Closure) return t === 'CLOSURE' ? v : undefined;
  return isValue(v) && !kind && !['GEOMETRY', 'BUNDLE', 'CLOSURE'].includes(t) ? v : undefined;
}

/** An item by its path, names apart by "/": each but the last is a bundle in the one before */
function itemAt(b: Bundle, path: string[]): unknown {
  const [name = '', ...rest] = path;
  const v = b.items.get(name);
  return rest.length ? (v instanceof Bundle ? itemAt(v, rest) : undefined) : v;
}
/** The same bundle with the item at a path set, or removed when it is undefined */
function withItem(b: Bundle, path: string[], item: unknown): Bundle {
  const [name = '', ...rest] = path;
  const items = new Map(b.items);
  const inner = b.items.get(name);
  if (rest.length) {
    if (item === undefined && !(inner instanceof Bundle)) return b;
    items.set(name, withItem(inner instanceof Bundle ? inner : new Bundle(), rest, item));
  } else if (item === undefined) items.delete(name);
  else items.set(name, item);
  return new Bundle(items);
}
const pathOf = (c: NodeCall): string[] => c.text('Path').split('/');

const TYPES: Record<string, string> = { FLOAT: 'VALUE', INT: 'INT', BOOLEAN: 'BOOLEAN', VECTOR: 'VECTOR', RGBA: 'RGBA', ROTATION: 'ROTATION', MATRIX: 'MATRIX', STRING: 'STRING', MENU: 'MENU', OBJECT: 'OBJECT', IMAGE: 'IMAGE', GEOMETRY: 'GEOMETRY', COLLECTION: 'COLLECTION', MATERIAL: 'MATERIAL', BUNDLE: 'BUNDLE', CLOSURE: 'CLOSURE' };
function typeOf(c: NodeCall): string {
  const t = TYPES[c.prop('socket_type')];
  if (!t) throw unsupported(`The geometry node "${c.node.name}" with socket_type = '${c.prop('socket_type')}'`, `Use one of ${Object.keys(TYPES).join(', ')}.`);
  return t;
}

const PARTS: Record<string, 'mesh' | 'points' | 'curves' | 'instances' | null> = { Mesh: 'mesh', 'Point Cloud': 'points', Curve: 'curves', Instances: 'instances', Volume: null, 'Grease Pencil': null };

export const BUNDLE_NODES: Record<string, NodeFn> = {
  NodeCombineBundle: (c) => ({ Bundle: () => new Bundle(new Map(own(c.node.kind.inputs).map((s): [string, unknown] => [s.n, c.raw(s.id)]))) }),
  NodeSeparateBundle: (c) => Object.fromEntries(own(c.node.kind.outputs).map((s): [string, Out] => [s.id, () => fitted(s.t, bundle(c).items.get(s.n)) ?? socketValue(s.t, s.d)])),
  // Of two items of one name, the first linked stays
  NodeJoinBundle: (c) => ({
    Bundle: () => {
      const all = c.raws('Bundle').flatMap((v) => (v instanceof Bundle ? [v] : []));
      return new Bundle(new Map(all.reverse().flatMap((b) => [...b.items])));
    }
  }),
  NodeStoreBundleItem: (c) => ({ Bundle: () => withItem(bundle(c), pathOf(c), c.raw('Item')) }),
  NodeGetBundleItem: (c) => {
    const t = typeOf(c);
    const found = (): Value | undefined => fitted(t, itemAt(bundle(c), pathOf(c)));
    return {
      Bundle: () => (c.bool('Remove') ? withItem(bundle(c), pathOf(c), undefined) : bundle(c)),
      Item: () => found() ?? socketValue(t, undefined),
      Exists: () => flag(found() !== undefined)
    };
  },
  GeometryNodeSetGeometryBundle: (c) => ({ Geometry: () => c.geo('Geometry').with({ bundle: bundle(c) }) }),
  GeometryNodeGetGeometryBundle: (c) => ({
    Geometry: () => (c.bool('Remove') ? c.geo('Geometry').with({ bundle: undefined }) : c.geo('Geometry')),
    Bundle: () => c.geo('Geometry').bundle ?? new Bundle()
  }),
  GeometryNodeGetGeometryComponent: (c) => {
    const part = (): 'mesh' | 'points' | 'curves' | 'instances' | null => {
      const p = PARTS[c.text('Type')];
      if (p === undefined) throw unsupported(`The geometry node "${c.node.name}" with the type "${c.text('Type')}"`, `Use one of ${Object.keys(PARTS).join(', ')}.`);
      return p;
    };
    const has = (): boolean => {
      const p = part();
      return p !== null && c.geo('Geometry')[p] !== undefined;
    };
    return {
      Geometry: () => {
        const p = part();
        return p && c.bool('Remove') ? c.geo('Geometry').with({ [p]: undefined }) : c.geo('Geometry');
      },
      Component: () => {
        const [g, p] = [c.geo('Geometry'), part()];
        return p && g[p] ? new Geo({ [p]: g[p] }) : new Geo();
      },
      Exists: () => flag(has())
    };
  },
  NodeEvaluateClosure: (c) => {
    let asked: ((name: string) => Value | undefined) | undefined;
    const result = (): ((name: string) => Value | undefined) => {
      const closure = c.raw('Closure');
      const inputs = own(c.node.kind.inputs).filter((s) => s.id !== 'Closure');
      const given = (name: string): Value | undefined => inputs.flatMap((s) => (s.n === name ? [c.raw(s.id)] : []))[0];
      return (asked ??= closure instanceof Closure && closure.call ? closure.call(given) : given);
    };
    return Object.fromEntries(own(c.node.kind.outputs).map((s): [string, Out] => [s.id, () => fitted(s.t, result()(s.n)) ?? socketValue(s.t, s.d)]));
  },
  // Gizmos are handles in Blender's window: here they are no geometry
  GeometryNodeGizmoLinear: () => ({ Transform: new Geo() }),
  GeometryNodeGizmoDial: () => ({ Transform: new Geo() }),
  GeometryNodeGizmoTransform: () => ({ Transform: new Geo() }),
  // The value goes on; the switch only says whether the group shows the output
  NodeEnableOutput: (c) => ({ Value: () => c.raw('Value') })
};
