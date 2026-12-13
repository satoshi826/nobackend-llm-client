// Builds a binary BVH over boxes (binned SAH). The same builder makes the tree over a mesh's triangles and the tree
// over the scene's instances; what a leaf's boxes stand for is the caller's to know.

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
export function buildBvh(boxes: Float64Array): Bvh {
  const total = boxes.length / 6;
  const order = new Uint32Array(total);
  for (let i = 0; i < total; i++) order[i] = i;
  // Six numbers for each node's box, and (left-or-first, count)
  const bounds: number[] = [];
  const links: number[] = [0, 0];
  const centroids = new Float64Array(total * 3);
  for (let i = 0; i < total * 3; i++) centroids[i] = ((boxes[Math.floor(i / 3) * 6 + (i % 3)] ?? 0) + (boxes[Math.floor(i / 3) * 6 + 3 + (i % 3)] ?? 0)) / 2;
  const centroid = (prim: number, axis: number): number => (centroids[prim * 3 + axis] ?? 0);
  const binBox = new Float64Array(BINS * 6);
  const binCount = new Uint32Array(BINS);
  const rightCost = new Float64Array(BINS);

  const subdivide = (node: number, first: number, count: number, depth: number): void => {
    if (depth > MAX_DEPTH) throw new Error(`BVH deeper than ${MAX_DEPTH}`);
    const box = emptyBox();
    const cmin = [Infinity, Infinity, Infinity];
    const cmax = [-Infinity, -Infinity, -Infinity];
    for (let i = first; i < first + count; i++) {
      const prim = order[i] ?? 0;
      grow(box, boxes, prim);
      for (let axis = 0; axis < 3; axis++) {
        const c = centroid(prim, axis);
        cmin[axis] = Math.min(cmin[axis] ?? 0, c);
        cmax[axis] = Math.max(cmax[axis] ?? 0, c);
      }
    }
    for (let k = 0; k < 6; k++) bounds[node * 6 + k] = box[k] ?? 0;
    links[node * 2] = first;
    links[node * 2 + 1] = count;
    if (count <= LEAF_SIZE) return;

    // The cheapest of the BINS - 1 planes on each axis
    let bestAxis = -1;
    let bestPlane = 0;
    let bestCost = Infinity;
    // The same arithmetic as the binning below, so a box lands on the side of the plane its bin is on
    const binOf = (prim: number, axis: number): number =>
      Math.min(BINS - 1, Math.floor((centroid(prim, axis) - (cmin[axis] ?? 0)) * (BINS / ((cmax[axis] ?? 0) - (cmin[axis] ?? 0)))));
    for (let axis = 0; axis < 3; axis++) {
      if (!((cmax[axis] ?? 0) - (cmin[axis] ?? 0) > 0)) continue;
      binCount.fill(0);
      for (let b = 0; b < BINS; b++) binBox.set(emptyBox(), b * 6);
      const scale = BINS / ((cmax[axis] ?? 0) - (cmin[axis] ?? 0));
      const low = cmin[axis] ?? 0;
      for (let i = first; i < first + count; i++) {
        const prim = order[i] ?? 0;
        const b = Math.min(BINS - 1, Math.floor(((centroids[prim * 3 + axis] ?? 0) - low) * scale));
        binCount[b] = (binCount[b] ?? 0) + 1;
        for (let k = 0; k < 3; k++) {
          binBox[b * 6 + k] = Math.min(binBox[b * 6 + k] ?? 0, boxes[prim * 6 + k] ?? 0);
          binBox[b * 6 + 3 + k] = Math.max(binBox[b * 6 + 3 + k] ?? 0, boxes[prim * 6 + 3 + k] ?? 0);
        }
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

    let mid: number;
    const worthIt = bestAxis >= 0 && bestCost < count * halfArea(box);
    if (worthIt) {
      let i = first;
      let j = first + count - 1;
      while (i <= j) {
        const prim = order[i] ?? 0;
        if (binOf(prim, bestAxis) < bestPlane) i++;
        else {
          order[i] = order[j] ?? 0;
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
      f32[node * NODE_WORDS + k] = roundDown(bounds[node * 6 + k] ?? 0);
      f32[node * NODE_WORDS + 4 + k] = roundUp(bounds[node * 6 + 3 + k] ?? 0);
    }
    u32[node * NODE_WORDS + 3] = links[node * 2] ?? 0;
    u32[node * NODE_WORDS + 7] = links[node * 2 + 1] ?? 0;
  }
  return { nodes, nodeCount, order };
}

/** Widens box by the index-th of boxes */
function grow(box: number[], boxes: Float64Array, index: number): void {
  for (let k = 0; k < 3; k++) {
    box[k] = Math.min(box[k] ?? 0, boxes[index * 6 + k] ?? 0);
    box[3 + k] = Math.max(box[3 + k] ?? 0, boxes[index * 6 + 3 + k] ?? 0);
  }
}

function halfArea(box: ArrayLike<number>): number {
  const x = (box[3] ?? 0) - (box[0] ?? 0);
  const y = (box[4] ?? 0) - (box[1] ?? 0);
  const z = (box[5] ?? 0) - (box[2] ?? 0);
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
