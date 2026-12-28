// Mesh.attributes and Mesh.color_attributes
import { addAttribute, attributeNames, attributesOf, CREASE_EDGE, domainSize, DOMAINS, isBuiltIn, isDomain, isRequired, isType, removeAttribute, SIZES, type AttributeType, type Domain, type Held } from '../attributes';
import { newColors } from '../colors';
import { f32 } from '../math';
import type { MeshData } from '../mesh';
import { missing } from '../rna';
import { BpyError, numbered, unsupported, type Mesh } from '../scene';
import { ASSIGN, bool, decimal, enumOf, floats, int, num, sequence, str } from '../values';
import { itemOf, places, type List, type Place, type Prop, type Struct } from './struct';

/** A name for a new attribute, a UV map and a color attribute among them */
export const attributeName = (data: MeshData, name: string): string => {
  const names = attributeNames(data);
  return numbered(name || 'Attribute', (n) => names.includes(n));
};


/** Takes a UV map from a mesh, and from what is edited of it */
export function removeUv({ data, edit }: Mesh, i: number): void {
  const [gone] = data.uvLayers.splice(i, 1);
  if (edit && gone) {
    edit.uvLayers = edit.uvLayers.filter((name) => name !== gone.name);
    for (const f of edit.faces.all) f.uv.delete(gone.name);
  }
  const moved = (now: number): number => (now > i ? now - 1 : Math.min(now, data.uvLayers.length - 1));
  data.activeUv = moved(data.activeUv);
  data.renderUv = Math.max(0, moved(data.renderUv));
}

/** What Blender calls a type's attributes, and the property of an element that holds its value */
const KINDS: Record<AttributeType, { title: string; value: 'value' | 'vector' }> = {
  FLOAT: { title: 'Float', value: 'value' },
  INT: { title: 'Int', value: 'value' },
  BOOLEAN: { title: 'Bool', value: 'value' },
  INT8: { title: 'ByteInt', value: 'value' },
  FLOAT2: { title: 'Float2', value: 'vector' },
  INT32_2D: { title: 'Int2', value: 'value' },
  FLOAT_VECTOR: { title: 'FloatVector', value: 'vector' }
};
const ALL_TYPES = ['FLOAT', 'INT', 'BOOLEAN', 'FLOAT_VECTOR', 'FLOAT_COLOR', 'QUATERNION', 'FLOAT4X4', 'STRING', 'INT8', 'INT16_2D', 'INT32_2D', 'FLOAT2', 'FLOAT4', 'BYTE_COLOR'] as const;
/** The normals a script gave the corners, which Blender keeps as numbers of its own */
const CUSTOM_NORMAL = 'custom_normal';
const NORMALS_HINT = 'Read mesh.corner_normals and set mesh.normals_split_custom_set(normals).';
/** Attributes by whose names Blender's modifiers find what is not done here */
const REFUSED: Record<string, string | undefined> = {
  [CUSTOM_NORMAL]: NORMALS_HINT,
  bevel_weight_edge: 'Bevel the edges with bmesh.ops.bevel(bm, geom=edges, …), or by limit_method ANGLE.',
  bevel_weight_vert: 'Bevel the edges with bmesh.ops.bevel(bm, geom=edges, …), or by limit_method ANGLE.'
};

/** An attribute as a reference names it: by its name on its mesh */
class AttributeView {
  readonly mesh: Mesh;
  name: string;
  constructor(mesh: Mesh, name: string) {
    this.mesh = mesh;
    this.name = name;
  }
  get held(): Held {
    if (this.name === CUSTOM_NORMAL) throw unsupported('The data of the attribute custom_normal', NORMALS_HINT);
    const held = attributesOf(this.mesh.data).find((a) => a.name === this.name);
    if (!held) throw new BpyError('ReferenceError', 'StructRNA of type Attribute has been removed');
    return held;
  }
}
const views = new WeakMap<Mesh, Map<string, AttributeView>>();
/** The same one each time, so that two references to an attribute are equal */
function viewOf(mesh: Mesh, name: string): AttributeView {
  const own = views.get(mesh) ?? new Map<string, AttributeView>();
  views.set(mesh, own);
  const view = own.get(name) ?? new AttributeView(mesh, name);
  own.set(name, view);
  return view;
}

const title = (o: AttributeView): string => (o.name === CUSTOM_NORMAL ? 'Short2' : KINDS[o.held.type].title);
const domainOf = (o: AttributeView): Domain => (o.name === CUSTOM_NORMAL ? 'CORNER' : o.held.domain);
const named = (name: string, what: string) => {
  const hint = REFUSED[name];
  if (hint) throw unsupported(what, hint);
};

/** Fails while a mesh is edited, whose layers are those of its bmesh */
export function notEdited({ edit }: Mesh, what: string): void {
  if (edit) throw unsupported(`${what} in edit mode`, "Do it in object mode: bpy.ops.object.mode_set(mode='OBJECT').");
}

