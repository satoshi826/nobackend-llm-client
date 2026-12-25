// What a mesh has on its vertices and corners beside its UV maps, color attributes and vertex groups, carried through
// whatever makes one mesh from another: as numbers of the corners, two at a time, in layers beside the UV maps
import { heldColors, shownColors, type ColorAttribute } from './colors';
import { isOwn, SIZES, type Attribute, type Domain } from './attributes';
import { isCarried, UvLayer } from './columns';
import { at, f32, type Vec3 } from './math';
import type { MeshData, VertexGroup } from './mesh';
import type { ShapeKey } from './shapes';

/** What there is to carry, without its numbers */
export interface Carried {
  colors: Omit<ColorAttribute, 'v'>[];
  groups: Omit<VertexGroup, 'w'>[];
  shapes: Omit<ShapeKey, 'co'>[];
  attributes: Omit<Attribute, 'v'>[];
}

/** A layer of the corners' numbers, and what each element of its domain starts with: a vertex its own, a face and a corner theirs */
export interface CarriedLayer {
  name: string;
  domain: Exclude<Domain, 'EDGE'>;
  start: (co: Vec3) => [number, number];
}

const none = (): [number, number] => [0, 0];
/** The layers of an attribute, two of its numbers in each; those of a color attribute start white */
export const attributeLayers = ({ name, type }: Pick<Attribute, 'name' | 'type'>): string[] => Array.from({ length: Math.ceil(SIZES[type] / 2) }, (_, i) => `\0a${i}${name}`);
export const colorLayers = (name: string): string[] => [0, 1].map((i) => `\0${i}${name}`);
/** Of a shape key: x and y in one and z in the other */
const shapeLayers = (name: string): string[] => [0, 1].map((i) => `\0s${i}${name}`);
/** Of a vertex group: the weight, and whether the vertex is in it */
export const groupLayer = ({ id, name = `\0${id}` }: Omit<VertexGroup, 'w'>): string => `\0g${name}`;
/** The vertex group a layer carries */
export const groupOf = (layer: string): string | undefined => (layer.startsWith('\0g') ? layer.slice(2) : undefined);

export const layersOf = ({ colors, groups, shapes, attributes }: Carried): CarriedLayer[] => [
  ...colors.flatMap(({ name, domain }) => colorLayers(name).map((l): CarriedLayer => ({ name: l, domain, start: () => [1, 1] }))),
  ...groups.map((g): CarriedLayer => ({ name: groupLayer(g), domain: 'POINT', start: none })),
  ...shapes.flatMap(({ name }) => shapeLayers(name).map((l, i): CarriedLayer => ({ name: l, domain: 'POINT', start: (co) => (i ? [co[2], 0] : [co[0], co[1]]) }))),
  ...attributes.flatMap((a) => attributeLayers(a).map((l): CarriedLayer => ({ name: l, domain: a.domain === 'EDGE' ? 'CORNER' : a.domain, start: none })))
];

/** A script's attributes that corners can carry: one of the edges is not among them */
export const carriedAttributes = (me: MeshData): Attribute[] => me.attributes.filter((a) => isOwn(a) && a.domain !== 'EDGE');
const carriedOf = (me: MeshData): Carried => ({ colors: me.colors, groups: me.groups, shapes: me.shapes, attributes: carriedAttributes(me) });

/** What a mesh carries: two numbers per element of each layer's domain */
export function carriedValues(me: MeshData): (CarriedLayer & { v: number[] })[] {
  // The i-th two of the n numbers of each element
  const two = (v: ArrayLike<number>, n: number, i: number): number[] => Array.from({ length: Math.floor(v.length / n) }, (_, x) => [at(v, x * n + i * 2), i * 2 + 1 < n ? at(v, x * n + i * 2 + 1) : 0]).flat();
  const all = [
    ...me.colors.flatMap((c) => {
      const held = heldColors(c);
      return colorLayers(c.name).map((_, i) => two(held, 4, i));
    }),
    ...me.groups.map((g) => g.w.flatMap((w) => (w < 0 ? [0, 0] : [w, 1]))),
    ...me.shapes.flatMap(({ name, co }) => shapeLayers(name).map((_, i) => two(co, 3, i))),
    ...carriedAttributes(me).flatMap((a) => attributeLayers(a).map((_, i) => two(a.v, SIZES[a.type], i)))
  ];
  return layersOf(carriedOf(me)).map((l, i) => ({ ...l, v: all[i] ?? [] }));
}

