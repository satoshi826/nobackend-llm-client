// The points of a surface that shader nodes are worked out at, a batch at a time, and what the mesh has at each: its
// place, normal, UVs and colors, mixed from the corners of the triangle the point is on
import { at, normalize, normalMatrix, transformDir, transformPoint, type Mat4, type Vec3 } from '../math';
import type { MeshData } from '../mesh';
import { triangulate } from '../polyfill';
import { Mesh, type Obj } from '../scene';

/** One number for each point */
export type Column = Float32Array;
/** A vector or a color for each point */
export type Columns = [Column, Column, Column];

export const filled = (n: number, v: number): Column => new Float32Array(n).fill(v);
/** The columns of a function of the point's number */
export function columns(n: number, f: (i: number) => Vec3): Columns {
  const out: Columns = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) {
    const v = f(i);
    for (let k = 0; k < 3; k++) (out[k] ?? out[0])[i] = v[k] ?? 0;
  }
  return out;
}
export const vecAt = ([x, y, z]: Columns, i: number): Vec3 => [x[i] ?? 0, y[i] ?? 0, z[i] ?? 0];

/** An object's evaluated mesh cut into triangles, with what its corners have */
export class Surface {
  readonly object: Obj;
  readonly me: MeshData;
  readonly world: Mat4;
  /** Three corners a triangle, and the face it is from */
  readonly corners: Int32Array;
  readonly faceOf: Int32Array;
  private readonly kept = new Map<string, Float32Array>();
  private readonly shading: () => Vec3[];

  /** shading: gives the normals of its corners, where these are known already */
  constructor(object: Obj, me: MeshData, shading = (): Vec3[] => me.cornerNormals()) {
    this.shading = shading;
    this.object = object;
    this.me = me;
    this.world = object.matrixWorld;
    const corners: number[] = [];
    const faces: number[] = [];
    for (let f = 0; f < me.faceCount; f++) {
      const cut = triangulate(me, f);
      for (const l of cut) corners.push(l);
      for (let i = 0; i < cut.length; i += 3) faces.push(f);
    }
    this.corners = Int32Array.from(corners);
    this.faceOf = Int32Array.from(faces);
  }

  /** A normal of the world in the object's own space */
  localNormal([x, y, z]: Vec3): Vec3 {
    const { world: m } = this;
    return normalize([(m[0] ?? 0) * x + (m[4] ?? 0) * y + (m[8] ?? 0) * z, (m[1] ?? 0) * x + (m[5] ?? 0) * y + (m[9] ?? 0) * z, (m[2] ?? 0) * x + (m[6] ?? 0) * y + (m[10] ?? 0) * z]);
  }

  /** Numbers worked out once in a bake and kept under a name: of the mesh's corners, so many for each, or of an image */
  once(name: string, make: () => Float32Array): Float32Array {
    const have = this.kept.get(name) ?? make();
    this.kept.set(name, have);
    return have;
  }
  /** Three numbers for each corner */
  private each(name: string, make: () => (loop: number, face: number) => Vec3): Float32Array {
    return this.once(name, () => {
      const { me } = this;
      const f = make();
      const out = new Float32Array(me.loopCount * 3);
      for (let face = 0; face < me.faceCount; face++) {
        const from = at(me.loopStart, face);
        for (let l = from; l < from + at(me.loopTotal, face); l++) out.set(f(l, face), l * 3);
      }
      return out;
    });
  }
  places(): Float32Array {
    return this.each('place', () => (l) => this.me.vert(at(this.me.loopVert, l)));
  }
  /** The shading's normals, in the object's space and in the world's */
  localNormals(): Float32Array {
    return this.each('own normal', () => {
      const all = this.shading();
      return (l) => all[l] ?? [0, 0, 1];
    });
  }
  normals(): Float32Array {
    return this.each('normal', () => {
      const all = this.shading();
      const turn = normalMatrix(this.world);
      return (l) => normalize(transformDir(turn, all[l] ?? [0, 0, 1]));
    });
  }
  /** The normals of the vertices in the object's space, as if every face were smooth */
  vertexNormals(): Float32Array {
    return this.each('vertex normal', () => {
      const all = this.me.vertexNormals();
      return (l) => all[at(this.me.loopVert, l)] ?? [0, 0, 1];
    });
  }
  /** The way each corner's face lies, whatever its shading */
  faceNormals(): Float32Array {
    return this.each('face normal', () => {
      const all = this.me.faceNormals();
      const turn = normalMatrix(this.world);
      return (_l, f) => normalize(transformDir(turn, all[f] ?? [0, 0, 1]));
    });
  }
  /** Where a corner is in the box around the object's own mesh, before its modifiers: 0 to 1 on each side */
  generated(): Float32Array {
    return this.each('generated', () => {
      const { data } = this.object;
      const own = data instanceof Mesh ? data.data : this.me;
      const lo: Vec3 = [Infinity, Infinity, Infinity];
      const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
      own.co.forEach((x, i) => {
        lo[i % 3] = Math.min(at(lo, i % 3), x);
        hi[i % 3] = Math.max(at(hi, i % 3), x);
      });
      const share = (x: number, k: number): number => (at(hi, k) > at(lo, k) ? (x - at(lo, k)) / (at(hi, k) - at(lo, k)) : 0.5);
      return (l) => {
        const [x, y, z] = this.me.vert(at(this.me.loopVert, l));
        return [share(x, 0), share(y, 1), share(z, 2)];
      };
    });
  }
}

