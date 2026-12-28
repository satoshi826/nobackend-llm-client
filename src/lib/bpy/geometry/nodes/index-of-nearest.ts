// Index of Nearest: for each element the nearest other one of its group. Of several as near, Blender takes the first it
// comes to in its search tree. The tree here has the same order, fitted to what Blender gives for lattices, copies of
// points and heaps of them, up to 1,500,000
import { f32 } from '../../math';
import { Field, pick, POSITION } from '../field';
import type { NodeFn } from '../node';

/** The most points in a box that is not halved */
const LEAF = 32;
/** Up to so many points are parted at once; of more, blocks of half as many from both ends first */
const ROOM = 256;
/** Twice as many points as this and more are parted in pieces, none smaller and no more than PIECES, where they are more
 * than one in SHARE of the group */
const PIECE = 8192;
const PIECES = 64;
const SHARE = 8;

/** The points of one group in a tree of boxes, each halved at the middle of its widest side */
class Halves {
  /** The points' numbers, those of a box next to each other */
  private readonly order: Int32Array;
  /** Three coordinates a point, by number until the tree is made, then in its order */
  private readonly co: Float32Array;
  /** Of each box that is halved: the axis, where on it the first half ends and the second one starts, the place in the
   * order the second one starts at, and the boxes of the halves (0: one that is not halved) */
  private readonly axis: number[] = [0];
  private readonly end: number[] = [0];
  private readonly start: number[] = [0];
  private readonly half: number[] = [0];
  private readonly low: number[] = [0];
  private readonly high: number[] = [0];
  private readonly spare = new Int32Array(ROOM);
  /** The place of the nearest so far, and how far it is, squared */
  private best = -1;
  private least = Infinity;

  constructor(ids: Int32Array, co: Float32Array) {
    this.order = ids;
    this.co = co;
    this.build(0, ids.length);
    const placed = new Float32Array(ids.length * 3);
    ids.forEach((id, i) => placed.set(co.subarray(id * 3, id * 3 + 3), i * 3));
    this.co = placed;
  }

  /** A coordinate of the point at a place in the order, while the tree is made */
  private on(i: number, axis: number): number {
    return this.co[(this.order[i] ?? 0) * 3 + axis] ?? 0;
  }

  private build(from: number, to: number): number {
    if (to - from <= LEAF) return 0;
    let [axis, wide, middle] = [0, -1, 0];
    for (let k = 0; k < 3; k++) {
      let [lo, hi] = [Infinity, -Infinity];
      for (let i = from; i < to; i++) {
        const x = this.on(i, k);
        if (x < lo) lo = x;
        if (x > hi) hi = x;
      }
      const side = f32(hi - lo);
      if (side > wide) [axis, wide, middle] = [k, side, f32(lo + f32(side / 2))];
    }
    let half = this.split(from, to, axis, middle);
    // All in one place, or so near that the middle is the lowest
    if (half === from || half === to) half = (from + to) >> 1;
    let [end, start] = [-Infinity, Infinity];
    for (let i = from; i < half; i++) end = Math.max(end, this.on(i, axis));
    for (let i = half; i < to; i++) start = Math.min(start, this.on(i, axis));
    const box = this.axis.push(axis) - 1;
    this.end.push(end);
    this.start.push(start);
    this.half.push(half);
    this.low.push(0);
    this.high.push(0);
    this.low[box] = this.build(from, half);
    this.high[box] = this.build(half, to);
    return box;
  }

  /** Puts the points below the middle before the others and gives where these start */
  private split(from: number, to: number, axis: number, middle: number): number {
    const n = to - from;
    if (n < PIECE * 2 || n * SHARE <= this.order.length) return this.part(from, to, axis, middle);
    const pieces = Math.min(PIECES, Math.floor(n / PIECE));
    let half = from;
    for (let i = 0; i < pieces; i++) {
      const start = from + Math.floor((n * i) / pieces);
      half += this.part(start, from + Math.floor((n * (i + 1)) / pieces), axis, middle) - start;
    }
    // Those on the wrong side change places, the first with the first
    for (let i = from, j = half; i < half; i++) {
      if (this.on(i, axis) < middle) continue;
      while (!(this.on(j, axis) < middle)) j++;
      this.swap(i, j++);
    }
    return half;
  }

