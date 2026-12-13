// Ray traversal on the CPU, behind two functions: the nearest hit, and whether anything is in the way.
// gpu/shader.ts holds the same steps in WGSL.
import { MAX_DEPTH, NODE_WORDS } from '../bvh.ts';
import { asWords, INSTANCE_WORDS, materialAt, readTables, TRIANGLE_WORDS, type PreparedScene, type Tables } from '../prepare.ts';
import { baseColorAt } from '../texture.ts';
import { at, type Vec3 } from '../vec.ts';

export const NONE = 0xffffffff;

export interface Hit {
  t: number;
  /** Barycentric weights of the second and third corners */
  u: number;
  v: number;
  instance: number;
  triangle: number;
}

/** 1 / x, finite where x is 0 */
const inverse = (x: number): number => (Math.abs(x) > 1e-30 ? 1 / x : 1e30);

export class Tracer {
  private readonly nodeFloats: Float32Array;
  private readonly nodeWords: Uint32Array;
  private readonly tableFloats: Float32Array;
  private readonly tableWords: Uint32Array;
  private readonly instances: number;
  private readonly triangles: Float32Array;
  private readonly epsilon: number;
  private readonly scene: PreparedScene;
  private readonly tables: Tables;
  private readonly triangleWords: Uint32Array;

  constructor(scene: PreparedScene) {
    this.scene = scene;
    this.triangleWords = asWords(scene.triangles);
    this.nodeFloats = new Float32Array(scene.nodes);
    this.nodeWords = new Uint32Array(scene.nodes);
    const tables = readTables(scene.tables);
    this.tables = tables;
    this.tableFloats = tables.floats;
    this.tableWords = tables.words;
    this.instances = tables.instances;
    this.triangles = scene.triangles;
    this.epsilon = tables.epsilon;
  }

  /** The nearest hit before tMax, not counting the triangle the ray starts on (skipInstance, skipTriangle) */
  closest(origin: Vec3, direction: Vec3, tMax: number, skipInstance: number, skipTriangle: number): Hit | null {
    const hit: Hit = { t: tMax, u: 0, v: 0, instance: NONE, triangle: NONE };
    this.traverse(origin, direction, hit, skipInstance, skipTriangle, false);
    return hit.instance === NONE ? null : hit;
  }

  /** Whether anything lies before tMax */
  occluded(origin: Vec3, direction: Vec3, tMax: number, skipInstance: number, skipTriangle: number): boolean {
    const hit: Hit = { t: tMax, u: 0, v: 0, instance: NONE, triangle: NONE };
    this.traverse(origin, direction, hit, skipInstance, skipTriangle, true);
    return hit.instance !== NONE;
  }

  /** Where the ray enters the node's box, or Infinity when it misses it or enters past tBest */
  private enter(node: number, ox: number, oy: number, oz: number, ix: number, iy: number, iz: number, tBest: number): number {
    const f = this.nodeFloats;
    const b = node * NODE_WORDS;
    const x1 = (at(f, b) - ox) * ix;
    const x2 = (at(f, b + 4) - ox) * ix;
    const y1 = (at(f, b + 1) - oy) * iy;
    const y2 = (at(f, b + 5) - oy) * iy;
    const z1 = (at(f, b + 2) - oz) * iz;
    const z2 = (at(f, b + 6) - oz) * iz;
    const near = Math.max(Math.min(x1, x2), Math.min(y1, y2), Math.min(z1, z2));
    const far = Math.min(Math.max(x1, x2), Math.max(y1, y2), Math.max(z1, z2)) * 1.0000003;
    return far >= Math.max(near, 0) && near < tBest ? near : Infinity;
  }

  private traverse(o: Vec3, d: Vec3, hit: Hit, skipInstance: number, skipTriangle: number, any: boolean): void {
    const stack = new Uint32Array(MAX_DEPTH);
    const ix = inverse(d[0]);
    const iy = inverse(d[1]);
    const iz = inverse(d[2]);
    let top = 0;
    let node = 0;
    for (;;) {
      const count = at(this.nodeWords, node * NODE_WORDS + 7);
      const link = at(this.nodeWords, node * NODE_WORDS + 3);
      if (count > 0) {
        for (let instance = link; instance < link + count; instance++) {
          this.traverseMesh(instance, o, d, hit, instance === skipInstance ? skipTriangle : NONE, any);
          if (any && hit.instance !== NONE) return;
        }
      } else {
        let near = link;
        let far = link + 1;
        let tNear = this.enter(near, o[0], o[1], o[2], ix, iy, iz, hit.t);
        let tFar = this.enter(far, o[0], o[1], o[2], ix, iy, iz, hit.t);
        if (tFar < tNear) {
          [near, far] = [far, near];
          [tNear, tFar] = [tFar, tNear];
        }
        if (tNear !== Infinity) {
          node = near;
          if (tFar !== Infinity) stack[top++] = far;
          continue;
        }
      }
      if (top === 0) return;
      node = at(stack, --top);
    }
  }

