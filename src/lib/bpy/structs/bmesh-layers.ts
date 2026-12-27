// The layers of a bmesh: what bm.verts.layers, bm.faces.layers and bm.loops.layers add and what an element has in them.
// They are the UV maps, vertex groups, color attributes and attributes of the mesh (../carry.ts)
import { CREASE_EDGE, isBuiltIn, SIZES, type Attribute } from '../attributes';
import { BMFace, BMVert, type BMEdge, type BMesh } from '../bmesh';
import { attributeLayers, colorLayers, groupLayer, layersOf, type CarriedLayer } from '../carry';
import type { ColorAttribute } from '../colors';
import { f32 } from '../math';
import type { VertexGroup } from '../mesh';
import { BpyError, numbered, unsupported } from '../scene';
import { bool, decimal, floats, int, num, str } from '../values';
import { skinRadius, weightOf } from './mesh';
import type { Method } from './struct';

const COLORS: Record<string, ColorAttribute['type']> = { color: 'BYTE_COLOR', float_color: 'FLOAT_COLOR' };
const VALUES: Record<string, Attribute['type']> = { float: 'FLOAT', int: 'INT', bool: 'BOOLEAN', float_vector: 'FLOAT_VECTOR' };
const NAMES: Record<string, string> = { uv: 'Float2', color: 'Col', float_color: 'Color', float: 'Float', int: 'Int', bool: 'Boolean', float_vector: 'Float3' };
const DOMAINS: Record<string, CarriedLayer['domain']> = { verts: 'POINT', faces: 'FACE', loops: 'CORNER' };

/** What a script may put a group's weight in: one past it would need every group up to it */
const MOST_GROUPS = 4096;

const named = (o: BMesh, seq: string, kind: string): string[] => {
  const domain = DOMAINS[seq];
  if (seq === 'edges') return [...o.edgeAttributes.filter((x) => x.type === VALUES[kind]).map((x) => x.name), ...(kind === 'float' && o.creased ? [CREASE_EDGE] : [])];
  if (kind === 'uv') return o.uvLayers;
  if (kind === 'deform') return o.weighted ? [''] : [];
  if (kind === 'skin') return o.skinned ? ['skin_modifier_radius'] : [];
  const of: { name: string; type: string; domain: string }[] = kind in COLORS ? o.carried.colors : o.carried.attributes;
  return of.filter((x) => x.domain === domain && x.type === (COLORS[kind] ?? VALUES[kind])).map((x) => x.name);
};

function add(o: BMesh, seq: string, kind: string, asked: string): string {
  if (seq === 'edges' && kind === 'float' && asked === CREASE_EDGE && !o.creased) {
    o.creased = true;
    return CREASE_EDGE;
  }
  const domain = seq === 'edges' ? 'EDGE' : (DOMAINS[seq] ?? 'CORNER');
  if (kind === 'deform') return ((o.weighted = true), '');
  if (kind === 'skin') return ((o.skinned = true), 'skin_modifier_radius');
  const { colors, attributes } = o.carried;
  const taken = [...o.uvLayers.map((name) => ({ name, domain: 'CORNER' })), ...colors, ...attributes, ...o.edgeAttributes];
  const name = numbered(asked || (NAMES[kind] ?? ''), (n) => taken.some((x) => x.name === n && x.domain === domain));
  if (isBuiltIn(name) || taken.some((x) => x.name === name)) throw unsupported(`A layer of bm.${seq} with the name of another layer of the mesh ("${name}")`, 'Give it a name of its own.');
  if (kind === 'uv') {
    o.uvLayers.push(name);
    for (const f of o.faces.all) f.uv.set(name, Array.from({ length: f.verts.length * 2 }, () => 0));
    return name;
  }
  const [color, type] = [COLORS[kind], VALUES[kind]];
  if (domain === 'EDGE') {
    if (type) o.edgeAttributes.push({ name, type, domain });
    return name;
  }
  if (color && domain !== 'FACE') {
    colors.push({ name, type: color, domain });
    o.begin(colorLayers(name));
  } else if (type) o.addAttribute({ name, type, domain });
  return name;
}

function remove(o: BMesh, seq: string, kind: string, name: string): void {
  const kept = (x: { name: string; domain: string }): boolean => x.name !== name || x.domain !== DOMAINS[seq];
  if (seq === 'edges' && name === CREASE_EDGE) {
    o.creased = false;
    for (const e of o.edges.all) e.crease = 0;
  } else if (seq === 'edges') {
    o.edgeAttributes = o.edgeAttributes.filter((x) => x.name !== name);
    for (const e of o.edges.all) e.held?.delete(name);
  } else if (kind === 'uv') o.uvLayers = o.uvLayers.filter((n) => n !== name);
  else if (kind === 'skin') {
    o.skinned = false;
    for (const v of o.verts.all) v.skin = undefined;
  } else if (kind === 'deform') {
    o.carried.groups = [];
    o.weighted = false;
  } else if (kind in COLORS) o.carried.colors = o.carried.colors.filter(kept);
  else o.carried.attributes = o.carried.attributes.filter(kept);
}