function newAttribute(o: Mesh, p: Place, a: unknown[]): unknown {
  notEdited(o, 'Adding an attribute');
  const fn = 'AttributeGroupMesh.new()';
  for (const [i, name] of ['name', 'type', 'domain'].entries()) if (a[i] === undefined || a[i] === null) throw new BpyError('TypeError', `${fn}: required parameter "${name}" not specified`);
  const { data } = o;
  const asked = str(a[0], 'name');
  const type = enumOf(a[1], ALL_TYPES, `${fn}: error with argument 2, "type" - `);
  const domain = enumOf(a[2], [...DOMAINS, 'CURVE', 'INSTANCE', 'LAYER'], `${fn}: error with argument 3, "domain" - `);
  if (!isDomain(domain)) throw new BpyError('RuntimeError', 'Error: Attribute domain not supported by this geometry type');
  named(asked, `The attribute ${asked}`);
  const name = attributeName(data, asked);
  if (type === 'FLOAT_COLOR' || type === 'BYTE_COLOR') {
    if (domain !== 'POINT' && domain !== 'CORNER') throw unsupported(`A color attribute with domain='${domain}'`, "Use domain='POINT' or 'CORNER'.");
    data.colors.push(newColors(data, name, type, domain));
    return p.s.ref(o, 'ColorAttribute', data.colors.length - 1);
  }
  if (!isType(type)) throw unsupported(`An attribute with type='${type}'`, `Supported: ${Object.keys(SIZES).join(', ')}, FLOAT_COLOR, BYTE_COLOR.`);
  if (!addAttribute(data, name, type, domain)) throw unsupported(`The attribute ${name} with type='${type}' and domain='${domain}'`, 'Give it another name.');
  return p.s.ref(viewOf(o, name), 'Attribute');
}

/** Mesh.edge_creases and vertex_creases: the attribute where it is as Subdivision Surface reads it, made first where that is asked */
export function creases(o: Mesh, p: Place, name: string, make = false): unknown {
  const domain = name === CREASE_EDGE ? 'EDGE' : 'POINT';
  const has = () => attributesOf(o.data).some((a) => a.name === name && a.type === 'FLOAT' && a.domain === domain);
  if (make && !has()) notEdited(o, 'Adding an attribute');
  if (!has() && !(make && !attributeNames(o.data).includes(name) && addAttribute(o.data, name, 'FLOAT', domain))) return null;
  return p.s.ref(viewOf(o, name), 'Attribute');
}

/** The color attributes of a mesh */
export const colorAttributes = (o: Mesh, p: Place): List => {
  const { data } = o;
  const ref = (i: number) => (i < data.colors.length ? p.s.ref(o, 'ColorAttribute', i) : null);
  return places(p, data.colors.length, o, 'ColorAttribute', {
    key: (i) => data.colors[i]?.name ?? '',
    ops: {
      new: (a) => newAttribute(o, p, a),
      remove: (_a, raw) => {
        notEdited(o, 'Removing an attribute');
        const i = itemOf(raw[0], 'ColorAttribute');
        if (i < 0 || i >= data.colors.length) throw new BpyError('RuntimeError', 'Error: Attribute not found in this group');
        data.colors.splice(i, 1);
        for (const k of ['activeColor', 'renderColor'] as const) if (data[k] >= i && data[k] > 0) data[k]--;
      },
      active_color: () => ref(data.activeColor),
      active_color_index: () => (data.colors.length ? data.activeColor : -1),
      active_color_name: () => data.colors[data.activeColor]?.name ?? '',
      render_color_index: () => (data.colors.length ? data.renderColor : -1),
      default_color_name: () => data.colors[data.renderColor]?.name ?? '',
      set: (a, raw) => {
        const name = str(a[0], 'name');
        const i = name === 'active_color' ? itemOf(raw[1], 'ColorAttribute') : name.endsWith('_name') ? data.colors.findIndex((c) => c.name === a[1]) : int(a[1], name);
        if (i < 0 || i >= data.colors.length) return;
        if (name.startsWith('active')) data.activeColor = i;
        else data.renderColor = i;
      }
    }
  });
};

/** All attributes of a mesh, the color attributes among the last */
export const attributeList = (o: Mesh, p: Place): List => {
  const { data } = o;
  const names = [...attributeNames(data), ...(data.hasCustomNormals ? [CUSTOM_NORMAL] : [])];
  const color = (name: string) => data.colors.findIndex((c) => c.name === name);
  const { ops } = colorAttributes(o, p);
  const item = (i: number) => {
    const name = names[i];
    if (name === undefined) return null;
    return color(name) >= 0 ? p.s.ref(o, 'ColorAttribute', color(name)) : p.s.ref(viewOf(o, name), 'Attribute');
  };
  return places(p, names.length, o, 'Attribute', {
    item,
    key: (i) => names[i] ?? '',
    ops: {
      ...ops,
      active: () => item(names.indexOf(data.activeAttribute)),
      active_index: () => names.indexOf(data.activeAttribute),
      set: (a, raw) => {
        if (a[0] === 'active') data.activeAttribute = a[1] instanceof AttributeView ? a[1].name : (data.colors[itemOf(raw[1], 'ColorAttribute')]?.name ?? '');
        else if (a[0] === 'active_index') data.activeAttribute = names[int(a[1], 'active_index')] ?? '';
        else ops?.set?.(a, raw);
      },
      remove: (a, raw) => {
        const [view] = a;
        if (!(view instanceof AttributeView)) {
          ops?.remove?.(a, raw);
          return;
        }
        const { name } = view;
        notEdited(o, 'Removing an attribute');
        if (isRequired(name)) throw new BpyError('RuntimeError', 'Error: Attribute is required and cannot be removed');
        const uv = data.uvLayers.findIndex((l) => l.name === name);
        if (name === CUSTOM_NORMAL) data.customNormals = [];
        else if (uv >= 0) removeUv(o, uv);
        else removeAttribute(data, name);
      },
      domain_size: (a) => domainSize(data, enumOf(a[0], DOMAINS, 'AttributeGroupMesh.domain_size(): error with argument 1, "domain" - '))
    }
  });
};

