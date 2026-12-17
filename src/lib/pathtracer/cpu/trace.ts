// Ray traversal on the CPU, behind two functions: the nearest hit, and whether anything is in the way.
// gpu/wgsl/traverse.ts holds the same steps in WGSL.
import { leafItems, MAX_DEPTH, NODE_WORDS } from '../bvh.ts';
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

/**
 * On which side of the line from p to q the origin lies, seen along the ray: the same number with the other sign for
 * the line from q to p, to the last bit (the two points are put in one order before anything is multiplied)
 */
function side(px: number, py: number, qx: number, qy: number): number {
  return px > qx || (px === qx && py > qy) ? -(qx * py - qy * px) : px * qy - py * qx;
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
        for (const instance of leafItems(link, count)) {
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
    // Two directions across the ray, for the triangles' test: each has a 1 and a 0, and what makes it lie across the
    // ray on the axis the ray runs along most. With the ray they turn the way x, y, z do.
    let across: Vec3 = [1, 0, -dx / dz];
    let up: Vec3 = [0, 1, -dy / dz];
    let most = dz;
    if (Math.abs(dx) >= Math.abs(dy) && Math.abs(dx) >= Math.abs(dz)) {
      across = [-dy / dx, 1, 0];
      up = [-dz / dx, 0, 1];
      most = dx;
    } else if (Math.abs(dy) >= Math.abs(dz)) {
      across = [0, -dz / dy, 1];
      up = [1, -dx / dy, 0];
      most = dy;
    }
    if (most < 0) [across, up] = [up, across];
    const dd = dx * dx + dy * dy + dz * dz;
    const lx = dx / dd;
    const ly = dy / dd;
    const lz = dz / dd;
    const tri = this.triangles;
    const stack = new Uint32Array(MAX_DEPTH);
    let top = 0;
    let node = at(this.tableWords, b + 24);
    for (;;) {
      const count = at(this.nodeWords, node * NODE_WORDS + 7);
      const link = at(this.nodeWords, node * NODE_WORDS + 3);
      if (count > 0) {
        for (const triangle of leafItems(link, count)) {
          if (triangle === skipTriangle) continue;
          // The corners seen along the ray, and on which side of each edge the ray passes (Woop et al. 2013). An
          // edge's number is made from its two corners alone, so the two triangles that share an edge get the same
          // number with the other sign: no ray passes between them.
          const p = triangle * TRIANGLE_WORDS;
          const ax = at(tri, p) - ox;
          const ay = at(tri, p + 1) - oy;
          const az = at(tri, p + 2) - oz;
          const bx = at(tri, p + 4) - ox;
          const by = at(tri, p + 5) - oy;
          const bz = at(tri, p + 6) - oz;
          const cx = at(tri, p + 8) - ox;
          const cy = at(tri, p + 9) - oy;
          const cz = at(tri, p + 10) - oz;
          const a2x = across[0] * ax + across[1] * ay + across[2] * az;
          const a2y = up[0] * ax + up[1] * ay + up[2] * az;
          const b2x = across[0] * bx + across[1] * by + across[2] * bz;
          const b2y = up[0] * bx + up[1] * by + up[2] * bz;
          const c2x = across[0] * cx + across[1] * cy + across[2] * cz;
          const c2y = up[0] * cx + up[1] * cy + up[2] * cz;
          const wa = side(c2x, c2y, b2x, b2y);
          const wb = side(a2x, a2y, c2x, c2y);
          const wc = side(b2x, b2y, a2x, a2y);
          if (Math.min(wa, wb, wc) < 0 && Math.max(wa, wb, wc) > 0) continue;
          const det = wa + wb + wc;
          if (det === 0) continue;
          const inv = 1 / det;
          const t = (wa * (lx * ax + ly * ay + lz * az) + wb * (lx * bx + ly * by + lz * bz) + wc * (lx * cx + ly * cy + lz * cz)) * inv;
          if (!(t > this.epsilon && t < hit.t)) continue;
          const u = wb * inv;
          const v = wc * inv;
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
