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

  // The nodes as the tree has them, with more room as they come (a tree of leaves of two has as many nodes as
  // items, and more where items are held twice or alone)
  let words = new Uint32Array((Math.ceil(total * 1.5) + 2) * NODE_WORDS);
  let floats = new Float32Array(words.buffer);
  let nodeCount = 1;
  /** Two more nodes, one after the other: the first one's number */
  const twoNodes = (): number => {
    if ((nodeCount + 2) * NODE_WORDS > words.length) {
      const held = words;
      words = new Uint32Array(held.length * 2);
      floats = new Float32Array(words.buffer);
      words.set(held);
    }
    nodeCount += 2;
    return nodeCount - 2;
  };

  // What each node on the way down holds, list after list: a node writes its two children's lists past the last one,
  // and that room is free again when both are done
  let lists = new Uint32Array(total * 2);
  for (let i = 0; i < total; i++) lists[i] = i;
  let top = total;
  const room = (more: number): void => {
    if (top + more <= lists.length) return;
    const held = lists;
    lists = new Uint32Array(Math.max(held.length * 2, top + more));
    lists.set(held.subarray(0, top));
  };

  // The items in the order the leaves first hold them, and each item's place in it
  const order = new Uint32Array(total);
  let placed = 0;
  const placeOf = new Int32Array(total).fill(-1);
  const place = (ref: number): number => {
    const item = refItem[ref] ?? 0;
    let at = placeOf[item] ?? -1;
    if (at < 0) {
      at = placed++;
      order[at] = item;
      placeOf[item] = at;
    }
    return at;
  };

  // For the two children of each node on the way down: the child's box, then the box of its items' middles (twelve
  // numbers). A node that parts its list knows them as it parts; else the child finds its own.
  const frames = new Float64Array((MAX_DEPTH + 2) * 24);
  /** The box of what a list holds and the box of its items' middles, at `at` in frames */
  const measure = (start: number, end: number, at: number): void => {
    empty(frames, at);
    empty(frames, at + 6);
    for (let i = start; i < end; i++) widen(at, (lists[i] ?? 0) * 6);
  };
  /** Widens the two boxes at `at` in frames by the box at `o` in refBox and by its middle */
  const widen = (at: number, o: number): void => {
    for (let k = 0; k < 3; k++) {
      const lo = refBox[o + k] ?? 0;
      const hi = refBox[o + 3 + k] ?? 0;
      const c = (lo + hi) / 2;
      frames[at + k] = Math.min(frames[at + k] ?? 0, lo);
      frames[at + 3 + k] = Math.max(frames[at + 3 + k] ?? 0, hi);
      frames[at + 6 + k] = Math.min(frames[at + 6 + k] ?? 0, c);
      frames[at + 9 + k] = Math.max(frames[at + 9 + k] ?? 0, c);
    }
  };

  // Bins for a cut of the list: the three axes' one after the other, and for each axis the bins that hold something
  // (bit b: bin b; the others' boxes and counts are an earlier node's)
  const binBox = new Float64Array(3 * BINS * 6);
  const binCount = new Uint32Array(3 * BINS);
  const used = new Int32Array(3);
  const scale = new Float64Array(3);
  const rightCost = new Float64Array(BINS);
  const sweep = new Float64Array(6);
  let bestAxis = -1;
  let bestPlane = 0;
  let bestCost = Infinity;
  /**
   * The cheapest of the BINS - 1 planes on each axis that part a list by where its items' middles are (bestAxis,
   * bestPlane: the first bin right of it, bestCost), the node's boxes being at `at` in frames
   */
  const binList = (start: number, end: number, at: number): void => {
    bestAxis = -1;
    bestCost = Infinity;
    for (let axis = 0; axis < 3; axis++) {
      const spread = (frames[at + 9 + axis] ?? 0) - (frames[at + 6 + axis] ?? 0);
      scale[axis] = spread > 0 ? BINS / spread : 0;
      used[axis] = 0;
    }
    for (let i = start; i < end; i++) {
      const o = (lists[i] ?? 0) * 6;
      for (let axis = 0; axis < 3; axis++) {
        const perBin = scale[axis] ?? 0;
        if (perBin === 0) continue;
        const c = ((refBox[o + axis] ?? 0) + (refBox[o + 3 + axis] ?? 0)) / 2;
        const bin = Math.min(BINS - 1, Math.floor((c - (frames[at + 6 + axis] ?? 0)) * perBin));
        // (a middle that is no number is in no bin)
        if (!(bin >= 0)) continue;
        const b = axis * BINS + bin;
        const q = b * 6;
        const bins = used[axis] ?? 0;
        if ((bins & (1 << bin)) === 0) {
          // The first in its bin
          used[axis] = bins | (1 << bin);
          binCount[b] = 1;
          for (let k = 0; k < 6; k++) binBox[q + k] = refBox[o + k] ?? 0;
        } else {
          binCount[b] = (binCount[b] ?? 0) + 1;
          binBox[q] = Math.min(binBox[q] ?? 0, refBox[o] ?? 0);
          binBox[q + 1] = Math.min(binBox[q + 1] ?? 0, refBox[o + 1] ?? 0);
          binBox[q + 2] = Math.min(binBox[q + 2] ?? 0, refBox[o + 2] ?? 0);
          binBox[q + 3] = Math.max(binBox[q + 3] ?? 0, refBox[o + 3] ?? 0);
          binBox[q + 4] = Math.max(binBox[q + 4] ?? 0, refBox[o + 4] ?? 0);
          binBox[q + 5] = Math.max(binBox[q + 5] ?? 0, refBox[o + 5] ?? 0);
        }
      }
    }
    for (let axis = 0; axis < 3; axis++) {
      // Only the bins that hold something: a plane after an empty bin costs what the plane before that bin costs
      const bins = used[axis] ?? 0;
      const first = axis * BINS;
      // Area × count of everything from each bin on, from the right; then sweep from the left
      empty(sweep, 0);
      let n = 0;
      for (let left = bins; left !== 0; ) {
        const b = 31 - Math.clz32(left);
        left ^= 1 << b;
        n += binCount[first + b] ?? 0;
        grow(sweep, 0, binBox, (first + b) * 6);
        rightCost[b] = n * halfArea(sweep, 0);
      }
      empty(sweep, 0);
      n = 0;
      for (let left = bins; left !== 0; ) {
        const b = 31 - Math.clz32(left & -left);
        left ^= 1 << b;
        // (the last bin that holds something has nothing to its right)
        if (left === 0) break;
        n += binCount[first + b] ?? 0;
        grow(sweep, 0, binBox, (first + b) * 6);
        const cost = n * halfArea(sweep, 0) + (rightCost[31 - Math.clz32(left & -left)] ?? 0);
        if (cost < bestCost) {
          bestCost = cost;
          bestAxis = axis;
          bestPlane = b + 1;
        }
      }
    }
  };

  // The two sides of a cut (a box each), and the same with one more item whole in them
  const sides = new Float64Array(12);
  const whole = new Float64Array(12);
  const part = new Float64Array(6);
  /** Whether the two sides of the list's best cut share more than OVERLAP of the root's area */
  const sidesOverlap = (): boolean => {
    empty(sides, 0);
    empty(sides, 6);
    for (let left = used[bestAxis] ?? 0; left !== 0; ) {
      const b = 31 - Math.clz32(left);
      left ^= 1 << b;
      grow(sides, b < bestPlane ? 0 : 6, binBox, (bestAxis * BINS + b) * 6);
    }
    for (let k = 0; k < 3; k++) {
      part[k] = Math.max(sides[k] ?? 0, sides[6 + k] ?? 0);
      part[3 + k] = Math.min(sides[3 + k] ?? 0, sides[9 + k] ?? 0);
    }
    return overlapArea(part) > OVERLAP * rootArea;
  };

  // Bins for a cut of the space: what of the items lies in each, how many start in it and how many end in it
  const cutBox = new Float64Array(BINS * 6);
  const cutEnter = new Uint32Array(BINS);
  const cutLeave = new Uint32Array(BINS);
  let cutAxis = 0;
  let cutAt = 0;
  let cutCost = Infinity;
  /** The cheapest of the planes that cut the space a node fills (cutAxis, cutAt, cutCost); false where there is none */
  const binSpace = (start: number, end: number, at: number, clip: Clip): boolean => {
    const count = end - start;
    cutCost = Infinity;
    // Across the box's longest side only: the other two cost twice the time to build for 3% fewer nodes visited
    let axis = 0;
    for (let k = 1; k < 3; k++) if ((frames[at + 3 + k] ?? 0) - (frames[at + k] ?? 0) > (frames[at + 3 + axis] ?? 0) - (frames[at + axis] ?? 0)) axis = k;
    const low = frames[at + axis] ?? 0;
    const high = frames[at + 3 + axis] ?? 0;
    const width = (high - low) / BINS;
    if (!(width > 0)) return false;
    const planeAt = (b: number): number => (b === BINS ? high : low + b * width);
    cutEnter.fill(0);
    cutLeave.fill(0);
    for (let b = 0; b < BINS; b++) empty(cutBox, b * 6);
    for (let i = start; i < end; i++) {
      const ref = lists[i] ?? 0;
      const o = ref * 6;
      const first = Math.min(BINS - 1, Math.max(0, Math.floor(((refBox[o + axis] ?? 0) - low) / width)));
      const last = Math.min(BINS - 1, Math.max(first, Math.floor(((refBox[o + 3 + axis] ?? 0) - low) / width)));
      cutEnter[first] = (cutEnter[first] ?? 0) + 1;
      cutLeave[last] = (cutLeave[last] ?? 0) + 1;
      if (first === last) {
        grow(cutBox, first * 6, refBox, o);
        continue;
      }
      for (let b = first; b <= last; b++) {
        if (!clip(refItem[ref] ?? 0, axis, planeAt(b), planeAt(b + 1), part)) continue;
        within(part, refBox, o);
        if (holds(part)) grow(cutBox, b * 6, part, 0);
      }
    }
    empty(sweep, 0);
    let n = 0;
    for (let b = BINS - 1; b > 0; b--) {
      n += cutLeave[b] ?? 0;
      grow(sweep, 0, cutBox, b * 6);
      rightCost[b] = n * halfArea(sweep, 0);
      cutLeave[b] = n;
    }
    empty(sweep, 0);
    n = 0;
    for (let b = 0; b < BINS - 1; b++) {
      n += cutEnter[b] ?? 0;
      grow(sweep, 0, cutBox, b * 6);
      // A cut that leaves all of them on one side gains nothing and may never end
      if (n === 0 || n >= count || (cutLeave[b + 1] ?? 0) === 0 || (cutLeave[b + 1] ?? 0) >= count) continue;
      const cost = n * halfArea(sweep, 0) + (rightCost[b + 1] ?? 0);
      if (cost < cutCost) {
        cutCost = cost;
        cutAxis = axis;
        cutAt = planeAt(b + 1);
      }
    }
    return cutCost < Infinity;
  };

  // How many of a node's items its two children hold, once one of the three below has made their lists
  let nLeft = 0;
  let nRight = 0;
  // The items a cut of the space goes through: each one's number, the boxes of its two parts, and where it goes
  // (0: whole to the left, 1: whole to the right, 2: a part to each)
  let across = new Uint32Array(64);
  let acrossParts = new Float64Array(64 * 12);
  let acrossTo = new Uint8Array(64);
  /**
   * The children's lists by the cut of the space, from `from`; false, and nothing changed, where the cut would
   * leave a side with nothing or with no less than the node has
   */
  const cutSpace = (start: number, end: number, from: number, clip: Clip): boolean => {
    const count = end - start;
    // Those wholly on a side, in the room of the left list and of the right list (each at most `count`); those on
    // both sides wait, each with the boxes of its two parts
    room(2 * count);
    const rights = from + count;
    let lefts = 0;
    let more = 0;
    let crossing = 0;
    empty(sides, 0);
    empty(sides, 6);
    for (let i = start; i < end; i++) {
      const ref = lists[i] ?? 0;
      const o = ref * 6;
      let side = (refBox[o + 3 + cutAxis] ?? 0) <= cutAt ? 0 : (refBox[o + cutAxis] ?? 0) >= cutAt ? 1 : -1;
      if (side < 0) {
        if (crossing === across.length) {
          const [refs, parts] = [across, acrossParts];
          across = new Uint32Array(crossing * 2);
          acrossParts = new Float64Array(crossing * 24);
          acrossTo = new Uint8Array(crossing * 2);
          across.set(refs);
          acrossParts.set(parts);
        }
        const item = refItem[ref] ?? 0;
        let both = true;
        for (let half = 0; half < 2 && both; half++) {
          both = clip(item, cutAxis, half === 0 ? -Infinity : cutAt, half === 0 ? cutAt : Infinity, part);
          if (both) {
            within(part, refBox, o);
            both = holds(part);
            acrossParts.set(part, crossing * 12 + half * 6);
          }
        }
        if (both) {
          across[crossing] = ref;
          grow(sides, 0, acrossParts, crossing * 12);
          grow(sides, 6, acrossParts, crossing * 12 + 6);
          crossing++;
          continue;
        }
        // A part the arithmetic lost: it stays whole on the left
        side = 0;
      }
      if (side === 0) lists[from + lefts++] = ref;
      else lists[rights + more++] = ref;
      grow(sides, side * 6, refBox, o);
    }
    // One that is cut is held twice. Where holding it whole on one side costs less (the side's box grows little,
    // or not at all), it is not cut.
    let [inLeft, inRight] = [lefts + crossing, more + crossing];
    for (let i = 0; i < crossing; i++) {
      const o = (across[i] ?? 0) * 6;
      whole.set(sides);
      grow(whole, 0, refBox, o);
      grow(whole, 6, refBox, o);
      const [areaLeft, areaRight] = [halfArea(sides, 0), halfArea(sides, 6)];
      const cut = areaLeft * inLeft + areaRight * inRight;
      const toLeft = halfArea(whole, 0) * inLeft + areaRight * (inRight - 1);
      const toRight = areaLeft * (inLeft - 1) + halfArea(whole, 6) * inRight;
      if (toLeft <= cut && toLeft <= toRight) {
        acrossTo[i] = 0;
        sides.set(whole.subarray(0, 6), 0);
        inRight--;
      } else if (toRight <= cut) {
        acrossTo[i] = 1;
        sides.set(whole.subarray(6), 6);
        inLeft--;
      } else acrossTo[i] = 2;
    }
    if (inLeft === 0 || inRight === 0 || inLeft >= count || inRight >= count) return false;
    for (let i = 0; i < crossing; i++) {
      const ref = across[i] ?? 0;
      const to = acrossTo[i] ?? 0;
      if (to === 2) {
        // The part on the right becomes a reference of its own
        const made = another(refItem[ref] ?? 0);
        for (let k = 0; k < 6; k++) {
          refBox[made * 6 + k] = acrossParts[i * 12 + 6 + k] ?? 0;
          refBox[ref * 6 + k] = acrossParts[i * 12 + k] ?? 0;
        }
        lists[rights + more++] = made;
      }
      if (to === 1) lists[rights + more++] = ref;
      else lists[from + lefts++] = ref;
    }
    lists.copyWithin(from + lefts, rights, rights + more);
    nLeft = lefts;
    nRight = more;
    return true;
  };

  /**
   * The children's lists by the list's best cut, from `from`, and with them each child's box and its middles' box
   * (at `child` in frames, and twelve numbers on)
   */
  const partList = (start: number, end: number, at: number, child: number, from: number): void => {
    const bins = used[bestAxis] ?? 0;
    let lefts = 0;
    for (let b = 0; b < bestPlane; b++) if ((bins & (1 << b)) !== 0) lefts += binCount[bestAxis * BINS + b] ?? 0;
    room(end - start);
    for (let k = 0; k < 24; k += 6) empty(frames, child + k);
    const least = frames[at + 6 + bestAxis] ?? 0;
    const perBin = scale[bestAxis] ?? 0;
    let left = from;
    let right = from + lefts;
    for (let i = start; i < end; i++) {
      const ref = lists[i] ?? 0;
      const o = ref * 6;
      const middle = ((refBox[o + bestAxis] ?? 0) + (refBox[o + 3 + bestAxis] ?? 0)) / 2;
      if (Math.min(BINS - 1, Math.floor((middle - least) * perBin)) < bestPlane) {
        lists[left++] = ref;
        widen(child, o);
      } else {
        lists[right++] = ref;
        widen(child + 12, o);
      }
    }
    nLeft = lefts;
    nRight = end - start - lefts;
  };

  /** The children's lists by halving the list along the axis its middles spread most on, from `from` */
  const halve = (start: number, end: number, at: number, from: number): void => {
    let axis = 0;
    for (let k = 1; k < 3; k++) if ((frames[at + 9 + k] ?? 0) - (frames[at + 6 + k] ?? 0) > (frames[at + 9 + axis] ?? 0) - (frames[at + 6 + axis] ?? 0)) axis = k;
    const middle = (ref: number): number => ((refBox[ref * 6 + axis] ?? 0) + (refBox[ref * 6 + 3 + axis] ?? 0)) / 2;
    const sorted = Array.from(lists.subarray(start, end)).sort((a, b) => middle(a) - middle(b) || a - b);
    room(sorted.length);
    lists.set(sorted, from);
    nLeft = sorted.length >> 1;
    nRight = sorted.length - nLeft;
  };

  let rootArea = 0;
  /** known: whether `at` in frames has the node's box and its middles' box already */
  const subdivide = (node: number, start: number, count: number, depth: number, at: number, known: boolean): void => {
    const end = start + count;
    if (!known) measure(start, end, at);
    for (let k = 0; k < 3; k++) {
      floats[node * NODE_WORDS + NODE.lo + k] = roundDown(frames[at + k] ?? 0);
      floats[node * NODE_WORDS + NODE.hi + k] = roundUp(frames[at + 3 + k] ?? 0);
    }
    const area = halfArea(frames, at);
    if (node === 0) rootArea = area;
    if (count <= 2) {
      const first = place(lists[start] ?? 0);
      const second = count === 2 ? place(lists[start + 1] ?? 0) : first;
      words[node * NODE_WORDS + NODE.link] = first;
      words[node * NODE_WORDS + NODE.count] = second === first ? 1 : second + 2;
      return;
    }

    // The children's lists start where the lists end now: the left one's, then the right one's
    const from = top;
    let cut = false;
    let parted = false;
    // Halving the list always ends within the depth left; another cut is taken only while that still holds after it
    if (Math.ceil(Math.log2(count / 2)) < MAX_DEPTH - depth) {
      binList(start, end, at);
      // A plane that cuts the space is looked for where the list's best cut leaves the sides overlapping
      if (clip && (bestAxis < 0 || sidesOverlap()) && binSpace(start, end, at, clip) && cutCost < CUT_WORTH * bestCost && cutCost < count * area) cut = cutSpace(start, end, from, clip);
      if (!cut && bestAxis >= 0 && bestCost < count * area) {
        partList(start, end, at, depth * 24, from);
        cut = parted = true;
      }
    }
    // No plane is worth it, or the depth is short
    if (!cut) halve(start, end, at, from);
    const [left, right] = [nLeft, nRight];
    top = from + left + right;
    const child = twoNodes();
    words[node * NODE_WORDS + NODE.link] = child;
    subdivide(child, from, left, depth + 1, depth * 24, parted);
    subdivide(child + 1, from + left, right, depth + 1, depth * 24 + 12, parted);
    top = from;
  };
  subdivide(0, 0, total, 1, 0, false);

  return { nodes: words.buffer.slice(0, nodeCount * NODE_WORDS * 4), nodeCount, order };
}

