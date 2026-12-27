// How the faces of a mesh meet, in flat arrays, and how they do once each corner has become a quad
import { Edges } from './rows';

// One reader for each kind of array: one that reads them all is several times slower
export const int = (a: Int32Array, i: number): number => a[i] ?? 0;
export const num = (a: Float64Array, i: number): number => a[i] ?? 0;

/** What meets at each point, one after another: those of point v are from starts[v] up to starts[v + 1] */
interface Around {
  starts: Int32Array;
  all: Int32Array;
}

/** What is at each point, from the points of each thing in turn */
function gathered(points: Int32Array, count: number, per: number): Around {
  const starts = new Int32Array(count + 1);
  for (let i = 0; i < points.length; i++) starts[int(points, i) + 1] = int(starts, int(points, i) + 1) + 1;
  for (let v = 0; v < count; v++) starts[v + 1] = int(starts, v + 1) + int(starts, v);
  const next = starts.slice();
  const all = new Int32Array(points.length);
  for (let i = 0; i < points.length; i++) {
    const v = int(points, i);
    const place = int(next, v);
    all[place] = Math.floor(i / per);
    next[v] = place + 1;
  }
  return { starts, all };
}

/** Faces over points. Edges are numbered in the order the corners come to them */
export class Net {
  /** How many points there are */
  readonly count: number;
  /** The first corner of each face, and the end of the last */
  readonly starts: Int32Array;
  /** The point of each corner */
  readonly points: Int32Array;
  /** The edge from each corner to the next of its face */
  readonly edges: Int32Array;
  /** The two points of each edge, the lower first */
  readonly ends: Int32Array;
  /** How many faces are on each edge, and the first two of them */
  readonly uses: Int32Array;
  readonly beside: Int32Array;
  private edgesAt: Around | undefined;
  private cornersAt: Around | undefined;

  constructor(count: number, starts: Int32Array, points: Int32Array, edges: Int32Array, edgeCount: number) {
    this.count = count;
    this.starts = starts;
    this.points = points;
    this.edges = edges;
    this.ends = new Int32Array(edgeCount * 2);
    this.uses = new Int32Array(edgeCount);
    this.beside = new Int32Array(edgeCount * 2);
    for (let f = 0; f < this.faceCount; f++) {
      const [s, end] = [int(starts, f), int(starts, f + 1)];
      for (let l = s; l < end; l++) {
        const [e, a, b] = [int(edges, l), int(points, l), int(points, l + 1 < end ? l + 1 : s)];
        const used = int(this.uses, e);
        if (!used) {
          this.ends[e * 2] = Math.min(a, b);
          this.ends[e * 2 + 1] = Math.max(a, b);
        }
        if (used < 2) this.beside[e * 2 + used] = f;
        this.uses[e] = used + 1;
      }
    }
  }

  static of(count: number, starts: Int32Array, points: Int32Array): Net {
    const have = new Edges(points.length);
    const edges = new Int32Array(points.length);
    for (let f = 0; f < starts.length - 1; f++) {
      const [s, end] = [int(starts, f), int(starts, f + 1)];
      for (let l = s; l < end; l++) edges[l] = have.of(int(points, l), int(points, l + 1 < end ? l + 1 : s));
    }
    return new Net(count, starts, points, edges, have.count);
  }

  get faceCount(): number {
    return this.starts.length - 1;
  }
  get edgeCount(): number {
    return this.uses.length;
  }
  /** The points of a face */
  face(f: number): number[] {
    const found: number[] = [];
    for (let l = int(this.starts, f); l < int(this.starts, f + 1); l++) found.push(int(this.points, l));
    return found;
  }
  /** The end of an edge that is not this one */
  across(e: number, v: number): number {
    const a = int(this.ends, e * 2);
    return a === v ? int(this.ends, e * 2 + 1) : a;
  }
  /** The edges at each point */
  get pointEdges(): Around {
    return (this.edgesAt ??= gathered(this.ends, this.count, 2));
  }
  /** The corners at each point */
  get pointCorners(): Around {
    return (this.cornersAt ??= gathered(this.points, this.count, 1));
  }

  /**
   * Each corner as a quad. The points keep their numbers; those on the faces come after them, then those on the edges.
   * `halves` has the two parts of each edge, that at its lower point first
   */
  split(): { net: Net; halves: Int32Array } {
    const { starts, points, edges, ends, count, faceCount, edgeCount } = this;
    const [corners, onEdges] = [points.length, count + faceCount];
    const quads = new Int32Array(corners * 4);
    const sides = new Int32Array(corners * 4);
    // The halves of the edges, then the edge from each corner's edge to the middle of the face
    const numbers = new Int32Array(edgeCount * 2 + corners).fill(-1);
    let made = 0;
    for (let f = 0; f < faceCount; f++) {
      const [s, end] = [int(starts, f), int(starts, f + 1)];
      for (let l = s; l < end; l++) {
        const before = l > s ? l - 1 : end - 1;
        const [v, to, from] = [int(points, l), int(edges, l), int(edges, before)];
        // A quad's children keep its directions (Blender's grid over the quad): the i-th starts i places on. An
        // n-gon's children each start at their corner, as Blender's grid per corner does
        const turn = end - s === 4 ? l - s : 0;
        for (let j = 0; j < 4; j++) {
          const k = (j + 4 - turn) % 4;
          const side = k === 0 ? to * 2 + (int(ends, to * 2) === v ? 0 : 1) : k === 1 ? edgeCount * 2 + l : k === 2 ? edgeCount * 2 + before : from * 2 + (int(ends, from * 2) === v ? 0 : 1);
          if (int(numbers, side) < 0) numbers[side] = made++;
          quads[l * 4 + j] = k === 0 ? v : k === 1 ? onEdges + to : k === 2 ? count + f : onEdges + from;
          sides[l * 4 + j] = int(numbers, side);
        }
      }
    }
    const firsts = new Int32Array(corners + 1);
    for (let l = 0; l <= corners; l++) firsts[l] = l * 4;
    return { net: new Net(onEdges + edgeCount, firsts, quads, sides, made), halves: numbers.subarray(0, edgeCount * 2) };
  }
}
