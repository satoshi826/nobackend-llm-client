// The splines a mesh becomes as a curve: its edges joined end to end, in Blender's order
import { at } from './math';
import type { MeshData } from './mesh';
import { newSpline, newSplinePoint, type Spline } from './scene';
import { Sides } from './sides';

/** The edges without a face, and then those of one face, as chains of vertices; no edge between faces is in one */
function chains(me: MeshData): { vertices: number[]; cyclic: boolean }[] {
  const sides = new Sides(me);
  const edges = Array.from({ length: me.edges.length / 2 }, (_, e): [number, number] => [at(me.edges, e * 2), at(me.edges, e * 2 + 1)]);
  return [0, 1].flatMap((faces) => joined(edges.filter(([a, b]) => sides.usesOf(a, b) === faces)));
}

/**
 * Edges joined end to end. A chain starts with the last edge left, and what goes on at either end is looked for from there
 * to the first edge, then again from the last one, as Blender's results show
 */
function joined(edges: [number, number][]): { vertices: number[]; cyclic: boolean }[] {
  const left = new Set(edges.keys());
  const edgesAt = new Map<number, number[]>();
  edges.forEach((ends, e) => ends.forEach((v) => {
    const there = edgesAt.get(v);
    if (there) there.push(e);
    else edgesAt.set(v, [e]);
  }));
  const chains: { vertices: number[]; cyclic: boolean }[] = [];
  for (let e = edges.length - 1; e >= 0; e--) {
    const [a, b] = edges[e] ?? [0, 0];
    if (!left.delete(e)) continue;
    // From its start back, and from its end on
    const [before, after] = [[a], [b]];
    for (let last = e; ; ) {
      const [front, back] = [before.at(-1) ?? a, after.at(-1) ?? b];
      const near = [front, back].flatMap((v) => edgesAt.get(v) ?? []).filter((k) => left.has(k));
      if (!near.length) break;
      const lower = near.filter((k) => k < last);
      last = Math.max(...(lower.length ? lower : near));
      left.delete(last);
      const [c, d] = edges[last] ?? [0, 0];
      if (c === back || d === back) after.push(c === back ? d : c);
      else before.push(c === front ? d : c);
    }
    const vertices = [...before.reverse(), ...after];
    const cyclic = vertices[0] === vertices.at(-1);
    chains.push({ vertices: cyclic ? vertices.slice(0, -1) : vertices, cyclic });
  }
  return chains;
}

export const meshSplines = (me: MeshData): Spline[] =>
  chains(me).map(({ vertices, cyclic }) => ({
    ...newSpline('POLY', 12),
    points: vertices.map((v) => ({ ...newSplinePoint(), co: [...me.vert(v), 0] })),
    useCyclicU: cyclic,
    useEndpointU: true,
    useSmooth: false
  }));