/**
 * A tree's boxes put around its items where they are now (boxes: as buildBvh takes them, for the same items): the
 * tree itself stays, so it is as good as the items are near where it was built for. `nodes`: its nodes' words,
 * written over.
 */
export function refitBvh(nodes: Uint32Array, boxes: Float64Array): void {
  const floats = new Float32Array(nodes.buffer, nodes.byteOffset, nodes.length);
  const box = new Float64Array(6);
  // A node's children come after it
  for (let node = nodes.length / NODE_WORDS - 1; node >= 0; node--) {
    const [link, count] = [nodes[node * NODE_WORDS + NODE.link] ?? 0, nodes[node * NODE_WORDS + NODE.count] ?? 0];
    empty(box, 0);
    if (count > 0) {
      // (a leaf's one item or two: leafItems, without its array)
      grow(box, 0, boxes, link * 6);
      if (count > 1) grow(box, 0, boxes, (count - 2) * 6);
    } else
      for (let child = link; child < link + 2; child++)
        for (let k = 0; k < 3; k++) {
          box[k] = Math.min(box[k] ?? 0, floats[child * NODE_WORDS + NODE.lo + k] ?? 0);
          box[3 + k] = Math.max(box[3 + k] ?? 0, floats[child * NODE_WORDS + NODE.hi + k] ?? 0);
        }
    for (let k = 0; k < 3; k++) {
      floats[node * NODE_WORDS + NODE.lo + k] = roundDown(box[k] ?? 0);
      floats[node * NODE_WORDS + NODE.hi + k] = roundUp(box[3 + k] ?? 0);
    }
  }
}