/** The values of an attribute from Python, as its type keeps them */
function valuesOf(type: AttributeType, given: unknown, n: number, what: string, float = false): number[] {
  if (type === 'BOOLEAN') return (n === 1 && !Array.isArray(given) ? [given] : sequence(given, n, what)).map((x) => Number(bool(x, what, float)));
  if (type.startsWith('INT')) return (n === 1 && !Array.isArray(given) ? [given] : sequence(given, n, what)).map((x) => int(x, what, float));
  return n === 1 && !Array.isArray(given) ? [f32(num(given, what))] : floats(given, n, what);
}
const put = ({ v }: Held, from: number, values: number[]): void => {
  for (const [i, x] of values.entries()) {
    if (typeof v[from + i] === 'boolean') v[from + i] = x !== 0;
    else v[from + i] = x;
  }
};
const value = (name: 'value' | 'vector'): Prop<AttributeView> => ({
  get: (o, p) => {
    const { type, v } = o.held;
    if (KINDS[type].value !== name) throw missing(`${title(o)}AttributeValue`, name);
    const n = SIZES[type];
    const own = Array.from({ length: n }, (_, k) => v[p.i * n + k] ?? 0);
    if (name === 'vector') return p.bound('Vector', own.map(Number));
    return n > 1 ? p.bound('Array', own.map(Number)) : type === 'FLOAT' ? decimal(own[0]) : type === 'BOOLEAN' ? Boolean(own[0]) : own[0];
  },
  set: (o, given, p) => {
    const { held } = o;
    if (KINDS[held.type].value !== name) throw missing(`${title(o)}AttributeValue`, name);
    put(held, p.i * SIZES[held.type], valuesOf(held.type, given, SIZES[held.type], `${ASSIGN} ${title(o)}AttributeValue.${name}`, p.float));
  }
});

export const attributeStructs = {
  Attribute: {
    type: (o) => `${title(o)}Attribute`,
    props: {
      name: {
        get: (o) => o.name,
        set: (o, given, p) => {
          const { data } = o.mesh;
          const own = [...data.uvLayers, ...data.attributes].find((a) => a.name === o.name);
          if (!own || isBuiltIn(o.name)) throw new BpyError('AttributeError', `bpy_struct: attribute "name" from "${title(o)}Attribute" is read-only`);
          const asked = str(given, p.what);
          named(asked, `The attribute ${asked}`);
          if (!asked || (asked !== o.name && attributeNames(data).includes(asked))) throw unsupported(`Renaming an attribute to '${asked}', which another has`, 'Remove that one first, or give it another name.');
          views.get(o.mesh)?.delete(o.name);
          own.name = o.name = asked;
          views.get(o.mesh)?.set(asked, o);
        }
      },
      data_type: { get: (o) => (o.name === CUSTOM_NORMAL ? 'INT16_2D' : o.held.type) },
      domain: { get: domainOf },
      is_internal: { get: (o) => o.name.startsWith('.') },
      is_required: { get: (o) => isRequired(o.name) }
    },
    lists: {
      data: (o, p) => {
        const own = (attr: unknown, way: 'get' | 'set'): Held => {
          const { held } = o;
          if (attr !== KINDS[held.type].value) throw new BpyError('AttributeError', `foreach_${way}(..) '${title(o)}Attribute.data[...]' elements have no attribute '${String(attr)}'`);
          return held;
        };
        return places(p, domainSize(o.mesh.data, domainOf(o)), o, 'AttributeValue', {
          ops: {
            foreach_get: (a) => {
              const { type, v } = own(a[0], 'get');
              return type.startsWith('FLOAT') ? decimal([...v]) : type === 'BOOLEAN' ? Array.from<unknown, boolean>(v, Boolean) : [...v];
            },
            foreach_set: (a) => {
              const held = own(a[0], 'set');
              if (!Array.isArray(a[1]) || a[1].length !== held.v.length) throw new BpyError('RuntimeError', 'internal error setting the array');
              put(held, 0, valuesOf(held.type, a[1], held.v.length, 'foreach_set(attr, seq)'));
            }
          }
        });
      }
    }
  },
  AttributeValue: { type: (o) => `${title(o)}AttributeValue`, props: { value: value('value'), vector: value('vector') } }
} satisfies Record<string, Struct<AttributeView>>;
