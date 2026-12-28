// Shortest Edge Paths: from each vertex of a mesh, the way along its edges that costs least to one of the end vertices
import { at, f32 } from '../../math';
import type { MeshData } from '../../mesh';
import { ctxOf, pick } from '../field';
import type { NodeFn } from '../node';
import { rowOf } from '../set';
import { onDomain } from './util';

/** Vertices that wait, the one that costs least first; of those that cost the same, the one with the lowest number */
class Waiting {
  private readonly verts: number[] = [];
  private readonly costs: number[] = [];
  private before(i: number, j: number): boolean {
    const [a, b] = [at(this.costs, i), at(this.costs, j)];
    return a < b || (a === b && at(this.verts, i) < at(this.verts, j));
  }
  private swap(i: number, j: number): void {
    for (const row of [this.verts, this.costs]) [row[i], row[j]] = [at(row, j), at(row, i)];
  }
  add(vert: number, cost: number): void {
    let i = this.verts.push(vert) - 1;
    this.costs.push(cost);
    for (let up = (i - 1) >> 1; i && this.before(i, up); up = (i - 1) >> 1) {
      this.swap(i, up);
      i = up;
    }
  }
  take(): { vert: number; cost: number } | undefined {
    const n = this.verts.length - 1;
    if (n < 0) return undefined;
    this.swap(0, n);
    const first = { vert: this.verts.pop() ?? 0, cost: this.costs.pop() ?? 0 };
    for (let i = 0; ; ) {
      let least = i;
      for (const down of [2 * i + 1, 2 * i + 2]) if (down < n && this.before(down, least)) least = down;
      if (least === i) return first;
      this.swap(i, least);
      i = least;
    }
  }
}

/** The edges at each vertex: those of vertex v are of[k] for k from starts[v] to starts[v + 1] */
function edgesAt({ edges, vertCount }: MeshData): { starts: Int32Array; of: Int32Array } {
  const starts = new Int32Array(vertCount + 1);
  for (const v of edges) starts[v + 1] = at(starts, v + 1) + 1;
  for (let v = 0; v < vertCount; v++) starts[v + 1] = at(starts, v + 1) + at(starts, v);
  const next = starts.slice();
  const of = new Int32Array(edges.length);
  for (let i = 0; i < edges.length; i++) {
    const v = at(edges, i);
    const k = at(next, v);
    of[k] = i >> 1;
    next[v] = k + 1;
  }
  return { starts, of };
}

// What costs this much or more is out of reach
const FAR = f32(3.4028234663852886e38);

/** The search goes out from the ends, the cheapest vertex first. Of ways that cost the same a vertex keeps the first found */
function searched(me: MeshData, isEnd: (v: number) => boolean, cost: (e: number) => number): { next: Int32Array; total: Float32Array } {
  const { starts, of } = edgesAt(me);
  // A vertex that no way leads from is its own next, and so is an end
  const next = Int32Array.from({ length: me.vertCount }, (_, v) => v);
  const total = new Float32Array(me.vertCount).fill(FAR);
  const waiting = new Waiting();
  for (let v = 0; v < me.vertCount; v++) {
    if (!isEnd(v)) continue;
    total[v] = 0;
    waiting.add(v, 0);
  }
  for (let from = waiting.take(); from; from = waiting.take()) {
    const v = from.vert;
    // A cheaper way was found since
    if (from.cost > at(total, v)) continue;
    for (let k = at(starts, v); k < at(starts, v + 1); k++) {
      const e = at(of, k);
      const to = at(me.edges, e * 2) + at(me.edges, e * 2 + 1) - v;
      const c = cost(e);
      // An edge that costs less than nothing, or no number, costs nothing
      const sum = f32(from.cost + (c > 0 ? c : 0));
      if (sum >= at(total, to)) continue;
      total[to] = sum;
      next[to] = v;
      waiting.add(to, sum);
    }
  }
  return { next, total: total.map((x) => (x === FAR ? 0 : x)) };
}

export const SHORTEST_PATH_NODES: Record<string, NodeFn> = {
  GeometryNodeInputShortestEdgePaths: (c) => {
    const [ends, costs] = [c.field('End Vertex'), c.field('Edge Cost')];
    const found = (t: 'INT' | 'VALUE', which: 'next' | 'total') =>
      onDomain(t, 'POINT', (ctx, comp) => {
        if (comp.k !== 'MESH') return rowOf(t, ctx.n);
        const [end, cost] = [ends.at(ctx), costs.at(ctxOf(comp, 'EDGE'))];
        return searched(comp.mesh.me, (v) => pick(end, v) !== 0, (e) => pick(cost, e))[which];
      });
    return { 'Next Vertex Index': found('INT', 'next'), 'Total Cost': found('VALUE', 'total') };
  }
};
