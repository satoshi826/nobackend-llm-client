// Modifiers: the switches all have, and the settings of each type (modifier-rna.json)
import { f32 } from '../math';
import { LAYERS } from '../mod-data-transfer';
import { hookMatrix, hookVertices, resetHook } from '../mod-hook';
import { attributesOf, inputsOf, type SocketAttribute } from '../mod-nodes';
import { firstOr, menuOf } from '../menus';
import { isSmoothByAngle, MODIFIER_RNA, MODIFIERS, NODES } from '../modifiers';
import { missing, titled } from '../rna';
import { BpyError, Collection, Curve, ID, Mesh, NodeGroup, numbered, Obj, Texture, unsupported, type GroupSocket, type Modifier } from '../scene';
import type { PropRna } from '../settings';
import { ASSIGN, bool, decimal, enumOf, floats, int, num, pyType, sequence, str } from '../values';
import { shownValue, socketValue } from './material';
import { flag, matrixProp, type Place, type Prop, type Props, type Struct } from './struct';

/** Blender's class of a modifier type */
export const modifierClass = (type: string): string => `${{ SUBSURF: 'Subsurf', LAPLACIANSMOOTH: 'LaplacianSmooth', UV_WARP: 'UVWarp' }[type] ?? type.split('_').map(titled).join('')}Modifier`;

/** A modifier's properties: its name and switches, and the settings of its type (modifier-rna.json) */
export function modifierProps(type: string): Props<Modifier> {
  const t = modifierClass(type);
  const kept = (value: boolean): Prop<unknown> => ({ get: () => value, set: () => undefined });
  const props: Props<Modifier> = {
    name: { get: (o) => o.name, set: (o, v, p) => (o.name = numbered(str(v, p.what), (n) => p.s.blend.objects.some(({ modifiers }) => modifiers.includes(o) && modifiers.some((m) => m !== o && m.name === n)))) },
    type: { get: (o) => o.type },
    id_data: { get: (o, p) => p.s.id(p.s.blend.objects.find(({ modifiers }) => modifiers.includes(o)) ?? null) },
    show_viewport: flag('showViewport'),
    show_render: flag('showRender'),
    use_apply_on_spline: flag('onSpline'),
    show_in_editmode: kept(true),
    show_on_cage: kept(false),
    show_expanded: kept(true),
    use_pin_to_last: {
      get: isSmoothByAngle,
      set: (o, v, p) => {
        if (bool(v, p.what) !== isSmoothByAngle(o)) throw unsupported(`${t}.use_pin_to_last = ${String(v)}`, 'Leave it as it is; order the modifiers with obj.modifiers.move(from, to).');
      }
    }
  };
  if (type === NODES) Object.assign(props, nodesProps);
  for (const [k, rna] of Object.entries(MODIFIER_RNA[type] ?? {})) {
    const prop = settingProp<Modifier>(k, rna, t, MODIFIERS.get(type)?.fixed[k]);
    props[k] = {
      ...prop,
      set: (o, v, p) => {
        if (v instanceof Obj && v.modifiers.includes(o)) throw new BpyError('TypeError', `${p.what} ID type does not support assignment to itself`);
        prop.set?.(o, v, p);
        // Simple Deform keeps one value for its angle (twist, bend) and its factor (taper, stretch)
        if (type === 'SIMPLE_DEFORM' && (k === 'angle' || k === 'factor')) o.settings.set(k === 'angle' ? 'factor' : 'angle', o.settings.get(k));
        // And Bevel one for its width and its percentage
        if (type === 'BEVEL' && (k === 'width' || k === 'width_pct')) o.settings.set(k === 'width' ? 'width_pct' : 'width', o.settings.get(k));
        if (type === 'CORRECTIVE_SMOOTH' && k === 'rest_source' && v !== 'BIND') o.settings.delete('bound');
        // A hook's new target holds the mesh where it is
        if (type === 'HOOK' && (k === 'object' || k === 'subtarget')) {
          const owner = p.s.blend.objects.find((x) => x.modifiers.includes(o));
          if (owner) resetHook(owner, o.settings);
        }
      }
    };
  }
  if (type === 'HOOK') Object.assign(props, HOOK_PROPS);
  const isBound = { CORRECTIVE_SMOOTH: 'is_bind', SURFACE_DEFORM: 'is_bound', MESH_DEFORM: 'is_bound' }[type];
  if (isBound) props[isBound] = { get: (o) => o.settings.has('bound') };
  if (type === 'DATA_TRANSFER') Object.assign(props, LAYER_PROPS);
  return props;
}

