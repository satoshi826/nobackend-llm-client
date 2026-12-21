// Builds a binary BVH over boxes (binned SAH). The same builder makes the tree over a mesh's triangles and the tree
// over the scene's instances; what a leaf's boxes stand for is the caller's to know.
//
// Where the caller can say what part of an item lies between two planes, the builder may also cut the space and
// not the list ("spatial splits", Stich et al. 2009): an item that reaches across the plane is then held by leaves
// on both sides, each with the box of its part. A long triangle among small ones then does not make its neighbours'
// boxes overlap, and rays visit fewer nodes.
import { offsets } from './layout.ts';

/** A node's fields, each with its type in the shader: its box's least corner, link, the greatest corner, count (Bvh.nodes) */
export const NODE_FIELDS = { lo: 'vec3f', link: 'u32', hi: 'vec3f', count: 'u32' } as const;
/** The word each of a node's fields starts at */
export const NODE = offsets(NODE_FIELDS);
/** Words (32 bits) of a node */
export const NODE_WORDS = 8;
/** The deepest tree the traversal's stack holds */
export const MAX_DEPTH = 32;

const BINS = 16;
/**
 * Planes that cut the space are tried where the two sides of the best cut of the list overlap by more than this
 * share of the root's area: deep in the tree they gain little and take most of the time to build.
 */
const OVERLAP = 1e-3;
/**
 * A cut of the space is taken where its cost is below this share of the list's best cut. Items held twice make more
 * nodes than the costs count: in a room of a few large triangles the cuts that won by less made rays visit more.
 */
const CUT_WORTH = 0.95;

export interface Bvh {
  /**
   * NODE_WORDS for each node, the root first. count = 0: the two children are the nodes `link` and `link + 1`.
   * Else a leaf of one item (count = 1: the item `link`) or of two (the items `link` and `count - 2`). Items are
   * numbered as `order` has them.
   */
  nodes: ArrayBuffer;
  nodeCount: number;
  /** The items in the order the leaves first hold them: order[i] is the caller's number of the i-th */
  order: Uint32Array;
}

/**
 * The box (into `out`: min x y z, max x y z) of the part of an item that lies between `low` and `high` along an
 * axis; false when no part does.
 */
export type Clip = (item: number, axis: number, low: number, high: number, out: Float64Array) => boolean;

const emptyBox = (): number[] => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];

