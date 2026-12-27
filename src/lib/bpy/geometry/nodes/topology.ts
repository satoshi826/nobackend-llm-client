// The nodes that look up what meets what by its number: the corners, edges and points of a face, a vertex, an edge or a
// curve, one of them picked by its place in an order, and the way back
import { at } from '../../math';
import { edgeKey, type MeshData } from '../../mesh';
import { ctxOf, Field, INDEX, pick, type Ctx } from '../field';
import type { NodeCall, NodeFn } from '../node';
import { rowOf, type Comp, type Domain, type Kind } from '../set';

/** An index input: the element at hand where nothing is linked to it */
export const indexOf = (c: NodeCall, id: string): Field => (c.linked(id) ? c.field(id) : INDEX);

/** Which elements of a domain meet each element of another */
type Meeting = (comp: Comp) => number[][] | undefined;

const ofMesh = (work: (me: MeshData) => number[][]): Meeting => (comp) => (comp.k === 'MESH' ? work(comp.mesh.me) : undefined);
/** The numbers of a row by what each belongs to */
function gathered(n: number, of: ArrayLike<number>, number: (i: number) => number = (i) => i): number[][] {
  const out: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < of.length; i++) out[at(of, i)]?.push(number(i));
  return out;
}
/** For each corner, the edge from it to the next corner of its face */
function edgeAfter(me: MeshData): number[] {
  const edges = new Map(Array.from({ length: me.edges.length / 2 }, (_, e): [number, number] => [edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1)), e]));
  return Array.from({ length: me.faceCount }, (_, f) => me.faceVerts(f)).flatMap((verts) => verts.map((v, i) => edges.get(edgeKey(v, at(verts, (i + 1) % verts.length))) ?? 0));
}
const run = (from: number, n: number): number[] => Array.from({ length: n }, (_, i) => from + i);
const cornersOfVertex = ofMesh((me) => gathered(me.vertCount, me.loopVert));
const cornersOfEdge = ofMesh((me) => gathered(me.edges.length / 2, edgeAfter(me)));
const cornersOfFace = ofMesh((me) => Array.from(me.loopStart, (s, f) => run(s, at(me.loopTotal, f))));
const edgesOfVertex = ofMesh((me) => gathered(me.vertCount, me.edges, (i) => i >> 1));
const pointsOfCurve: Meeting = (comp) => (comp.k === 'CURVE' ? Array.from({ length: comp.curves.curveCount }, (_, i) => run(at(comp.curves.offsets, i), at(comp.curves.offsets, i + 1) - at(comp.curves.offsets, i))) : undefined);

/** A field that says something of the element whose number an index field gives; zeros where the part has none to look
 * up in, or no element of that number */
const lookup = (index: Field, work: (comp: Comp, ctx: Ctx) => { n: number; of: (which: number, i: number) => number } | undefined, t: Kind = 'INT'): Field =>
  new Field(t, (ctx) => {
    ctx.missed ||= !ctx.comp;
    const from = ctx.comp && work(ctx.comp, ctx);
    if (!from) return { t, n: 1, a: rowOf(t, 1) };
    const which = index.at(ctx);
    return {
      t,
      n: ctx.n,
      a: rowOf(t, ctx.n).map((_, i) => {
        const w = pick(which, i);
        return w >= 0 && w < from.n ? from.of(w, i) : 0;
      })
    };
  });

const wrapped = (i: number, n: number): number => ((i % n) + n) % n;

/** Those that meet an element, in the order of their weights: the one at a place in that order, counted round, and how many there are */
const oneOf = (index: string, meeting: Meeting, domain: Domain, out: string): NodeFn => (c) => {
  const which = indexOf(c, index);
  const [weights, place] = [c.field('Weights'), c.field('Sort Index')];
  return {
    [out]: lookup(which, (comp, ctx) => {
      const all = meeting(comp);
      if (!all) return undefined;
      const [w, places] = [weights.at(ctxOf(comp, domain)), place.at(ctx)];
      const sorted = w.n === 1 ? all : all.map((some) => some.toSorted((a, b) => pick(w, a) - pick(w, b)));
      return {
        n: all.length,
        of: (e, i) => {
          const some = sorted[e] ?? [];
          return some[wrapped(pick(places, i), some.length)] ?? 0;
        }
      };
    }),
    Total: lookup(which, (comp) => {
      const all = meeting(comp);
      return all && { n: all.length, of: (e) => all[e]?.length ?? 0 };
    })
  };
};

/** What a mesh says of the corner an index field names */
const ofCorner = (c: NodeCall, work: (me: MeshData, ctx: Ctx) => (corner: number, i: number) => number): Field =>
  lookup(indexOf(c, 'Corner Index'), (comp, ctx) => (comp.k === 'MESH' ? { n: comp.mesh.me.loopCount, of: work(comp.mesh.me, ctx) } : undefined));
