// Cluster by Distance, which numbers what lies close together, and Merge Points, which makes one of what has a number
import { at, f32 } from '../../math';
import { ctxOf, Field, INDEX, pick, POSITION } from '../field';
import type { NodeCall, NodeFn } from '../node';
import type { Comp, Geo } from '../set';
import { mergedCloud, mergedMesh } from './merged';
import { changed, everywhere } from './util';

/** Points in a grid of cells as wide as a distance, to find those within it */
class Cells {
  private readonly cells = new Map<string, number[]>();
  private readonly size: number;
  private readonly p: ArrayLike<number>;
  constructor(p: ArrayLike<number>, dist: number) {
    this.p = p;
    this.size = dist * (1 + 1e-6) || 1;
  }
  private cell(i: number, k: number): number {
    return Math.floor(at(this.p, i * 3 + k) / this.size);
  }
  add(i: number, group: number): void {
    const key = `${group},${this.cell(i, 0)},${this.cell(i, 1)},${this.cell(i, 2)}`;
    const have = this.cells.get(key);
    if (have) have.push(i);
    else this.cells.set(key, [i]);
  }
  /** Those of the group in the cells around a point, the first first */
  around(i: number, group: number): number[] {
    const [x, y, z] = [this.cell(i, 0), this.cell(i, 1), this.cell(i, 2)];
    const out: number[] = [];
    for (let a = x - 1; a <= x + 1; a++) for (let b = y - 1; b <= y + 1; b++) for (let c = z - 1; c <= z + 1; c++) out.push(...(this.cells.get(`${group},${a},${b},${c}`) ?? []));
    return out.sort((a, b) => a - b);
  }
}

/** Each element's cluster: the first element that is not in an earlier one takes all the free ones within the distance */
function clusters(c: NodeCall): Field {
  const place = c.linked('Position') ? c.field('Position') : POSITION;
  const [sel, group, distance] = [c.field('Selection'), c.field('Group ID'), c.num('Distance')];
  return new Field('INT', (ctx) => {
    ctx.missed ||= !ctx.comp;
    const [s, g, v] = [sel.at(ctx), group.at(ctx), place.at(ctx)];
    const p = Float32Array.from({ length: ctx.n * 3 }, (_, i) => pick(v, Math.floor(i / 3), i % 3));
    const dist = Math.abs(distance);
    const cells = new Cells(p, dist);
    const out = Int32Array.from({ length: ctx.n }, (_, i) => i);
    for (let i = 0; i < ctx.n; i++) {
      if (!pick(s, i)) continue;
      // Of the heads of clusters so far, the first that is near enough: it had its choice before the others
      const head = cells.around(i, pick(g, i)).find((j) => {
        const away = [0, 1, 2].map((k) => f32(at(p, i * 3 + k) - at(p, j * 3 + k)));
        return away.reduce((sum, x) => f32(sum + f32(x * x)), 0) <= f32(dist * dist);
      });
      if (head === undefined) cells.add(i, pick(g, i));
      else out[i] = head;
    }
    return { t: 'INT', n: ctx.n, a: out };
  });
}

/** The first of the points selected with each point's number; a point not selected goes nowhere */
function firsts(c: NodeCall, comp: Comp): { map: number[]; takes: (i: number) => boolean } {
  const ctx = ctxOf(comp, 'POINT');
  const [sel, id] = [c.field('Selection').at(ctx), (c.linked('Merge ID') ? c.field('Merge ID') : INDEX).at(ctx)];
  const first = new Map<number, number>();
  const map = Array.from({ length: ctx.n }, (_, i) => {
    if (!pick(sel, i)) return i;
    const have = first.get(pick(id, i)) ?? i;
    first.set(pick(id, i), have);
    return have;
  });
  return { map, takes: (i) => pick(sel, i) !== 0 };
}

function mergePoints(c: NodeCall): Geo {
  return everywhere(c, c.geo('Geometry'), (g) => changed(g, (comp) => {
    const { map, takes } = firsts(c, comp);
    if (map.every((to, i) => to === i)) return;
    if (comp.k === 'MESH') Object.assign(comp.mesh, mergedMesh(comp.mesh, map));
    else if (comp.k === 'POINTCLOUD') Object.assign(comp.points, mergedCloud(comp.points, map, takes));
  }, ['MESH', 'POINTCLOUD']));
}

export const CLUSTER_NODES: Record<string, NodeFn> = {
  GeometryNodeClusterByDistance: (c) => ({ 'Cluster ID': clusters(c) }),
  GeometryNodeMergePoints: (c) => ({ Geometry: mergePoints(c) })
};
