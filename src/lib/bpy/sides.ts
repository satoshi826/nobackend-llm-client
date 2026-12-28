// How the faces of a mesh meet along their edges, in flat arrays
import type { MeshData } from './mesh';
import { Edges } from './rows';

/** The edges faces run along, numbered in the order the corners come to them: the mesh may have others, on no face */
export class Sides {
  readonly edges: Edges;
  /** The edge from each corner to the next of its face */
  readonly ofCorner: Int32Array;
  /** The face of each corner */
  readonly faceOf: Int32Array;
  /** How many faces are on each edge */
  readonly uses: Int32Array;
  /** The corners from which its first two faces run along each edge; -1 for a face it does not have */
  readonly first: Int32Array;
  readonly second: Int32Array;

  /** Of all faces, or of some, one after another */
  constructor({ loopStart, loopTotal, loopVert }: Pick<MeshData, 'loopStart' | 'loopTotal' | 'loopVert'>, faces?: number[]) {
    const n = loopVert.length;
    this.edges = new Edges(n / 2);
    this.ofCorner = new Int32Array(n).fill(-1);
    this.faceOf = new Int32Array(n);
    this.uses = new Int32Array(n);
    this.first = new Int32Array(n).fill(-1);
    this.second = new Int32Array(n).fill(-1);
    const count = faces?.length ?? loopStart.length;
    for (let i = 0; i < count; i++) {
      const f = faces ? (faces[i] ?? 0) : i;
      const s = loopStart[f] ?? 0;
      const end = s + (loopTotal[f] ?? 0);
      for (let l = s; l < end; l++) {
        const e = this.edges.of(loopVert[l] ?? 0, loopVert[l + 1 === end ? s : l + 1] ?? 0);
        const used = this.uses[e] ?? 0;
        this.ofCorner[l] = e;
        this.faceOf[l] = f;
        this.uses[e] = used + 1;
        if (!used) this.first[e] = l;
        else if (used === 1) this.second[e] = l;
      }
    }
  }

  get count(): number {
    return this.edges.count;
  }
  /** How many faces run along the edge between two vertices */
  usesOf(a: number, b: number): number {
    const e = this.edges.at(a, b);
    return e < 0 ? 0 : (this.uses[e] ?? 0);
  }
  /** The first two faces on an edge, as many as it has */
  facesOn(e: number): number[] {
    return [this.first[e] ?? -1, this.second[e] ?? -1].flatMap((l) => (l < 0 ? [] : [this.faceOf[l] ?? 0]));
  }
}