/** The corner a number of corners on in the same face, counted round */
const cornerOn = (me: MeshData): ((corner: number, by: number) => number) => {
  const faces = me.loopFaces();
  return (l, by) => {
    const f = at(faces, l);
    const s = at(me.loopStart, f);
    return s + wrapped(l - s + by, at(me.loopTotal, f));
  };
};

const ofPoint = (c: NodeCall, work: (offsets: Int32Array, curve: number, point: number) => number): Field =>
  lookup(indexOf(c, 'Point Index'), (comp) => {
    if (comp.k !== 'CURVE') return undefined;
    const { offsets, pointCount } = comp.curves;
    const curves = pointsOfCurve(comp)?.flatMap((points, i) => points.map(() => i)) ?? [];
    return { n: pointCount, of: (p) => work(offsets, at(curves, p), p) };
  });

/** Offset Point in Curve: past the end of an open curve there is no point to go to, and the number is counted on over all points */
function pointOn(c: NodeCall): Record<string, Field> {
  const [index, by] = [indexOf(c, 'Point Index'), c.field('Offset')];
  const on = (t: Kind, of: (to: number, valid: boolean, n: number) => number): Field =>
    new Field(t, (ctx) => {
      const { comp } = ctx;
      ctx.missed ||= !comp;
      if (comp?.k !== 'CURVE' || !comp.curves.pointCount) return { t, n: 1, a: rowOf(t, 1) };
      const { offsets, pointCount: n, attrs } = comp.curves;
      const cyclic = attrs.get('cyclic')?.a;
      const curves = pointsOfCurve(comp)?.flatMap((points, i) => points.map(() => i)) ?? [];
      const [points, steps] = [index.at(ctx), by.at(ctx)];
      return {
        t,
        n: ctx.n,
        a: rowOf(t, ctx.n).map((_, i) => {
          // A number no point has goes on from the first or the last one, and is no valid offset
          const p = Math.min(n - 1, Math.max(0, pick(points, i)));
          const there = p === pick(points, i);
          const curve = at(curves, p);
          const [from, end] = [at(offsets, curve), at(offsets, curve + 1)];
          const to = p + pick(steps, i);
          return cyclic?.[curve] ? of(from + wrapped(to - from, end - from), there, n) : of(to, there && to >= from && to < end, n);
        })
      };
    });
  return { 'Is Valid Offset': on('BOOLEAN', (_, valid) => Number(valid)), 'Point Index': on('INT', (to, _, n) => Math.min(n - 1, Math.max(0, to))) };
}

export const TOPOLOGY_NODES: Record<string, NodeFn> = {
  GeometryNodeCornersOfVertex: oneOf('Vertex Index', cornersOfVertex, 'CORNER', 'Corner Index'),
  GeometryNodeCornersOfEdge: oneOf('Edge Index', cornersOfEdge, 'CORNER', 'Corner Index'),
  GeometryNodeCornersOfFace: oneOf('Face Index', cornersOfFace, 'CORNER', 'Corner Index'),
  GeometryNodeEdgesOfVertex: oneOf('Vertex Index', edgesOfVertex, 'EDGE', 'Edge Index'),
  GeometryNodePointsOfCurve: oneOf('Curve Index', pointsOfCurve, 'POINT', 'Point Index'),
  GeometryNodeEdgesOfCorner: (c) => ({
    'Next Edge Index': ofCorner(c, (me) => {
      const after = edgeAfter(me);
      return (l) => at(after, l);
    }),
    'Previous Edge Index': ofCorner(c, (me) => {
      const [after, on] = [edgeAfter(me), cornerOn(me)];
      return (l) => at(after, on(l, -1));
    })
  }),
  GeometryNodeFaceOfCorner: (c) => ({
    'Face Index': ofCorner(c, (me) => {
      const faces = me.loopFaces();
      return (l) => at(faces, l);
    }),
    'Index in Face': ofCorner(c, (me) => {
      const faces = me.loopFaces();
      return (l) => l - at(me.loopStart, at(faces, l));
    })
  }),
  GeometryNodeVertexOfCorner: (c) => ({ 'Vertex Index': ofCorner(c, (me) => (l) => at(me.loopVert, l)) }),
  GeometryNodeOffsetCornerInFace: (c) => ({
    'Corner Index': ofCorner(c, (me, ctx) => {
      const [on, by] = [cornerOn(me), c.field('Offset').at(ctx)];
      return (l, i) => on(l, pick(by, i));
    })
  }),
  GeometryNodeCurveOfPoint: (c) => ({ 'Curve Index': ofPoint(c, (_, curve) => curve), 'Index in Curve': ofPoint(c, (offsets, curve, p) => p - at(offsets, curve)) }),
  GeometryNodeOffsetPointInCurve: pointOn
};
