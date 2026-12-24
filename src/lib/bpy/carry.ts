// What a mesh has on its vertices and corners beside its UV maps, color attributes and vertex groups, carried through
// whatever makes one mesh from another: as numbers of the corners, two at a time, in layers beside the UV maps
import { heldColors, shownColors, type ColorAttribute } from './colors';
import { at, f32 } from './math';
import type { MeshData, UvLayer, VertexGroup } from './mesh';
import type { ShapeKey } from './shapes';

/** What there is to carry, without its numbers */
export interface Carried {
  colors: Omit<ColorAttribute, 'v'>[];
  groups: Omit<VertexGroup, 'w'>[];
  shapes: Omit<ShapeKey, 'co'>[];
}

/**
 * The layers of a color attribute, half of it in each; of a shape key, x and y in one and z in the other; and of a
 * vertex group: the weight, and whether the vertex is in it
 */
const half = (name: string, i: number): string => `\0${i}${name}`;
const shapeLayer = (name: string, i: number): string => `\0s${i}${name}`;
export const groupLayer = (name: string): string => `\0g${name}`;
/** The vertex group a layer carries */
export const groupOf = (layer: string): string | undefined => (layer.startsWith('\0g') ? layer.slice(2) : undefined);
export const carriedNames = ({ colors, groups, shapes }: Carried): string[] => [...colors.flatMap(({ name }) => [half(name, 0), half(name, 1)]), ...groups.map((g) => groupLayer(g.name)), ...shapes.flatMap(({ name }) => [shapeLayer(name, 0), shapeLayer(name, 1)])];
export const isCarried = (layer: string): boolean => layer.startsWith('\0');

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
    ])
  ];
}

/** Makes what was carried again from its layers, which go; a vertex takes the mean of its corners */
export function restoreCarried(out: MeshData, { colors, groups, shapes }: Carried): void {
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
  out.uvLayers = out.uvLayers.filter((l) => !isCarried(l.name));
}

/**
 * The mesh with what it carries as layers beside its UV maps, so whatever makes a mesh from it takes them along as it
 * takes UVs, and what puts them back on that mesh
 */
export function carry(me: MeshData): { me: MeshData; restore: (out: MeshData) => MeshData } {
  const { colors, groups, shapes, activeColor, renderColor, activeGroup } = me;
  if (!colors.length && !groups.length && !shapes.length) return { me, restore: (out) => out };
  const carried = me.copy();
  carried.colors = [];
  carried.groups = [];
  carried.shapes = [];
  carried.uvLayers.push(...carriedLayers(me));
  return {
    me: carried,
    restore(out) {
      restoreCarried(out, { colors, groups, shapes });
      return Object.assign(out, { activeColor, renderColor, activeGroup });
    }
  };
}