  private traverseMesh(instance: number, o: Vec3, d: Vec3, hit: Hit, skipTriangle: number, any: boolean): void {
    const m = this.tableFloats;
    const b = this.instances + instance * INSTANCE_WORDS;
    // The ray in the mesh's space; the direction keeps its length there, so t means the same in both spaces
    const ox = at(m, b) * o[0] + at(m, b + 1) * o[1] + at(m, b + 2) * o[2] + at(m, b + 3);
    const oy = at(m, b + 4) * o[0] + at(m, b + 5) * o[1] + at(m, b + 6) * o[2] + at(m, b + 7);
    const oz = at(m, b + 8) * o[0] + at(m, b + 9) * o[1] + at(m, b + 10) * o[2] + at(m, b + 11);
    const dx = at(m, b) * d[0] + at(m, b + 1) * d[1] + at(m, b + 2) * d[2];
    const dy = at(m, b + 4) * d[0] + at(m, b + 5) * d[1] + at(m, b + 6) * d[2];
    const dz = at(m, b + 8) * d[0] + at(m, b + 9) * d[1] + at(m, b + 10) * d[2];
    const ix = inverse(dx);
    const iy = inverse(dy);
    const iz = inverse(dz);
    const tri = this.triangles;
    const stack = new Uint32Array(MAX_DEPTH);
    let top = 0;
    let node = at(this.tableWords, b + 24);
    for (;;) {
      const count = at(this.nodeWords, node * NODE_WORDS + 7);
      const link = at(this.nodeWords, node * NODE_WORDS + 3);
      if (count > 0) {
        for (let triangle = link; triangle < link + count; triangle++) {
          if (triangle === skipTriangle) continue;
          // Möller–Trumbore
          const p = triangle * TRIANGLE_WORDS;
          const ax = at(tri, p);
          const ay = at(tri, p + 1);
          const az = at(tri, p + 2);
          const e1x = at(tri, p + 4) - ax;
          const e1y = at(tri, p + 5) - ay;
          const e1z = at(tri, p + 6) - az;
          const e2x = at(tri, p + 8) - ax;
          const e2y = at(tri, p + 9) - ay;
          const e2z = at(tri, p + 10) - az;
          const px = dy * e2z - dz * e2y;
          const py = dz * e2x - dx * e2z;
          const pz = dx * e2y - dy * e2x;
          const det = e1x * px + e1y * py + e1z * pz;
          if (det === 0) continue;
          const inv = 1 / det;
          const sx = ox - ax;
          const sy = oy - ay;
          const sz = oz - az;
          const u = (sx * px + sy * py + sz * pz) * inv;
          if (!(u >= 0 && u <= 1)) continue;
          const qx = sy * e1z - sz * e1y;
          const qy = sz * e1x - sx * e1z;
          const qz = sx * e1y - sy * e1x;
          const v = (dx * qx + dy * qy + dz * qz) * inv;
          if (!(v >= 0 && u + v <= 1)) continue;
          const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
          if (!(t > this.epsilon && t < hit.t)) continue;
          // Where the material's alpha is below its cutoff the surface is not there
          const material = materialAt(this.tables, this.triangleWords, b, triangle);
          const cutoff = at(m, material + 9);
          if (cutoff > 0 && baseColorAt(this.scene, this.tables, material, triangle, u, v)[3] < cutoff) continue;
          hit.t = t;
          hit.u = u;
          hit.v = v;
          hit.instance = instance;
          hit.triangle = triangle;
          if (any) return;
        }
      } else {
        let near = link;
        let far = link + 1;
        let tNear = this.enter(near, ox, oy, oz, ix, iy, iz, hit.t);
        let tFar = this.enter(far, ox, oy, oz, ix, iy, iz, hit.t);
        if (tFar < tNear) {
          [near, far] = [far, near];
          [tNear, tFar] = [tFar, tNear];
        }
        if (tNear !== Infinity) {
          node = near;
          if (tFar !== Infinity) stack[top++] = far;
          continue;
        }
      }
      if (top === 0) return;
      node = at(stack, --top);
    }
  }
}
