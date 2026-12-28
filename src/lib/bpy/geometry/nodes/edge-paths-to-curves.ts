// Edge Paths to Curves: from each start vertex of a mesh a curve through the vertices that follow one another
import { ctxOf, pick } from '../field';
import { fits } from '../known';
import type { NodeFn } from '../node';
import { adapted, asBytes, taken } from '../ops';
import { CURVE_TYPES, Curves, Geo, type Attr, type Attrs, type GeoMesh, type Row } from '../set';
import { everywhere } from './util';

/** The vertices from each start on, up to one that is its own next, that has none of the mesh, or whose next the curve
 * already has: no curve closes. A start that leads nowhere gives none */
function walks(n: number, isStart: (v: number) => boolean, next: (v: number) => number): { offsets: number[]; verts: number[] } {
  const offsets = [0];
  const verts: number[] = [];
  // The last start that came by each vertex
  const by = new Int32Array(n).fill(-1);
  for (let start = 0; start < n; start++) {
    if (!isStart(start)) continue;
    const from = verts.length;
    for (let v = start; v >= 0 && v < n && by[v] !== start; v = next(v)) {
      by[v] = start;
      verts.push(v);
    }
    if (verts.length - from < 2) verts.length = from;
    else offsets.push(verts.length);
  }
  return { offsets, verts };
}

/** What the points of curves get from the vertices of a mesh: its attributes there, whichever elements they are kept on.
 * Left out are those on a kind of element the mesh has none of, and those whose name says something else on curves */
export function atVertices({ me, attrs }: GeoMesh): Attrs {
  const out: Attrs = new Map();
  const toVerts = (a: Attr): Row => adapted(me, a, 'POINT');
  for (const [name, a] of attrs) {
    const { t } = a;
    // Points have no vertex groups: a mesh's are plain values there
    const as = a.as === 'GROUP' ? undefined : a.as;
    if (!a.a.length || !fits('CURVE', name, a, 'POINT')) continue;
    const plain = toVerts(a);
    // Colors kept as bytes are mixed as those; a vertex that nothing with a color meets is opaque, as with the others
    const row = as === 'BYTE_COLOR' && a.domain !== 'POINT' ? asBytes(a, toVerts).map((x, i) => (i % 4 === 3 && plain[i] === 1 ? 1 : x)) : plain;
    out.set(name, { t, domain: 'POINT', a: row, ...(as && { as }) });
  }
  return out.set('position', { t: 'VECTOR', domain: 'POINT', a: me.co });
}

/** Straight curves through vertices, with what the mesh has at each */
function curvesOf(mesh: GeoMesh, { offsets, verts }: ReturnType<typeof walks>): Curves | undefined {
  const count = offsets.length - 1;
  if (!count) return undefined;
  const out = taken(atVertices(mesh), 'POINT', verts);
  out.set('curve_type', { t: 'INT', domain: 'CURVE', a: new Int32Array(count).fill(CURVE_TYPES.indexOf('POLY')), as: 'INT8' });
  return new Curves(Int32Array.from(offsets), out);
}

export const PATH_CURVE_NODES: Record<string, NodeFn> = {
  GeometryNodeEdgePathsToCurves: (c) => ({
    Curves: () =>
      everywhere(c, c.geo('Mesh'), ({ mesh }) => {
        if (!mesh) return new Geo();
        const ctx = ctxOf({ k: 'MESH', mesh }, 'POINT');
        const [starts, next] = [c.field('Start Vertices').at(ctx), c.field('Next Vertex Index').at(ctx)];
        return new Geo({ curves: curvesOf(mesh, walks(ctx.n, (v) => pick(starts, v) !== 0, (v) => pick(next, v))) });
      })
  })
};