/** boxes: min x y z, max x y z for each item (6 numbers); at least one. With `clip` the builder may cut items. */
export function buildBvh(boxes: Float64Array, clip?: Clip): Bvh {
  const total = boxes.length / 6;
  if (total === 0) throw new Error('A BVH needs at least one box');
  // What the tree holds: an item, and the box of the part of it that is held there
  let refCount = total;
  let refItem = new Uint32Array(total);
  let refBox = new Float64Array(boxes);
  for (let i = 0; i < total; i++) refItem[i] = i;
  /** One more of them, for an item: its number. The caller fills in its box. */
  const another = (item: number): number => {
    if (refCount === refItem.length) {
      const [items, held] = [refItem, refBox];
      refItem = new Uint32Array(refCount * 2);
      refBox = new Float64Array(refCount * 12);
      refItem.set(items);
      refBox.set(held);
    }
    refItem[refCount] = item;
    return refCount++;
  };
  const center = (ref: number, axis: number): number => ((refBox[ref * 6 + axis] ?? 0) + (refBox[ref * 6 + 3 + axis] ?? 0)) / 2;
  // Six numbers for each node's box, and (link, count) as the nodes have them
  const bounds: number[] = [];
  const links: number[] = [0, 0];
  const order: number[] = [];
  const placeOf = new Int32Array(total).fill(-1);
  const place = (ref: number): number => {
    const item = refItem[ref] ?? 0;
    let at = placeOf[item] ?? -1;
    if (at < 0) {
      at = order.push(item) - 1;
      placeOf[item] = at;
    }
    return at;
  };
  const binBox = new Float64Array(BINS * 6);
  const binCount = new Uint32Array(BINS);
  const binLeave = new Uint32Array(BINS);
  const rightCost = new Float64Array(BINS);
  const part = new Float64Array(6);
  let rootArea = 0;

  const subdivide = (node: number, refs: number[], depth: number): void => {
    const count = refs.length;
    const box = emptyBox();
    const cmin = [Infinity, Infinity, Infinity];
    const cmax = [-Infinity, -Infinity, -Infinity];
    for (const ref of refs) {
      grow(box, refBox, ref);
      for (let axis = 0; axis < 3; axis++) {
        const c = center(ref, axis);
        cmin[axis] = Math.min(cmin[axis] ?? 0, c);
        cmax[axis] = Math.max(cmax[axis] ?? 0, c);
      }
    }
    for (let k = 0; k < 6; k++) bounds[node * 6 + k] = box[k] ?? 0;
    if (node === 0) rootArea = halfArea(box);
    if (count <= 2) {
      const [first, second] = refs.map(place);
      links[node * 2] = first ?? 0;
      links[node * 2 + 1] = second === undefined || second === first ? 1 : second + 2;
      return;
    }

    let left: number[] | undefined;
    let right: number[] | undefined;
    // Halving the list always ends within the depth left; another cut is taken only while that still holds after it
    const free = Math.ceil(Math.log2(count / 2)) < MAX_DEPTH - depth;
    if (free) {
      // The cheapest of the BINS - 1 planes on each axis that part the list by where the items' middles are
      let bestAxis = -1;
      let bestPlane = 0;
      let bestCost = Infinity;
      const overlap = emptyBox();
      const binOf = (ref: number, axis: number): number => Math.min(BINS - 1, Math.floor((center(ref, axis) - (cmin[axis] ?? 0)) * (BINS / ((cmax[axis] ?? 0) - (cmin[axis] ?? 0)))));
      for (let axis = 0; axis < 3; axis++) {
        if (!((cmax[axis] ?? 0) - (cmin[axis] ?? 0) > 0)) continue;
        binCount.fill(0);
        for (let b = 0; b < BINS; b++) binBox.set(emptyBox(), b * 6);
        for (const ref of refs) {
          const b = binOf(ref, axis);
          binCount[b] = (binCount[b] ?? 0) + 1;
          growBin(binBox, b, refBox, ref * 6);
        }
        // Area × count of everything right of each plane, then sweep from the left
        let sweep = emptyBox();
        let n = 0;
        for (let b = BINS - 1; b > 0; b--) {
          n += binCount[b] ?? 0;
          grow(sweep, binBox, b);
          rightCost[b] = n * halfArea(sweep);
        }
        sweep = emptyBox();
        n = 0;
        for (let b = 0; b < BINS - 1; b++) {
          n += binCount[b] ?? 0;
          grow(sweep, binBox, b);
          if (n === 0 || n === count) continue;
          const cost = n * halfArea(sweep) + (rightCost[b + 1] ?? 0);
          if (cost < bestCost) {
            bestCost = cost;
            bestAxis = axis;
            bestPlane = b + 1;
          }
        }
      }
      // What the two sides of that cut share
      if (clip && bestAxis >= 0) {
        const sides = [emptyBox(), emptyBox()];
        for (const ref of refs) grow(sides[binOf(ref, bestAxis) < bestPlane ? 0 : 1] ?? [], refBox, ref);
        for (let k = 0; k < 3; k++) {
          overlap[k] = Math.max(sides[0]?.[k] ?? 0, sides[1]?.[k] ?? 0);
          overlap[3 + k] = Math.min(sides[0]?.[3 + k] ?? 0, sides[1]?.[3 + k] ?? 0);
        }
      }

      // The cheapest of the planes that cut the space, where the list's best cut leaves the sides overlapping
      let cutAxis = -1;
      let cutAt = 0;
      let cutCost = Infinity;
      if (clip && (bestAxis < 0 || overlapArea(overlap) > OVERLAP * rootArea)) {
        // Across the box's longest side only: the other two cost twice the time to build for 3% fewer nodes visited
        let axis = 0;
        for (let k = 1; k < 3; k++) if ((box[3 + k] ?? 0) - (box[k] ?? 0) > (box[3 + axis] ?? 0) - (box[axis] ?? 0)) axis = k;
        const low = box[axis] ?? 0;
        const width = ((box[3 + axis] ?? 0) - low) / BINS;
        if (width > 0) {
          const planeAt = (b: number): number => (b === BINS ? (box[3 + axis] ?? 0) : low + b * width);
          binCount.fill(0);
          binLeave.fill(0);
          for (let b = 0; b < BINS; b++) binBox.set(emptyBox(), b * 6);
          for (const ref of refs) {
            const from = Math.min(BINS - 1, Math.max(0, Math.floor(((refBox[ref * 6 + axis] ?? 0) - low) / width)));
            const to = Math.min(BINS - 1, Math.max(from, Math.floor(((refBox[ref * 6 + 3 + axis] ?? 0) - low) / width)));
            binCount[from] = (binCount[from] ?? 0) + 1;
            binLeave[to] = (binLeave[to] ?? 0) + 1;
            if (from === to) {
              growBin(binBox, from, refBox, ref * 6);
              continue;
            }
            for (let b = from; b <= to; b++) {
              if (!clip(refItem[ref] ?? 0, axis, planeAt(b), planeAt(b + 1), part)) continue;
              within(part, refBox, ref * 6);
              if ((part[0] ?? 0) <= (part[3] ?? 0) && (part[1] ?? 0) <= (part[4] ?? 0) && (part[2] ?? 0) <= (part[5] ?? 0)) growBin(binBox, b, part, 0);
            }
          }
          let sweep = emptyBox();
          let n = 0;
          for (let b = BINS - 1; b > 0; b--) {
            n += binLeave[b] ?? 0;
            grow(sweep, binBox, b);
            rightCost[b] = n * halfArea(sweep);
            binLeave[b] = n;
          }
          sweep = emptyBox();
          n = 0;
          for (let b = 0; b < BINS - 1; b++) {
            n += binCount[b] ?? 0;
            grow(sweep, binBox, b);
            // A cut that leaves all of them on one side gains nothing and may never end
            if (n === 0 || n >= count || (binLeave[b + 1] ?? 0) === 0 || (binLeave[b + 1] ?? 0) >= count) continue;
            const cost = n * halfArea(sweep) + (rightCost[b + 1] ?? 0);
            if (cost < cutCost) {
              cutCost = cost;
              cutAxis = axis;
              cutAt = planeAt(b + 1);
            }
          }
        }
      }

      if (cutAxis >= 0 && cutCost < CUT_WORTH * bestCost && cutCost < count * halfArea(box) && clip) {
        left = [];
        right = [];
        // Those on both sides, each with the boxes of its two parts (twelve numbers in `parts`)
        const across: number[] = [];
        const parts: number[] = [];
        const sides = [emptyBox(), emptyBox()];
        for (const ref of refs) {
          const lo = refBox[ref * 6 + cutAxis] ?? 0;
          const hi = refBox[ref * 6 + 3 + cutAxis] ?? 0;
          let side = hi <= cutAt ? 0 : lo >= cutAt ? 1 : -1;
          if (side < 0) {
            const item = refItem[ref] ?? 0;
            const two: number[] = [];
            for (const [low, high] of [[-Infinity, cutAt], [cutAt, Infinity]] as const) {
              let there = clip(item, cutAxis, low, high, part);
              if (there) {
                within(part, refBox, ref * 6);
                there = (part[0] ?? 0) <= (part[3] ?? 0) && (part[1] ?? 0) <= (part[4] ?? 0) && (part[2] ?? 0) <= (part[5] ?? 0);
              }
              if (there) two.push(...part);
              else break;
            }
            // A part the arithmetic lost: it stays whole on the left
            if (two.length === 12) {
              across.push(ref);
              parts.push(...two);
              grow(sides[0] ?? [], two, 0);
              grow(sides[1] ?? [], two, 1);
              continue;
            }
            side = 0;
          }
          (side === 0 ? left : right).push(ref);
          grow(sides[side] ?? [], refBox, ref);
        }
        // One that is cut is held twice. Where holding it whole on one side costs less (the side's box grows
        // little, or not at all), it is not cut.
        let [nLeft, nRight] = [left.length + across.length, right.length + across.length];
        across.forEach((ref, i) => {
          const [boxLeft, boxRight] = [sides[0] ?? [], sides[1] ?? []];
          const [wholeLeft, wholeRight] = [boxLeft.slice(), boxRight.slice()];
          grow(wholeLeft, refBox, ref);
          grow(wholeRight, refBox, ref);
          const cut = halfArea(boxLeft) * nLeft + halfArea(boxRight) * nRight;
          const toLeft = halfArea(wholeLeft) * nLeft + halfArea(boxRight) * (nRight - 1);
          const toRight = halfArea(boxLeft) * (nLeft - 1) + halfArea(wholeRight) * nRight;
          if (toLeft <= cut && toLeft <= toRight) {
            left?.push(ref);
            sides[0] = wholeLeft;
            nRight--;
          } else if (toRight <= cut) {
            right?.push(ref);
            sides[1] = wholeRight;
            nLeft--;
          } else {
            // The part on the right becomes a reference of its own
            const made = another(refItem[ref] ?? 0);
            right?.push(made);
            for (let k = 0; k < 6; k++) {
              refBox[made * 6 + k] = parts[i * 12 + 6 + k] ?? 0;
              refBox[ref * 6 + k] = parts[i * 12 + k] ?? 0;
            }
            left?.push(ref);
          }
        });
        if (left.length === 0 || right.length === 0 || left.length >= count || right.length >= count) left = right = undefined;
      }
      if (!left && bestAxis >= 0 && bestCost < count * halfArea(box)) {
        left = [];
        right = [];
        for (const ref of refs) (binOf(ref, bestAxis) < bestPlane ? left : right).push(ref);
      }
    }
    if (!left || !right) {
      // No plane is worth it, or the depth is short: halve the list along the axis the middles spread most on
      let axis = 0;
      for (let k = 1; k < 3; k++) if ((cmax[k] ?? 0) - (cmin[k] ?? 0) > (cmax[axis] ?? 0) - (cmin[axis] ?? 0)) axis = k;
      const sorted = refs.slice().sort((a, b) => center(a, axis) - center(b, axis) || a - b);
      left = sorted.slice(0, count >> 1);
      right = sorted.slice(count >> 1);
    }
    const child = links.length / 2;
    links[node * 2] = child;
    links[node * 2 + 1] = 0;
    links.push(0, 0, 0, 0);
    subdivide(child, left, depth + 1);
    subdivide(child + 1, right, depth + 1);
  };

  const all: number[] = [];
  for (let i = 0; i < total; i++) all.push(i);
  subdivide(0, all, 1);

  const nodeCount = links.length / 2;
  const nodes = new ArrayBuffer(nodeCount * NODE_WORDS * 4);
  const f32 = new Float32Array(nodes);
  const u32 = new Uint32Array(nodes);
  for (let node = 0; node < nodeCount; node++) {
    for (let k = 0; k < 3; k++) {
      f32[node * NODE_WORDS + NODE.lo + k] = roundDown(bounds[node * 6 + k] ?? 0);
      f32[node * NODE_WORDS + NODE.hi + k] = roundUp(bounds[node * 6 + 3 + k] ?? 0);
    }
    u32[node * NODE_WORDS + NODE.link] = links[node * 2] ?? 0;
    u32[node * NODE_WORDS + NODE.count] = links[node * 2 + 1] ?? 0;
  }
  return { nodes, nodeCount, order: Uint32Array.from(order) };
}

