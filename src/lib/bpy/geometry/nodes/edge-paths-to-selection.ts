// Edge Paths to Selection: the edges a mesh has between the vertices that follow one another from the start vertices on
import { at } from '../../math';
import { ctxOf, pick } from '../field';
import type { NodeFn } from '../node';
import { rowOf } from '../set';
import { onDomain } from './util';

export const PATH_SELECTION_NODES: Record<string, NodeFn> = {
  GeometryNodeEdgePathsToSelection: (c) => {
    const [starts, nexts] = [c.field('Start Vertices'), c.field('Next Vertex Index')];
    return {
      Selection: onDomain('BOOLEAN', 'EDGE', (ctx, comp) => {
        const out = rowOf('BOOLEAN', ctx.n);
        if (comp.k !== 'MESH') return out;
        const { edges, vertCount } = comp.mesh.me;
        const onVerts = ctxOf(comp, 'POINT');
        const [start, next] = [starts.at(onVerts), nexts.at(onVerts)];
        const passed = new Uint8Array(vertCount);
        // A path that meets one gone before goes on as that one did
        for (let from = 0; from < vertCount; from++) if (pick(start, from)) for (let v = from; v >= 0 && v < vertCount && !passed[v]; v = pick(next, v)) passed[v] = 1;
        const leads = (a: number, b: number): boolean => passed[a] === 1 && pick(next, a) === b;
        return out.map((_, e) => {
          const [a, b] = [at(edges, e * 2), at(edges, e * 2 + 1)];
          return Number(leads(a, b) || leads(b, a));
        });
      })
    };
  }
};
