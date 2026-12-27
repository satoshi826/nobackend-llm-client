// Blur Attribute: each value becomes the mean of itself and its neighbours', some times over
import { at, f32 } from '../../math';
import type { MeshData } from '../../mesh';
import { isCyclic } from '../curve-eval';
import { Field, full, pick } from '../field';
import type { NodeFn } from '../node';
import { rowOf, WIDTH, type Comp, type Curves, type Domain } from '../set';
import { dataKind } from './input';

/** The neighbours of each of n elements in a row: those of i from offsets[i] to offsets[i + 1] */
interface Neighbours {
  offsets: Int32Array;
  all: Int32Array;
}
/** Neighbours from what gives each element's */
function gathered(n: number, of: (i: number, add: (j: number) => void) => void): Neighbours {
  const offsets = new Int32Array(n + 1);
  const all: number[] = [];
  for (let i = 0; i < n; i++) {
    of(i, (j) => all.push(j));
    offsets[i + 1] = all.length;
  }
  return { offsets, all: Int32Array.from(all) };
}

/** Those that share one of `count` things, from what each has: vertices share edges, faces share edges, and so on */
function users(count: number, things: ArrayLike<number>, width: number): Neighbours {
  const offsets = new Int32Array(count + 1);
  for (let i = 0; i < things.length; i++) offsets[at(things, i) + 1] = at(offsets, at(things, i) + 1) + 1;
  for (let i = 0; i < count; i++) offsets[i + 1] = at(offsets, i + 1) + at(offsets, i);
  const next = offsets.slice();
  const all = new Int32Array(things.length);
  for (let i = 0; i < things.length; i++) {
    const t = at(things, i);
    all[next[t] ?? 0] = Math.floor(i / width);
    next[t] = at(next, t) + 1;
  }
  return { offsets, all };
}

function meshNeighbours(me: MeshData, domain: Domain): Neighbours {
  const { edges } = me;
  const count = edges.length / 2;
  const others = ({ offsets, all }: Neighbours, thing: number, own: number, add: (j: number) => void): void => {
    for (let k = at(offsets, thing); k < at(offsets, thing + 1); k++) if (at(all, k) !== own) add(at(all, k));
  };
  if (domain === 'POINT') {
    const by = users(me.vertCount, edges, 2);
    return gathered(me.vertCount, (v, add) => {
      for (let k = at(by.offsets, v); k < at(by.offsets, v + 1); k++) {
        const e = at(by.all, k) * 2;
        add(at(edges, e) + at(edges, e + 1) - v);
      }
    });
  }
  if (domain === 'EDGE') {
    const by = users(me.vertCount, edges, 2);
    return gathered(count, (e, add) => {
      for (const v of [at(edges, e * 2), at(edges, e * 2 + 1)]) others(by, v, e, add);
    });
  }
  if (domain === 'FACE') {
    const around: number[][] = Array.from({ length: me.faceCount }, () => []);
    for (const faces of me.facesByEdge()) for (const f of faces) for (const g of faces) if (g !== f) around[f]?.push(g);
    return gathered(me.faceCount, (f, add) => around[f]?.forEach(add));
  }
  const by = users(me.vertCount, me.loopVert, 1);
  const faces = me.loopFaces();
  return gathered(me.loopCount, (l, add) => {
    const f = at(faces, l);
    const [from, n] = [at(me.loopStart, f), at(me.loopTotal, f)];
    add(from + ((l - from + n - 1) % n));
    add(from + ((l - from + 1) % n));
    others(by, at(me.loopVert, l), l, add);
  });
}

/** The points before and after each point of a curve */
function curveNeighbours(curves: Curves): Neighbours {
  let c = 0;
  return gathered(curves.pointCount, (p, add) => {
    while (at(curves.offsets, c + 1) <= p) c++;
    const [from, end] = [at(curves.offsets, c), at(curves.offsets, c + 1)];
    if (p > from) add(p - 1);
    else if (isCyclic(curves, c)) add(end - 1);
    if (p + 1 < end) add(p + 1);
    else if (isCyclic(curves, c)) add(from);
  });
}

const neighboursOf = (comp: Comp, domain: Domain): Neighbours | undefined => (comp.k === 'MESH' ? meshNeighbours(comp.mesh.me, domain) : comp.k === 'CURVE' && domain === 'POINT' ? curveNeighbours(comp.curves) : undefined);

export const BLUR_NODES: Record<string, NodeFn> = {
  GeometryNodeBlurAttribute: (c) => {
    const t = dataKind(c.prop('data_type'));
    const w = WIDTH[t];
    const [value, weight, times] = [c.field('Value', t), c.field('Weight', 'VALUE'), c.int('Iterations')];
    return {
      Value: new Field(t, (ctx) => {
        const from = value.at(ctx);
        const near = ctx.comp && times > 0 && from.n > 1 ? neighboursOf(ctx.comp, ctx.domain) : undefined;
        if (!near) return from;
        const weights = weight.at(ctx);
        const { offsets, all } = near;
        let now = full(from, ctx.n);
        for (let turn = 0; turn < times; turn++) {
          const next = rowOf(t, ctx.n);
          for (let i = 0; i < ctx.n; i++) {
            const share = pick(weights, i);
            const [first, end] = [at(offsets, i), at(offsets, i + 1)];
            const whole = f32(1 + f32(share * (end - first)));
            for (let k = 0; k < w; k++) {
              let sum = at(now, i * w + k);
              for (let j = first; j < end; j++) sum += (now[(all[j] ?? 0) * w + k] ?? 0) * share;
              const mean = sum / whole;
              next[i * w + k] = t === 'INT' ? Math.sign(mean) * Math.round(Math.abs(mean)) : mean;
            }
          }
          now = next;
        }
        return { t, n: ctx.n, a: now };
      })
    };
  }
};