/** The items of a leaf: one or two */
export function leafItems(link: number, count: number): number[] {
  return count === 1 ? [link] : [link, count - 2];
}

/** Widens box by the index-th of boxes */
function grow(box: number[], boxes: ArrayLike<number>, index: number): void {
  for (let k = 0; k < 3; k++) {
    box[k] = Math.min(box[k] ?? 0, boxes[index * 6 + k] ?? 0);
    box[3 + k] = Math.max(box[3 + k] ?? 0, boxes[index * 6 + 3 + k] ?? 0);
  }
}

/** Widens the bin-th of bins by the box that starts at `from` in boxes */
function growBin(bins: Float64Array, bin: number, boxes: ArrayLike<number>, from: number): void {
  for (let k = 0; k < 3; k++) {
    bins[bin * 6 + k] = Math.min(bins[bin * 6 + k] ?? 0, boxes[from + k] ?? 0);
    bins[bin * 6 + 3 + k] = Math.max(bins[bin * 6 + 3 + k] ?? 0, boxes[from + 3 + k] ?? 0);
  }
}

/** Narrows box to what of it is inside the box that starts at `from` in boxes */
function within(box: Float64Array, boxes: ArrayLike<number>, from: number): void {
  for (let k = 0; k < 3; k++) {
    box[k] = Math.max(box[k] ?? 0, boxes[from + k] ?? 0);
    box[3 + k] = Math.min(box[3 + k] ?? 0, boxes[from + 3 + k] ?? 0);
  }
}

