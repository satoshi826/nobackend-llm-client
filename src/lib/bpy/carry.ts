// What a mesh has on its vertices and corners beside its UV maps, color attributes and vertex groups, carried through
// whatever makes one mesh from another: as numbers of the corners, two at a time, in layers beside the UV maps
import { heldColors, shownColors, type ColorAttribute } from './colors';
import { fitted, isOwn, kept, SIZES, type Attribute, type Domain } from './attributes';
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
const ofDomain = (domain: Domain): string => ({ POINT: '\0v', EDGE: '\0a', FACE: '\0f', CORNER: '\0a' })[domain];
/** The layers of an attribute, two of its numbers in each; those of a color attribute start white */
export const attributeLayers = ({ name, type, domain }: Pick<Attribute, 'name' | 'type' | 'domain'>): string[] => Array.from({ length: Math.ceil(SIZES[type] / 2) }, (_, i) => `${ofDomain(domain)}${i}${name}`);
export const colorLayers = ({ name, domain }: Pick<ColorAttribute, 'name' | 'domain'>): string[] => [0, 1].map((i) => `${domain === 'CORNER' ? '\0c' : ofDomain(domain)}${i}${name}`);
/** Of a shape key: x and y in one and z in the other */
const shapeLayers = (name: string): string[] => [0, 1].map((i) => `\0s${i}${name}`);
/** Of a vertex group: the weight, and whether the vertex is in it */
export const groupLayer = ({ id, name = `\0${id}` }: Omit<VertexGroup, 'w'>): string => `\0g${name}`;
/** The vertex group a layer carries */
export const groupOf = (layer: string): string | undefined => (layer.startsWith('\0g') ? layer.slice(2) : undefined);

/** Whether a layer carries what vertices have, the same on all corners of one */
export const isOfVertices = (layer: string): boolean => /^\0[vsg]/.test(layer);

/** Whether a layer carries a script's own values of corners */
export const isOfCorners = (layer: string): boolean => layer.startsWith('\0a');
/** Whether a layer carries colors of corners */
export const isOfColors = (layer: string): boolean => layer.startsWith('\0c');
/** Whether a layer carries what faces have */
export const isOfFaces = (layer: string): boolean => layer.startsWith('\0f');

export const layersOf = ({ colors, groups, shapes, attributes }: Carried): CarriedLayer[] => [
  ...colors.flatMap((c) => colorLayers(c).map((l): CarriedLayer => ({ name: l, domain: c.domain, start: () => [1, 1] }))),
  ...groups.map((g): CarriedLayer => ({ name: groupLayer(g), domain: 'POINT', start: none })),
  ...shapes.flatMap(({ name }) => shapeLayers(name).map((l, i): CarriedLayer => ({ name: l, domain: 'POINT', start: (co) => (i ? [co[2], 0] : [co[0], co[1]]) }))),
  ...attributes.flatMap((a) => attributeLayers(a).map((l): CarriedLayer => ({ name: l, domain: a.domain === 'EDGE' ? 'CORNER' : a.domain, start: none })))
];

/** A script's attributes that corners can carry: one of the edges is not among them */
export const carriedAttributes = (me: MeshData): Attribute[] => me.attributes.filter((a) => isOwn(a) && a.domain !== 'EDGE');
export const carriedOf = (me: MeshData): Carried => ({ colors: me.colors, groups: me.groups, shapes: me.shapes, attributes: carriedAttributes(me) });

/** What a mesh carries: two numbers per element of each layer's domain */
export function carriedValues(me: MeshData): (CarriedLayer & { v: number[] })[] {
  // The i-th two of the n numbers of each element
  const two = (v: ArrayLike<number>, n: number, i: number): number[] => Array.from({ length: Math.floor(v.length / n) }, (_, x) => [at(v, x * n + i * 2), i * 2 + 1 < n ? at(v, x * n + i * 2 + 1) : 0]).flat();
  const all = [
    ...me.colors.flatMap((c) => {
      const held = heldColors(c);
      return colorLayers(c).map((_, i) => two(held, 4, i));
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
  out.colors = [...out.colors, ...colors.map((c) => ({ ...c, v: shownColors(c.type, joined(colorLayers(c), 4, c.domain)) }))];
  out.groups = groups.map((g) => {
    const v = ofVertices(groupLayer(g));
    return { ...g, w: Array.from({ length: out.vertCount }, (_, i) => (at(v, i * 2 + 1) > 0 ? f32(at(v, i * 2)) : -1)) };
  });
  out.shapes = shapes.map((k) => ({ ...k, co: Float32Array.from(joined(shapeLayers(k.name), 3, 'POINT')) }));
  // Those of the edges are there already
  out.attributes = [...out.attributes, ...attributes.map((a) => ({ ...a, v: joined(attributeLayers(a), SIZES[a.type], a.domain).map((x) => kept(a.type, x)) }))];
  // Those of a mesh that is itself carried stay
  const own = new Set(layersOf({ colors, groups, shapes, attributes }).map((l) => l.name));
  out.uvLayers = out.uvLayers.filter((l) => !own.has(l.name));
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
  const own = me.attributes.filter(isOwn);
  if (!colors.length && !groups.length && !shapes.length && !me.attributes.length) return { me, restore: (out) => out };
  const carried = me.copy();
  carried.colors = [];
  carried.groups = [];
  carried.shapes = [];
  carried.attributes = carried.attributes.filter((a) => a.domain === 'EDGE');
  // A vertex on no face has no corner: its values go along as attributes, which every copy of it takes over
  if (faceless(me).length) for (const { name, domain, v } of carriedValues(me)) if (domain === 'POINT') carried.attributes.push({ name, type: 'FLOAT2', domain, v });
  carried.uvLayers.push(...carriedLayers(me));
  return {
    me: carried,
    restore(out) {
      const alone = new Map(out.attributes.map(({ name, v }) => [name, v]));
      restoreCarried(out, { colors, groups, shapes, attributes }, (v, name) => [0, 1].map((k) => at(alone.get(name) ?? [], v * 2 + k)));
      out.uvLayers = out.uvLayers.filter((l) => !isCarried(l.name));
      const names = new Set(own.map((a) => a.name));
      out.attributes = [...own.map(({ name, type, domain }) => out.attributes.find((a) => a.name === name) ?? { name, type, domain, v: [] }), ...out.attributes.filter((a) => !names.has(a.name) && !isCarried(a.name))];
      fitted(out);
      return Object.assign(out, { activeColor, renderColor, activeGroup });
    }
  };
}