/** The items of a leaf: one or two */
export function leafItems(link: number, count: number): number[] {
  return count === 1 ? [link] : [link, count - 2];
}

/** Six numbers from `at`: the box that holds nothing */
function empty(box: Float64Array, at: number): void {
  box[at] = box[at + 1] = box[at + 2] = Infinity;
  box[at + 3] = box[at + 4] = box[at + 5] = -Infinity;
}

/** Widens the box at `at` by the box at `from` in boxes */
function grow(box: Float64Array, at: number, boxes: Float64Array, from: number): void {
  for (let k = 0; k < 3; k++) {
    box[at + k] = Math.min(box[at + k] ?? 0, boxes[from + k] ?? 0);
    box[at + 3 + k] = Math.max(box[at + 3 + k] ?? 0, boxes[from + 3 + k] ?? 0);
  }
}

/** Narrows box to what of it is inside the box that starts at `from` in boxes */
function within(box: Float64Array, boxes: Float64Array, from: number): void {
  for (let k = 0; k < 3; k++) {
    box[k] = Math.max(box[k] ?? 0, boxes[from + k] ?? 0);
    box[3 + k] = Math.min(box[3 + k] ?? 0, boxes[from + 3 + k] ?? 0);
  }
}

/** Whether a box holds anything: no side of it is turned round */
const holds = (box: Float64Array): boolean => (box[0] ?? 0) <= (box[3] ?? 0) && (box[1] ?? 0) <= (box[4] ?? 0) && (box[2] ?? 0) <= (box[5] ?? 0);

function halfArea(box: Float64Array, at: number): number {
  const x = (box[at + 3] ?? 0) - (box[at] ?? 0);
  const y = (box[at + 4] ?? 0) - (box[at + 1] ?? 0);
  const z = (box[at + 5] ?? 0) - (box[at + 2] ?? 0);
  return x * y + y * z + z * x;
}

/** The area of what two boxes share (its box given), 0 where they do not meet */
function overlapArea(box: Float64Array): number {
  const x = Math.max(0, (box[3] ?? 0) - (box[0] ?? 0));
  const y = Math.max(0, (box[4] ?? 0) - (box[1] ?? 0));
  const z = Math.max(0, (box[5] ?? 0) - (box[2] ?? 0));
  return holds(box) ? x * y + y * z + z * x : 0;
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