/** How many numbers an edge has in a layer */
function edgeLayer(bm: BMesh, name: string): number {
  const a = bm.edgeAttributes.find((x) => x.name === name);
  if (!a) throw new BpyError('ReferenceError', 'BMesh layer has been removed');
  return SIZES[a.type];
}
export const edgeValueMethods = {
  layer_get: (o, a) => {
    const name = str(a[1], 'name');
    return name === CREASE_EDGE ? [decimal(o.crease)] : decimal(o.held?.get(name) ?? Array.from({ length: edgeLayer(o.bm, name) }, () => 0));
  },
  layer_set: (o, a) => {
    const name = str(a[1], 'name');
    const v = floats(a[2], name === CREASE_EDGE ? 1 : edgeLayer(o.bm, name), 'BMElem[layer]').map(f32);
    if (name === CREASE_EDGE) o.crease = v[0] ?? 0;
    else (o.held ??= new Map()).set(name, v);
  }
} satisfies Record<string, Method<BMEdge>>;

export const layerMethods = {
  layer_names: (o, a) => named(o, str(a[0], 'seq'), str(a[1], 'kind')),
  layer_new: (o, a) => add(o, str(a[0], 'seq'), str(a[1], 'kind'), str(a[2], 'name')),
  layer_remove: (o, a) => remove(o, str(a[0], 'seq'), str(a[1], 'kind'), str(a[2], 'name'))
} satisfies Record<string, Method<BMesh>>;

/** The layers a value is in, two numbers in each, and how many it has */
function placesOf(bm: BMesh, a: unknown[]): { layers: CarriedLayer[]; size: number } {
  const [kind, name] = [str(a[0], 'kind'), str(a[1], 'name')];
  const type = VALUES[kind];
  const names = kind in COLORS ? colorLayers(name) : type ? attributeLayers({ name, type }) : [];
  const layers = layersOf(bm.carried).filter((l) => names.includes(l.name));
  if (!layers.length) throw new BpyError('ReferenceError', 'BMesh layer has been removed');
  return { layers, size: kind in COLORS ? 4 : kind === 'float_vector' ? 3 : 1 };
}
/** An element's numbers in a layer: of a face at its first corner, of a loop at its own */
const read = (o: BMVert | BMFace, corner: number, l: CarriedLayer): number[] => (o instanceof BMVert ? o.bm.ofVert(o, l) : (o.uv.get(l.name)?.slice(corner * 2, corner * 2 + 2) ?? []));

export const valueMethods = {
  layer_get: (o, a, _kw, p) => {
    const { layers, size } = placesOf(o.bm, a);
    return decimal(layers.flatMap((l) => read(o, p.i, l)).slice(0, size).map(f32));
  },
  layer_set: (o, a, _kw, p) => {
    const { layers, size } = placesOf(o.bm, a);
    const given = floats(a[2], size, 'BMElem[layer]');
    const v = a[0] === 'color' ? given.map((x) => f32(Math.round(Math.min(1, Math.max(0, x)) * 255) / 255)) : given;
    layers.forEach((l, i) => {
      const two = [v[i * 2] ?? 0, v[i * 2 + 1] ?? 0];
      if (o instanceof BMVert) o.bm.setOfVert(o, l.name, two);
      else if (p.ref.t === 'BMLoop') o.uv.get(l.name)?.splice(p.i * 2, 2, ...two);
      else o.uv.set(l.name, o.verts.flatMap(() => two));
    });
  }
} satisfies Record<string, Method<BMVert | BMFace>>;

/** What a vertex has in a vertex group: its weight and whether it is in it */
const inGroup = (o: BMVert, g: Omit<VertexGroup, 'w'>): number[] => o.bm.ofVert(o, { name: groupLayer(g), domain: 'POINT', start: () => [0, 0] });
const slot = (v: unknown): number => {
  const i = int(v, 'BMDeformVert[key]');
  if (i < 0) throw new BpyError('KeyError', 'BMDeformVert[key] = x: weight keys cannot be negative');
  if (i >= MOST_GROUPS) throw unsupported(`BMDeformVert[${i}]`, `Use the indices of the object's vertex groups, below ${MOST_GROUPS}.`);
  return i;
};
export const deformMethods = {
  weights: (o) => o.bm.carried.groups.flatMap((g, i) => {
    const [w = 0, isIn = 0] = inGroup(o, g);
    return isIn > 0 ? [[i, decimal(f32(w))]] : [];
  }),
  weight_set: (o, a) => {
    const { groups } = o.bm.carried;
    const i = slot(a[0]);
    while (groups.length <= i) {
      const g = { id: Math.max(0, ...groups.map((x) => x.id)) + 1 };
      groups.push(g);
      o.bm.begin([groupLayer(g)]);
    }
    const g = groups[i];
    if (g) o.bm.setOfVert(o, groupLayer(g), [weightOf(num(a[1], 'BMDeformVert[key]')), 1]);
  },
  weight_del: (o, a) => {
    const g = o.bm.carried.groups[int(a[0], 'BMDeformVert[key]')];
    if (g) o.bm.setOfVert(o, groupLayer(g), [0, 0]);
  }
} satisfies Record<string, Method<BMVert>>;

const skinOf = (o: BMVert) => (o.skin ??= { radius: [0, 0], root: false });
export const skinMethods = {
  skin_get: (o) => [decimal(skinOf(o).radius), skinOf(o).root],
  skin_set: (o, a) => {
    o.skin = { radius: skinRadius(floats(a[0], 2, 'BMVertSkin.radius')), root: bool(a[1], 'BMVertSkin.use_root') };
  }
} satisfies Record<string, Method<BMVert>>;
