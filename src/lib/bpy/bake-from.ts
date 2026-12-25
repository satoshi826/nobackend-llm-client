// Baking from other objects: a ray from each point of the object baked, inward, finds what it shows of them
import { add, at, cross, dot, invert, length, normalize, normalMatrix, scale, sub, transformDir, transformPoint, type Mat4, type Vec3 } from './math';
import type { MeshData } from './mesh';
import { Material, type Obj } from './scene';
import { filled, Points, Surface, vecAt } from './shader/points';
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

export class Others {
  private readonly all: { surface: Surface; tree: TriTree; back: Mat4; slots: (Material | null)[] }[];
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
    const found = new Map<string, { of: number; slot: number; from: number[]; tri: number[]; numbers: number[][] }>();
    for (let i = 0; i < p.n; i++) {
      const { from, way } = start(i);
      let hit = { of: -1, tri: -1, far: this.rays.reach };
      this.all.forEach(({ tree, back }, of) => {
        const { tri, far } = tree.ahead(transformPoint(back, from), transformDir(back, way), hit.far);
        if (tri >= 0 && (hit.of < 0 || far < hit.far)) hit = { of, tri, far };
      });
      const other = this.all[hit.of];
      if (!other) continue;
      const { me, faceOf } = other.surface;
      const place = solver(other, hit.tri, transformDir(other.back, way));
      // How the place on the other object moves a pixel to the right and a pixel up
      const t = (p.tri[i] ?? 0) * 3;
      const corner = (k: number): Vec3 => [0, 1, 2].reduce<Vec3>((v, x) => ((v[x] = world[(corners[t + k] ?? 0) * 3 + x] ?? 0), v), [0, 0, 0]);
      const [e1, e2] = [sub(corner(1), corner(0)), sub(corner(2), corner(0))];
      const step = (b: number, c: number): [number, number] => place.way(transformDir(other.back, transformDir(p.on.world, add(scale(e1, b), scale(e2, c)))));
      const slot = Math.min(other.slots.length - 1, at(me.materialIndex, at(faceOf, hit.tri)));
      const key = `${hit.of} ${slot}`;
      const group = found.get(key) ?? { of: hit.of, slot, from: [], tri: [], numbers: [] };
      found.set(key, group);
      group.from.push(i);
      group.tri.push(hit.tri);
      group.numbers.push([...place.point(transformPoint(other.back, from)), ...step(p.step.bx[i] ?? 0, p.step.cx[i] ?? 0), ...step(p.step.by[i] ?? 0, p.step.cy[i] ?? 0)]);
    }
    return [...found.values()].flatMap(({ of, slot, from, tri, numbers }) => {
      const other = this.all[of];
      if (!other) return [];
      const [b, c, bx, cx, by, cy] = [0, 1, 2, 3, 4, 5].map((k) => filled(from.length, 0).map((_, i) => numbers[i]?.[k] ?? 0));
      if (!b || !c || !bx || !cx || !by || !cy) return [];
      return [{ material: other.slots[slot] ?? this.bare, from: Int32Array.from(from), points: new Points(other.surface, Int32Array.from(tri), b, c, { bx, cx, by, cy }) }];
    });
  }
}

/** For a triangle and a way through it: how much of the second and the third corner a point, or a move, comes to when it goes that way onto the triangle's plane */
function solver({ surface: { me, corners } }: { surface: Surface }, tri: number, way: Vec3): { point: (p: Vec3) => [number, number]; way: (v: Vec3) => [number, number] } {
  const [a = [0, 0, 0], b = [0, 0, 0], c = [0, 0, 0]] = [0, 1, 2].map((k) => me.vert(at(me.loopVert, at(corners, tri * 3 + k))));
  const [e1, e2] = [sub(b, a), sub(c, a)];
  const [m1, m2] = [cross(e2, way), cross(way, e1)];
  const det = dot(e1, m1);
  // Along the triangle itself nothing can be told
  const flat = Math.abs(det) < 1e-12 * length(e1) * length(e2) * length(way);
  const go = (v: Vec3): [number, number] => (flat || !det ? [0, 0] : [dot(v, m1) / det, dot(v, m2) / det]);
  return { point: (p) => go(sub(p, a)), way: go };
}
