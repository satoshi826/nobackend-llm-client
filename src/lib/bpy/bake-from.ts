// Baking from other objects: a ray from each point of the object baked, inward, finds what it shows of them
import { add, at, cross, dot, invert, length, normalize, normalMatrix, scale, sub, transformDir, transformPoint, type Mat4, type Vec3 } from './math';
import type { MeshData } from './mesh';
import { Material, type Obj } from './scene';
import { filled, Points, Surface, vecAt, type Column } from './shader/points';
import { TriTree } from './tri-tree';

export interface Rays {
  /** How far out they start, in the space of the object baked */
  extrusion: number;
  /** How far they go, in the world */
  reach: number;
  /** Whether they start on a hull around the object, its vertices moved out: they lean as its normals do, also over flat faces */
  hull: boolean;
  /** A mesh with the same faces to start on in its place */
  cage?: Surface;
}
/** An object shown, with the material of each of its slots */
export interface Shown {
  object: Obj;
  me: MeshData;
  slots: (Material | null)[];
}
/** Points of one material that rays reached, and the numbers of the points they came from */
export interface Reached {
  material: Material;
  from: Int32Array;
  points: Points;
}

interface Other {
  surface: Surface;
  tree: TriTree;
  back: Mat4;
  slots: (Material | null)[];
}
/** What rays reached of one material: the numbers of the points they came from, the triangles, and how much of its second and third corner, there and what a pixel to the right and a pixel up add */
interface Hits {
  other: Other;
  slot: number;
  n: number;
  from: Int32Array;
  tri: Int32Array;
  shares: Column[];
}

export class Others {
  private readonly all: Other[];
  private readonly rays: Rays;
  /** What is without a material is Blender's gray */
  private readonly bare = new Material();

  constructor(shown: Shown[], rays: Rays) {
    this.rays = rays;
    this.all = shown.map(({ object, me, slots }) => {
      const surface = new Surface(object, me);
      return { surface, tree: new TriTree(me), back: invert(surface.world), slots };
    });
  }

  /** Where the rays from these points start, and which way they go */
  private starts(p: Points): (i: number) => { from: Vec3; way: Vec3 } {
    const { extrusion, hull, cage } = this.rays;
    if (cage) {
      const [places, outer] = [p.worldPlaces(), new Points(cage, p.tri, p.b, p.c, p.step).worldPlaces()];
      return (i) => {
        const from = vecAt(outer, i);
        return { from, way: normalize(sub(vecAt(places, i), from)) };
      };
    }
    const [places, normals] = [p.places(), p.mix3(hull ? p.on.vertexNormals() : p.on.localNormals())];
    const { world } = p.on;
    const turn = normalMatrix(world);
    return (i) => {
      const n = normalize(vecAt(normals, i));
      return { from: transformPoint(world, add(vecAt(places, i), scale(n, extrusion))), way: normalize(transformDir(turn, scale(n, -1))) };
    };
  }

  /** What the rays from these points reach first */
  reached(p: Points): Reached[] {
    const { corners } = p.on;
    const world = p.on.places();
    const start = this.starts(p);
    const found = new Map<string, Hits>();
    for (let i = 0; i < p.n; i++) {
      const { from, way } = start(i);
      let hit = { of: -1, tri: -1, far: this.rays.reach };
      for (const [of, { tree, back }] of this.all.entries()) {
        const { tri, far } = tree.ahead(transformPoint(back, from), transformDir(back, way), hit.far);
        if (tri >= 0 && (hit.of < 0 || far < hit.far)) hit = { of, tri, far };
      }
      const other = this.all[hit.of];
      if (!other) continue;
      const { surface, tree, back, slots } = other;
      const slot = Math.min(slots.length - 1, at(surface.me.materialIndex, surface.faceOf[hit.tri] ?? 0));
      const key = `${hit.of} ${slot}`;
      const hits = found.get(key) ?? { other, slot, n: 0, from: new Int32Array(p.n), tri: new Int32Array(p.n), shares: Array.from({ length: 6 }, () => filled(p.n, 0)) };
      found.set(key, hits);
      hits.from[hits.n] = i;
      hits.tri[hits.n] = hit.tri;
      const place = solver(tree.corners(hit.tri), transformDir(back, way));
      const put = (k: number, v: Vec3): void => place(v, hits.shares[k], hits.shares[k + 1], hits.n);
      put(0, sub(transformPoint(back, from), tree.corners(hit.tri)[0]));
      // How the place on the other object moves a pixel to the right and a pixel up
      const t = (p.tri[i] ?? 0) * 3;
      const [c0, c1, c2] = [vecOf(world, corners[t]), vecOf(world, corners[t + 1]), vecOf(world, corners[t + 2])];
      const [e1, e2] = [sub(c1, c0), sub(c2, c0)];
      const step = (b = 0, c = 0): Vec3 => transformDir(back, transformDir(p.on.world, add(scale(e1, b), scale(e2, c))));
      put(2, step(p.step.bx[i], p.step.cx[i]));
      put(4, step(p.step.by[i], p.step.cy[i]));
      hits.n++;
    }
    return [...found.values()].flatMap(({ other, slot, n, from, tri, shares }) => {
      const [b, c, bx, cx, by, cy] = shares.map((v) => v.slice(0, n));
      if (!b || !c || !bx || !cx || !by || !cy) return [];
      return [{ material: other.slots[slot] ?? this.bare, from: from.slice(0, n), points: new Points(other.surface, tri.slice(0, n), b, c, { bx, cx, by, cy }) }];
    });
  }
}

const vecOf = (v: Float32Array, i = 0): Vec3 => [v[i * 3] ?? 0, v[i * 3 + 1] ?? 0, v[i * 3 + 2] ?? 0];

/** For a triangle and a way through it: puts into b and c how much of its second and third corner a move, from its first, comes to when it goes that way onto the triangle's plane */
function solver([a, b, c]: [Vec3, Vec3, Vec3], way: Vec3): (v: Vec3, intoB: Column | undefined, intoC: Column | undefined, i: number) => void {
  const [e1, e2] = [sub(b, a), sub(c, a)];
  const [m1, m2] = [cross(e2, way), cross(way, e1)];
  const det = dot(e1, m1);
  // Along the triangle itself nothing can be told
  const flat = !det || Math.abs(det) < 1e-12 * length(e1) * length(e2) * length(way);
  return (v, intoB, intoC, i) => {
    if (flat || !intoB || !intoC) return;
    intoB[i] = dot(v, m1) / det;
    intoC[i] = dot(v, m2) / det;
  };
}