/** Which layers a Data Transfer takes and fills: all of them, or one by its name, which is kept as its number */
const LAYER_PROPS: Props<Modifier> = Object.fromEntries(
  Object.values(LAYERS).flatMap((kind) =>
    (['src', 'dst'] as const).map((end): [string, Prop<Modifier>] => {
      const k = `layers_${kind}_select_${end}`;
      const names = (o: Modifier, p: Place): string[] => {
        const of = end === 'src' ? o.settings.get('object') : p.s.blend.objects.find((x) => x.modifiers.includes(o));
        const me = of instanceof Obj && of.data instanceof Mesh ? of.data.data : undefined;
        return me && kind === 'vgroup' ? me.groups.flatMap((g) => g.name ?? []) : me && kind === 'uv' ? me.uvLayers.map((l) => l.name) : [];
      };
      return [k, {
        get: (o, p) => {
          const v = o.settings.get(k);
          return typeof v === 'number' ? (names(o, p)[v] ?? '') : v;
        },
        set: (o, v, p) => {
          const all = end === 'src' ? ['ALL'] : ['NAME', 'INDEX'];
          const layers = names(o, p);
          const to = enumOf(v, [...all, ...layers], ASSIGN);
          o.settings.set(k, all.includes(to) ? to : layers.indexOf(to));
        }
      }];
    })
  )
);

/** What a hook has beside its settings in modifier-rna.json: the target's place when it was given, and the vertices */
const HOOK_PROPS: Props<Modifier> = {
  matrix_inverse: matrixProp((o) => hookMatrix(o.settings.get('matrix_inverse')), (o, m) => void o.settings.set('matrix_inverse', m.map(f32))),
  vertex_indices: { get: (o, p) => p.bound('Array', hookVertices(o.settings.get('vertex_indices'))) }
};

/** A modifier's methods */
export const modifierMethods = (type: string): Struct<Modifier>['methods'] =>
  type === 'HOOK'
    ? {
        vertex_indices_set: (o, a, kw) => {
          const given = a[0] ?? kw.indices;
          const fn = 'HookModifier.vertex_indices_set(): error with argument 1, "indices" - ';
          if (!Array.isArray(given)) throw new BpyError('TypeError', `${fn} expected a sequence`);
          const indices = given.map((x) => {
            if (typeof x !== 'number' && typeof x !== 'boolean') throw new BpyError('TypeError', `${fn} expected sequence items of type int, not ${pyType(x)}`);
            if (!Number.isInteger(Number(x))) throw new BpyError('TypeError', `${fn} expected sequence items of type int, not float`);
            return Number(x);
          });
          indices.sort((x, y) => x - y);
          if ((indices[0] ?? 0) < 0) throw new BpyError('RuntimeError', 'Error: Negative vertex index in vertex_indices_set');
          const twice = indices.find((x, i) => x === indices[i + 1]);
          if (twice !== undefined) throw new BpyError('RuntimeError', `Error: Duplicate index ${twice} in vertex_indices_set`);
          o.settings.set('vertex_indices', indices);
        }
      }
    : undefined;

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

// Geometry nodes --------------------------------------------------------------------------------------------------