  /** The same for one piece. What is below the middle keeps its order, the others get the opposite one; where there are
   * more than ROOM, the wrong ones at both ends change places first */
  private part(from: number, to: number, axis: number, middle: number): number {
    const { order, spare } = this;
    const block = ROOM / 2;
    // The places of the wrong ones in the block at each end, the outermost last
    const front: number[] = [];
    const back: number[] = [];
    while (to - from > ROOM) {
      if (!front.length) for (let i = from + block - 1; i >= from; i--) if (!(this.on(i, axis) < middle)) front.push(i);
      if (!back.length) for (let i = to - block; i < to; i++) if (this.on(i, axis) < middle) back.push(i);
      while (front.length && back.length) this.swap(front.pop() ?? 0, back.pop() ?? 0);
      if (!front.length) from += block;
      if (!back.length) to -= block;
    }
    let others = 0;
    for (let i = from; i < to; i++) {
      const id = order[i] ?? 0;
      if (this.on(i, axis) < middle) order[from++] = id;
      else spare[others++] = id;
    }
    for (let i = 0; i < others; i++) order[to - 1 - i] = spare[i] ?? 0;
    return from;
  }

  private swap(i: number, j: number): void {
    const id = this.order[i] ?? 0;
    this.order[i] = this.order[j] ?? 0;
    this.order[j] = id;
  }

  /** Looks for a nearer point to the one at a place in the order, in a box */
  private look(box: number, from: number, to: number, me: number): void {
    const { co } = this;
    if (!box) {
      const [x, y, z] = [co[me * 3] ?? 0, co[me * 3 + 1] ?? 0, co[me * 3 + 2] ?? 0];
      for (let i = from; i < to; i++) {
        const dx = f32(x - (co[i * 3] ?? 0));
        const dy = f32(y - (co[i * 3 + 1] ?? 0));
        const dz = f32(z - (co[i * 3 + 2] ?? 0));
        const far = f32(f32(f32(dx * dx) + f32(dy * dy)) + f32(dz * dz));
        if (far < this.least && i !== me) {
          this.least = far;
          this.best = i;
        }
      }
      return;
    }
    const half = this.half[box] ?? 0;
    const x = co[me * 3 + (this.axis[box] ?? 0)] ?? 0;
    const past = f32(x - (this.end[box] ?? 0));
    const before = f32((this.start[box] ?? 0) - x);
    // The half that is nearer first
    const first = past < before;
    if (first) this.look(this.low[box] ?? 0, from, half, me);
    else this.look(this.high[box] ?? 0, half, to, me);
    const away = Math.max(first ? before : past, 0);
    if (f32(away * away) >= this.least) return;
    if (first) this.look(this.high[box] ?? 0, half, to, me);
    else this.look(this.low[box] ?? 0, from, half, me);
  }

  /** Writes under each point's number that of the nearest other one, -1 where there is none */
  nearest(out: Int32Array): void {
    const { order } = this;
    const root = order.length > LEAF ? 1 : 0;
    order.forEach((id, me) => {
      this.best = -1;
      this.least = Infinity;
      this.look(root, 0, order.length, me);
      out[id] = order[this.best] ?? -1;
    });
  }
}

export const INDEX_OF_NEAREST: Record<string, NodeFn> = {
  GeometryNodeIndexOfNearest: (c) => {
    const place = c.linked('Position') ? c.field('Position') : POSITION;
    const group = c.field('Group ID');
    return {
      Index: new Field('INT', (ctx) => {
        ctx.missed ||= !ctx.comp;
        const [p, g] = [place.at(ctx), group.at(ctx)];
        const groups = new Map<number, number[]>();
        for (let i = 0; i < ctx.n; i++) {
          const id = pick(g, i);
          const have = groups.get(id);
          if (have) have.push(i);
          else groups.set(id, [i]);
        }
        const co = Float32Array.from({ length: ctx.n * 3 }, (_, i) => pick(p, Math.floor(i / 3), i % 3));
        const a = new Int32Array(ctx.n);
        for (const ids of groups.values()) new Halves(Int32Array.from(ids), co).nearest(a);
        return { t: 'INT', n: ctx.n, a };
      }),
      'Has Neighbor': new Field('BOOLEAN', (ctx) => {
        ctx.missed ||= !ctx.comp;
        const g = group.at(ctx);
        const count = new Map<number, number>();
        for (let i = 0; i < ctx.n; i++) count.set(pick(g, i), (count.get(pick(g, i)) ?? 0) + 1);
        return { t: 'BOOLEAN', n: ctx.n, a: Uint8Array.from({ length: ctx.n }, (_, i) => Number((count.get(pick(g, i)) ?? 0) > 1)) };
      })
    };
  }
};
