// Builds a binary BVH over boxes (binned SAH). The same builder makes the tree over a mesh's triangles and the tree
// over the scene's instances; what a leaf's boxes stand for is the caller's to know.
import { at } from './vec.ts';

/** Words (32 bits) of a node: min x y z, left-or-first, max x y z, count */
export const NODE_WORDS = 8;
/** The deepest tree the traversal's stack holds */
export const MAX_DEPTH = 32;

const BINS = 16;
const LEAF_SIZE = 4;

export interface Bvh {
  /**
   * NODE_WORDS for each node, the root first. count > 0: a leaf holding `count` boxes from `first` on, in the order
   * of `order`. count = 0: the two children are the nodes `left` and `left + 1`.
   */
  nodes: ArrayBuffer;
  nodeCount: number;
  /** The boxes in the order the leaves hold them: order[i] is the caller's number of the i-th */
  order: Uint32Array;
}

const emptyBox = (): number[] => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];

/** boxes: min x y z, max x y z for each (6 numbers); at least one */
export function buildBvh(boxes: ArrayLike<number>): Bvh {
  const total = boxes.length / 6;
  const order = new Uint32Array(total);
  for (let i = 0; i < total; i++) order[i] = i;
  // Six numbers for each node's box, and (left-or-first, count)
  const bounds: number[] = [];
  const links: number[] = [0, 0];
  const centroids = new Float64Array(total * 3);
  for (let i = 0; i < total * 3; i++) centroids[i] = (at(boxes, Math.floor(i / 3) * 6 + (i % 3)) + at(boxes, Math.floor(i / 3) * 6 + 3 + (i % 3))) / 2;
  const centroid = (prim: number, axis: number): number => at(centroids, prim * 3 + axis);
  const binBox = new Float64Array(BINS * 6);
  const binCount = new Uint32Array(BINS);
  const rightCost = new Float64Array(BINS);

  const subdivide = (node: number, first: number, count: number, depth: number): void => {
    if (depth > MAX_DEPTH) throw new Error(`BVH deeper than ${MAX_DEPTH}`);
    const box = emptyBox();
    const cmin = [Infinity, Infinity, Infinity];
    const cmax = [-Infinity, -Infinity, -Infinity];
    for (let i = first; i < first + count; i++) {
      const prim = at(order, i);
      grow(box, boxes, prim);
      for (let axis = 0; axis < 3; axis++) {
        const c = centroid(prim, axis);
        cmin[axis] = Math.min(at(cmin, axis), c);
        cmax[axis] = Math.max(at(cmax, axis), c);
      }
    }
    for (let k = 0; k < 6; k++) bounds[node * 6 + k] = at(box, k);
    links[node * 2] = first;
    links[node * 2 + 1] = count;
    if (count <= LEAF_SIZE) return;

    // The cheapest of the BINS - 1 planes on each axis
    let bestAxis = -1;
    let bestPlane = 0;
    let bestCost = Infinity;
    // The same arithmetic as the binning below, so a box lands on the side of the plane its bin is on
    const binOf = (prim: number, axis: number): number =>
      Math.min(BINS - 1, Math.floor((centroid(prim, axis) - at(cmin, axis)) * (BINS / (at(cmax, axis) - at(cmin, axis)))));
    for (let axis = 0; axis < 3; axis++) {
      if (!(at(cmax, axis) - at(cmin, axis) > 0)) continue;
      binCount.fill(0);
      for (let b = 0; b < BINS; b++) binBox.set(emptyBox(), b * 6);
      const scale = BINS / (at(cmax, axis) - at(cmin, axis));
      const low = at(cmin, axis);
      for (let i = first; i < first + count; i++) {
        const prim = at(order, i);
        const b = Math.min(BINS - 1, Math.floor((at(centroids, prim * 3 + axis) - low) * scale));
        binCount[b] = at(binCount, b) + 1;
        for (let k = 0; k < 3; k++) {
          binBox[b * 6 + k] = Math.min(at(binBox, b * 6 + k), at(boxes, prim * 6 + k));
          binBox[b * 6 + 3 + k] = Math.max(at(binBox, b * 6 + 3 + k), at(boxes, prim * 6 + 3 + k));
        }
      }
      // Area × count of everything right of each plane, then sweep from the left
      let sweep = emptyBox();
      let n = 0;
      for (let b = BINS - 1; b > 0; b--) {
        n += at(binCount, b);
        grow(sweep, binBox, b);
        rightCost[b] = n * halfArea(sweep);
      }
      sweep = emptyBox();
      n = 0;
      for (let b = 0; b < BINS - 1; b++) {
        n += at(binCount, b);
        grow(sweep, binBox, b);
        if (n === 0 || n === count) continue;
        const cost = n * halfArea(sweep) + at(rightCost, b + 1);
        if (cost < bestCost) {
          bestCost = cost;
          bestAxis = axis;
          bestPlane = b + 1;
        }
      }
    }

    let mid: number;
    const worthIt = bestAxis >= 0 && bestCost < count * halfArea(box);
    if (worthIt) {
      let i = first;
      let j = first + count - 1;
      while (i <= j) {
        const prim = at(order, i);
        if (binOf(prim, bestAxis) < bestPlane) i++;
        else {
          order[i] = at(order, j);
          order[j] = prim;
          j--;
        }
      }
      mid = i;
    } else if (count > 2 * LEAF_SIZE) {
      // No plane is worth it, but the leaf would be too large: halve them as they are
      mid = first + (count >> 1);
    } else return;
    const left = links.length / 2;
    links[node * 2] = left;
    links[node * 2 + 1] = 0;
    links.push(0, 0, 0, 0);
    subdivide(left, first, mid - first, depth + 1);
    subdivide(left + 1, mid, first + count - mid, depth + 1);
  };

  if (total === 0) throw new Error('A BVH needs at least one box');
  subdivide(0, 0, total, 1);

  const nodeCount = links.length / 2;
  const nodes = new ArrayBuffer(nodeCount * NODE_WORDS * 4);
  const f32 = new Float32Array(nodes);
  const u32 = new Uint32Array(nodes);
  for (let node = 0; node < nodeCount; node++) {
    for (let k = 0; k < 3; k++) {
      f32[node * NODE_WORDS + k] = roundDown(at(bounds, node * 6 + k));
      f32[node * NODE_WORDS + 4 + k] = roundUp(at(bounds, node * 6 + 3 + k));
    }
    u32[node * NODE_WORDS + 3] = at(links, node * 2);
    u32[node * NODE_WORDS + 7] = at(links, node * 2 + 1);
  }
  return { nodes, nodeCount, order };
}

/** Widens box by the index-th of boxes */
function grow(box: number[], boxes: ArrayLike<number>, index: number): void {
  for (let k = 0; k < 3; k++) {
    box[k] = Math.min(at(box, k), at(boxes, index * 6 + k));
    box[3 + k] = Math.max(at(box, 3 + k), at(boxes, index * 6 + 3 + k));
  }
}

function halfArea(box: ArrayLike<number>): number {
  const x = at(box, 3) - at(box, 0);
  const y = at(box, 4) - at(box, 1);
  const z = at(box, 5) - at(box, 2);
  return x * y + y * z + z * x;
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
