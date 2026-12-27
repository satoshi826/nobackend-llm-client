// The splines a mesh becomes as a curve: its edges joined end to end, in Blender's order
import { at } from './math';
import { edgeKey, type MeshData } from './mesh';
import { newSpline, newSplinePoint, type Spline } from './scene';

/** The edges without a face, and then those of one face, as chains of vertices; no edge between faces is in one */
function chains(me: MeshData): { vertices: number[]; cyclic: boolean }[] {
  const faces = new Map<number, number>();
  for (let f = 0; f < me.faceCount; f++) {
    const vs = me.faceVerts(f);
    vs.forEach((v, i) => {
      const k = edgeKey(v, at(vs, (i + 1) % vs.length));
      faces.set(k, (faces.get(k) ?? 0) + 1);
    });
  }
  const edges = Array.from({ length: me.edges.length / 2 }, (_, e): [number, number] => [at(me.edges, e * 2), at(me.edges, e * 2 + 1)]);
  return [0, 1].flatMap((count) => {
    const out = [];
    // From the last edge, and from the last to the first again and again, each edge that goes on from an end is added there
    let left = edges.filter(([a, b]) => (faces.get(edgeKey(a, b)) ?? 0) === count).reverse();
    for (let first = left.shift(); first; first = left.shift()) {
      const chain: number[] = [...first];
      for (let before = -1; before !== left.length; ) {
        before = left.length;
        left = left.filter(([a, b]) => {
          const [start, end] = [at(chain, 0), at(chain, chain.length - 1)];
          if (a === end || b === end) chain.push(a === end ? b : a);
          else if (a === start || b === start) chain.unshift(a === start ? b : a);
          else return true;
          return false;
        });
      }
      const cyclic = chain[0] === chain.at(-1);
      out.push({ vertices: cyclic ? chain.slice(0, -1) : chain, cyclic });
    }
    return out;
  });
}

export const meshSplines = (me: MeshData): Spline[] =>
  chains(me).map(({ vertices, cyclic }) => ({
    ...newSpline('POLY', 12),
    points: vertices.map((v) => ({ ...newSplinePoint(), co: [...me.vert(v), 0] })),
    useCyclicU: cyclic,
    useEndpointU: true,
    useSmooth: false
  }));