const groupOf = (o: Modifier): NodeGroup | undefined => {
  const g = o.settings.get('node_group');
  return g instanceof NodeGroup ? g : undefined;
};
const nodesProps: Props<Modifier> = {
  node_group: {
    get: (o, p) => p.s.id(groupOf(o) ?? null),
    set: (o, v, p) => {
      if (v !== null && !(v instanceof NodeGroup)) throw new BpyError('TypeError', `${p.what} expected a NodeTree type, not ${pyType(v)}`);
      if (v && v.idname !== 'GeometryNodeTree') throw new BpyError('TypeError', `${p.what} expected a GeometryNodeTree, not a ${v.idname}`);
      const on = p.s.blend.objects.find(({ modifiers }) => modifiers.includes(o));
      if (v && on && !(on.data instanceof Mesh || on.data instanceof Curve)) throw unsupported(`Geometry nodes on "${on.name}", which is no mesh, curve or text`, 'Put the modifier on a mesh object and bring the other object in with an Object Info node.');
      // Smooth by Angle given a group is that modifier no more
      o.settings.delete('angle');
      o.settings.set('node_group', v);
    }
  },
  properties: {
    get: (o, p) => {
      if (isSmoothByAngle(o)) throw unsupported('NodesModifier.properties of Smooth by Angle', 'Set the angle with bpy.ops.object.shade_auto_smooth(angle=…): called again, it changes the modifier that is there.');
      return p.s.ref(o, 'GeometryNodesModifierInterface');
    }
  },
  show_group_selector: { get: () => true, set: () => undefined }
};
/** The sockets of a modifier's group on one side, each a property named by its identifier */
const sockets = (out: boolean, t: string): Struct<Modifier> => ({
  other: (o, name) => {
    const i = groupOf(o)?.sockets.findIndex((s) => s.out === out && s.id === name) ?? -1;
    return i < 0 ? undefined : { get: (_o, p) => p.s.ref(o, t, i) };
  }
});
const socketAt = (o: Modifier, i: number): GroupSocket => {
  const s = groupOf(o)?.sockets[i];
  if (!s) throw new BpyError('ReferenceError', 'StructRNA of type GeometryNodesModifierInterface has been removed');
  return s;
};
const menuAt = (o: Modifier, s: GroupSocket) => {
  const group = s.t === 'MENU' ? groupOf(o) : undefined;
  return group && menuOf(group, s.id);
};
/** The types of socket whose values attributes can hold */
const BY_ATTRIBUTE = new Set(['VALUE', 'INT', 'BOOLEAN', 'VECTOR', 'RGBA', 'ROTATION']);
const attributeAt = (o: Modifier, i: number): SocketAttribute => attributesOf(o.settings).get(socketAt(o, i).id) ?? { name: '', on: false };
const tellAttribute = (o: Modifier, i: number, to: Partial<SocketAttribute>): void => void o.settings.set('attributes', attributesOf(o.settings).set(socketAt(o, i).id, { ...attributeAt(o, i), ...to }));
/** The attribute an input takes its value from, or an output is stored as */
const attributeName: Prop<Modifier> = {
  get: (o, p) => {
    if (!BY_ATTRIBUTE.has(socketAt(o, p.i).t)) throw missing(socketAt(o, p.i).id, 'attribute_name');
    return attributeAt(o, p.i).name;
  },
  set: (o, v, p) => {
    if (!BY_ATTRIBUTE.has(socketAt(o, p.i).t)) throw missing(socketAt(o, p.i).id, 'attribute_name');
    tellAttribute(o, p.i, { name: str(v, p.what) });
  }
};
export const nodesModifierStructs: Record<string, Struct<Modifier>> = {
  GeometryNodesModifierInterface: {
    props: { inputs: { get: (o, p) => p.s.ref(o, 'GeometryNodesInterfaceInputs') }, outputs: { get: (o, p) => p.s.ref(o, 'GeometryNodesInterfaceOutputs') } }
  },
  GeometryNodesInterfaceInputs: sockets(false, 'GeometryNodesInterfaceInput'),
  GeometryNodesInterfaceOutputs: sockets(true, 'GeometryNodesInterfaceOutput'),
  GeometryNodesInterfaceInput: {
    type: (o, { i = 0 }) => socketAt(o, i).id,
    props: {
      name: { get: (o, p) => socketAt(o, p.i).n },
      type: {
        get: (o, p) => (socketAt(o, p.i).t === 'GEOMETRY' ? 'FALLBACK' : attributeAt(o, p.i).on ? 'ATTRIBUTE' : 'VALUE'),
        set: (o, v, p) => tellAttribute(o, p.i, { on: enumOf(v, BY_ATTRIBUTE.has(socketAt(o, p.i).t) ? ['VALUE', 'ATTRIBUTE'] : ['VALUE'], ASSIGN) === 'ATTRIBUTE' })
      },
      value: {
        get: (o, p) => {
          const s = socketAt(o, p.i);
          const v = inputsOf(o.settings).get(s.id) ?? s.d;
          if (v === undefined) throw missing(s.id, 'value');
          const menu = menuAt(o, s);
          return shownValue(s, s.t === 'MENU' ? firstOr(menu, v) : v, p, menu);
        },
        set: (o, v, p) => {
          const s = socketAt(o, p.i);
          const inputs = inputsOf(o.settings);
          const old = inputs.get(s.id) ?? s.d;
          if (old === undefined) throw missing(s.id, 'value');
          o.settings.set('inputs', inputs.set(s.id, socketValue(s, old, v, p, menuAt(o, s))));
        }
      },
      attribute_name: attributeName
    }
  },
  GeometryNodesInterfaceOutput: { type: (o, { i = 0 }) => socketAt(o, i).id, props: { name: { get: (o, p) => socketAt(o, p.i).n }, attribute_name: attributeName } }
};