function halfArea(box: ArrayLike<number>): number {
  const x = (box[3] ?? 0) - (box[0] ?? 0);
  const y = (box[4] ?? 0) - (box[1] ?? 0);
  const z = (box[5] ?? 0) - (box[2] ?? 0);
  return x * y + y * z + z * x;
}

/** The area of what two boxes share (its box given), 0 where they do not meet */
function overlapArea(box: ArrayLike<number>): number {
  const x = Math.max(0, (box[3] ?? 0) - (box[0] ?? 0));
  const y = Math.max(0, (box[4] ?? 0) - (box[1] ?? 0));
  const z = Math.max(0, (box[5] ?? 0) - (box[2] ?? 0));
  return (box[3] ?? 0) < (box[0] ?? 0) || (box[4] ?? 0) < (box[1] ?? 0) || (box[5] ?? 0) < (box[2] ?? 0) ? 0 : x * y + y * z + z * x;
}

// A node's box as 32-bit floats never lies inside the box it was computed as
function roundDown(x: number): number {
  const f = Math.fround(x);
  return f <= x ? f : Math.fround(x - Math.abs(x) * 1.2e-7 - 1e-37);
}

function roundUp(x: number): number {
  const f = Math.fround(x);
  return f >= x ? f : Math.fround(x + Math.abs(x) * 1.2e-7 + 1e-37);
}