/** Points on a surface: the triangle each is on, how much of it is the second and the third corner's, and how that changes a pixel to the right and a pixel up */
export class Points {
  readonly n: number;
  readonly on: Surface;
  readonly tri: Int32Array;
  readonly b: Column;
  readonly c: Column;
  readonly step: { bx: Column; cx: Column; by: Column; cy: Column };
  private readonly kept = new Map<Float32Array, Column[]>();

  constructor(on: Surface, tri: Int32Array, b: Column, c: Column, step: Points['step']) {
    this.on = on;
    this.n = tri.length;
    this.tri = tri;
    this.b = b;
    this.c = c;
    this.step = step;
  }

  /** Some of the points, by their numbers */
  pick(which: Int32Array): Points {
    const of = (v: Column): Column => {
      const out = new Float32Array(which.length);
      for (let k = 0; k < which.length; k++) out[k] = v[which[k] ?? 0] ?? 0;
      return out;
    };
    const { bx, cx, by, cy } = this.step;
    return new Points(this.on, which.map((i) => this.tri[i] ?? 0), of(this.b), of(this.c), { bx: of(bx), cx: of(cx), by: of(by), cy: of(cy) });
  }

  /** The points moved by so much of a pixel */
  moved(x: number, y: number): Points {
    const { b, c, step } = this;
    return new Points(this.on, this.tri, b.map((v, i) => v + (step.bx[i] ?? 0) * x + (step.by[i] ?? 0) * y), c.map((v, i) => v + (step.cx[i] ?? 0) * x + (step.cy[i] ?? 0) * y), step);
  }

  /** What the corners have, mixed at each point: a column for each of the numbers a corner has */
  mix(corner: Float32Array, size: number): Column[] {
    const have = this.kept.get(corner);
    if (have) return have;
    const { corners } = this.on;
    const out = Array.from({ length: size }, (_, k) => {
      const col = new Float32Array(this.n);
      for (let i = 0; i < this.n; i++) {
        const t = (this.tri[i] ?? 0) * 3;
        const b = this.b[i] ?? 0;
        const c = this.c[i] ?? 0;
        col[i] = (corner[(corners[t] ?? 0) * size + k] ?? 0) * (1 - b - c) + (corner[(corners[t + 1] ?? 0) * size + k] ?? 0) * b + (corner[(corners[t + 2] ?? 0) * size + k] ?? 0) * c;
      }
      return col;
    });
    this.kept.set(corner, out);
    return out;
  }
  mix3(corner: Float32Array): Columns {
    const [x, y, z] = this.mix(corner, 3);
    return x && y && z ? [x, y, z] : columns(this.n, () => [0, 0, 0]);
  }

  /** Where the points are in the object's own space, and in the world's */
  places(): Columns {
    return this.mix3(this.on.places());
  }
  worldPlaces(): Columns {
    const p = this.places();
    return columns(this.n, (i) => transformPoint(this.on.world, vecAt(p, i)));
  }
  generated(): Columns {
    return this.mix3(this.on.generated());
  }
  /** The shading's normals in world space */
  normals(): Columns {
    const n = this.mix3(this.on.normals());
    return columns(this.n, (i) => normalize(vecAt(n, i)));
  }
  faceNormals(): Columns {
    return this.mix3(this.on.faceNormals());
  }
}

/** Things numbered from 0 put together in groups: a number for the group of each */
export function grouping(n: number): { of: (i: number) => number; join: (a: number, b: number) => void } {
  const into = Int32Array.from({ length: n }, (_, i) => i);
  const of = (i: number): number => {
    while (into[i] !== i) i = into[i] = into[into[i] ?? 0] ?? 0;
    return i;
  };
  return {
    of,
    join: (a, b) => {
      into[of(a)] = of(b);
    }
  };
}
