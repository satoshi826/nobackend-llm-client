// What a mesh has on its vertices and corners beside its UV maps, color attributes and vertex groups, carried through
// whatever makes one mesh from another: as numbers of the corners, two at a time, in layers beside the UV maps
import { heldColors, shownColors, type ColorAttribute } from './colors';
import { isOwn, SIZES, type Attribute } from './attributes';
import { at, f32 } from './math';
import type { MeshData, UvLayer, VertexGroup } from './mesh';
import type { ShapeKey } from './shapes';

/** What there is to carry, without its numbers */
export interface Carried {
  colors: Omit<ColorAttribute, 'v'>[];
  groups: Omit<VertexGroup, 'w'>[];
  shapes: Omit<ShapeKey, 'co'>[];
  attributes: Omit<Attribute, 'v'>[];
}

/**
 * The layers of a color attribute, half of it in each; of a shape key, x and y in one and z in the other; and of a
 * vertex group: the weight, and whether the vertex is in it
 */
const half = (name: string, i: number): string => `\0${i}${name}`;
const shapeLayer = (name: string, i: number): string => `\0s${i}${name}`;
const attributeLayer = (name: string, i: number): string => `\0a${i}${name}`;
/** The layers of an attribute, two of its numbers in each */
const pairs = ({ type }: Pick<Attribute, 'type'>): number[] => Array.from({ length: Math.ceil(SIZES[type] / 2) }, (_, i) => i);
export const groupLayer = (name: string): string => `\0g${name}`;
/** The vertex group a layer carries */
export const groupOf = (layer: string): string | undefined => (layer.startsWith('\0g') ? layer.slice(2) : undefined);
export const carriedNames = ({ colors, groups, shapes, attributes }: Carried): string[] => [...colors.flatMap(({ name }) => [half(name, 0), half(name, 1)]), ...groups.map((g) => groupLayer(g.name)), ...shapes.flatMap(({ name }) => [shapeLayer(name, 0), shapeLayer(name, 1)]), ...attributes.flatMap((a) => pairs(a).map((i) => attributeLayer(a.name, i)))];
export const isCarried = (layer: string): boolean => layer.startsWith('\0');

/** A script's attributes that corners can carry: one of the edges is not among them */
export const carriedAttributes = (me: MeshData): Attribute[] => me.attributes.filter((a) => isOwn(a) && a.domain !== 'EDGE');

export function carriedLayers(me: MeshData): UvLayer[] {
  return [
    ...me.colors.flatMap((c) => {
      const held = heldColors(c);
      return [0, 1].map((i) => ({ name: half(c.name, i), uv: me.loopVert.flatMap((v, l) => [0, 1].map((k) => at(held, (c.domain === 'POINT' ? v : l) * 4 + i * 2 + k))) }));
    }),
    ...me.groups.map((g) => ({ name: groupLayer(g.name), uv: me.loopVert.flatMap((v) => (at(g.w, v) < 0 ? [0, 0] : [at(g.w, v), 1])) })),
    ...me.shapes.flatMap(({ name, co }) => [
      { name: shapeLayer(name, 0), uv: me.loopVert.flatMap((v) => co.slice(v * 3, v * 3 + 2)) },
      { name: shapeLayer(name, 1), uv: me.loopVert.flatMap((v) => [at(co, v * 3 + 2), 0]) }
    ]),
    ...carriedAttributes(me).flatMap((a) => {
      const n = SIZES[a.type];
      const faces = a.domain === 'FACE' ? me.loopTotal.flatMap((total, f) => Array.from({ length: total }, () => f)) : [];
      const elements = a.domain === 'FACE' ? faces : a.domain === 'POINT' ? me.loopVert : me.loopVert.map((_, l) => l);
      return pairs(a).map((i) => ({ name: attributeLayer(a.name, i), uv: elements.flatMap((x) => [at(a.v, x * n + i * 2), n > i * 2 + 1 ? at(a.v, x * n + i * 2 + 1) : 0]) }));
    })
  ];
}

/** A mixed number as an attribute of a type keeps it */
const kept = (type: Attribute['type'], x: number): number => (type === 'BOOLEAN' ? Number(x > 0.5) : type.startsWith('INT') ? Math.round(x) : f32(x));

/** Makes what was carried again from its layers, which go; a vertex takes the mean of its corners */
export function restoreCarried(out: MeshData, { colors, groups, shapes, attributes }: Carried): void {
  const layer = (name: string): number[] => out.uvLayers.find((l) => l.name === name)?.uv ?? [];
  const ofVertices = (corners: number[], n: number): number[] => {
    const sum = Array.from({ length: out.vertCount * n }, () => 0);
    const count = Array.from({ length: out.vertCount }, () => 0);
    out.loopVert.forEach((v, l) => {
      count[v] = at(count, v) + 1;
      for (let k = 0; k < n; k++) sum[v * n + k] = at(sum, v * n + k) + at(corners, l * n + k);
    });
    return sum.map((x, i) => x / (at(count, Math.floor(i / n)) || 1));
  };
  out.colors = colors.map(({ name, type, domain }) => {
    const [rg = [], ba = []] = [0, 1].map((i) => layer(half(name, i)));
    const corners = Array.from({ length: out.loopCount * 4 }, (_, i) => at(i % 4 < 2 ? rg : ba, Math.floor(i / 4) * 2 + (i % 2)));
    return { name, type, domain, v: shownColors(type, domain === 'CORNER' ? corners : ofVertices(corners, 4)) };
  });
  out.groups = groups.map(({ id, name }) => {
    const v = ofVertices(layer(groupLayer(name)), 2);
    return { id, name, w: Array.from({ length: out.vertCount }, (_, i) => (at(v, i * 2 + 1) > 0 ? f32(at(v, i * 2)) : -1)) };
  });
  out.shapes = shapes.map((k) => {
    const [xy = [], z = []] = [0, 1].map((i) => ofVertices(layer(shapeLayer(k.name, i)), 2));
    return { ...k, co: Array.from({ length: out.vertCount }, (_, v) => [at(xy, v * 2), at(xy, v * 2 + 1), at(z, v * 2)].map(f32)).flat() };
  });
  out.attributes = attributes.map((a) => {
    const n = SIZES[a.type];
    const layers = pairs(a).map((i) => {
      const uv = layer(attributeLayer(a.name, i));
      return a.domain === 'POINT' ? ofVertices(uv, 2) : uv;
    });
    const of = (x: number) => Array.from({ length: n }, (_, k) => kept(a.type, at(layers[Math.floor(k / 2)] ?? [], x * 2 + (k % 2))));
    // A face has what its first corner has
    return { ...a, v: a.domain === 'FACE' ? out.loopStart.flatMap(of) : Array.from({ length: a.domain === 'POINT' ? out.vertCount : out.loopCount }, (_, x) => of(x)).flat() };
  });
  out.uvLayers = out.uvLayers.filter((l) => !isCarried(l.name));
}

/**
 * The mesh with what it carries as layers beside its UV maps, so whatever makes a mesh from it takes them along as it
 * takes UVs, and what puts them back on that mesh
 */
export function carry(me: MeshData): { me: MeshData; restore: (out: MeshData) => MeshData } {
  const { colors, groups, shapes, activeColor, renderColor, activeGroup } = me;
  const attributes = carriedAttributes(me);
  if (!colors.length && !groups.length && !shapes.length && !me.attributes.length) return { me, restore: (out) => out };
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
      return Object.assign(out, { activeColor, renderColor, activeGroup });
    }
  };
}