/** The same on the corners */
export function carriedLayers(me: MeshData): UvLayer[] {
  const layers = carriedValues(me);
  const faces = layers.some((l) => l.domain === 'FACE') ? me.loopFaces() : [];
  return layers.map(({ name, domain, v }) => new UvLayer(name, domain === 'CORNER' ? v : Array.from(domain === 'FACE' ? faces : me.loopVert, (x) => [at(v, x * 2), at(v, x * 2 + 1)]).flat()));
}

/** A mixed number as an attribute of a type keeps it */
export const kept = (type: Attribute['type'], x: number): number => (type === 'BOOLEAN' ? Number(x > 0.5) : type.startsWith('INT') ? Math.round(x) : f32(x));

/** Makes what was carried again from its layers, which go; a vertex takes the mean of its corners, or what loose says where it has none */
export function restoreCarried(out: MeshData, { colors, groups, shapes, attributes }: Carried, loose: (v: number, layer: string) => number[] = none): void {
  const layer = (name: string): ArrayLike<number> => out.uvLayers.find((l) => l.name === name)?.uv ?? [];
  const count = Array.from({ length: out.vertCount }, () => 0);
  for (const v of out.loopVert) count[v] = at(count, v) + 1;
  const ofVertices = (name: string): number[] => {
    const corners = layer(name);
    const sum = count.flatMap((n, v) => (n ? [0, 0] : loose(v, name)));
    out.loopVert.forEach((v, l) => {
      for (let k = 0; k < 2; k++) sum[v * 2 + k] = at(sum, v * 2 + k) + at(corners, l * 2 + k);
    });
    return sum.map((x, i) => x / (at(count, Math.floor(i / 2)) || 1));
  };
  // The numbers of an element, n of them, from its layers' twos
  const joined = (names: string[], n: number, domain: Domain): number[] => {
    const layers = names.map((name) => (domain === 'POINT' ? ofVertices(name) : layer(name)));
    const elements = domain === 'FACE' ? [...out.loopStart] : Array.from({ length: domain === 'POINT' ? out.vertCount : out.loopCount }, (_, i) => i);
    // A face has what its first corner has
    return elements.flatMap((x) => Array.from({ length: n }, (_, k) => at(layers[Math.floor(k / 2)] ?? [], x * 2 + (k % 2))));
  };
  out.colors = colors.map((c) => ({ ...c, v: shownColors(c.type, joined(colorLayers(c.name), 4, c.domain)) }));
  out.groups = groups.map((g) => {
    const v = ofVertices(groupLayer(g));
    return { ...g, w: Array.from({ length: out.vertCount }, (_, i) => (at(v, i * 2 + 1) > 0 ? f32(at(v, i * 2)) : -1)) };
  });
  out.shapes = shapes.map((k) => ({ ...k, co: Float32Array.from(joined(shapeLayers(k.name), 3, 'POINT')) }));
  out.attributes = attributes.map((a) => ({ ...a, v: joined(attributeLayers(a), SIZES[a.type], a.domain).map((x) => kept(a.type, x)) }));
  out.uvLayers = out.uvLayers.filter((l) => !isCarried(l.name));
}

/** The vertices on no face */
export function faceless(me: MeshData): number[] {
  const on = new Uint8Array(me.vertCount);
  for (const v of me.loopVert) on[v] = 1;
  return Array.from(on.keys()).filter((v) => !on[v]);
}

/**
 * The mesh with what it carries as layers beside its UV maps, so whatever makes a mesh from it takes them along as it
 * takes UVs, and what puts them back on that mesh
 */
export function carry(me: MeshData): { me: MeshData; restore: (out: MeshData) => MeshData } {
  const { colors, groups, shapes, activeColor, renderColor, activeGroup } = me;
  const attributes = carriedAttributes(me);
  if (!colors.length && !groups.length && !shapes.length && !me.attributes.length) return { me, restore: (out) => out };
  const alone = groups.length ? faceless(me) : [];
  const weighted = new Set(groups.filter((g) => alone.some((v) => at(g.w, v) > 0)).map((g) => g.id));
  const carried = me.copy();
  carried.colors = [];
  carried.groups = [];
  carried.shapes = [];
  carried.attributes = [];
  carried.uvLayers.push(...carriedLayers(me));
  return {
    me: carried,
    restore(out) {
      restoreCarried(out, { colors, groups, shapes, attributes });
      if (weighted.size && faceless(out).length) for (const g of out.groups) if (weighted.has(g.id)) g.partial = true;
      return Object.assign(out, { activeColor, renderColor, activeGroup });
    }
  };
}
