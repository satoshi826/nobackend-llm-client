// Blender's primitives (bmesh.ops.create_* and the mesh.primitive_*_add operators): the same vertices, faces, corner
// order, edges and UVs as Blender 5.3 makes them, built into a BMesh through a matrix
import { transformPoint, type Mat4, type Vec3 } from './math';
import { BMesh, BMVert, type BMFace } from './bmesh';
import { MeshData } from './mesh';

const UV = 'UVMap';

function ensureUv(bm: BMesh): void {
  if (!bm.uvLayers.includes(UV)) {
    bm.uvLayers.push(UV);
    for (const f of bm.faces.all) f.uv.set(UV, Array.from({ length: f.verts.length * 2 }, () => 0));
  }
}
const setUv = (f: BMFace, uv: number[]) => f.uv.set(UV, uv);

function vert(bm: BMesh, m: Mat4, p: Vec3): BMVert {
  return bm.newVert(transformPoint(m, p));
}

const CUBE_FACES = [[0, 1, 3, 2], [2, 3, 7, 6], [6, 7, 5, 4], [4, 5, 1, 0], [2, 6, 4, 0], [7, 3, 1, 5]];
const CUBE_UVS = [
  [0.375, 0, 0.625, 0, 0.625, 0.25, 0.375, 0.25],
  [0.375, 0.25, 0.625, 0.25, 0.625, 0.5, 0.375, 0.5],
  [0.375, 0.5, 0.625, 0.5, 0.625, 0.75, 0.375, 0.75],
  [0.375, 0.75, 0.625, 0.75, 0.625, 1, 0.375, 1],
  [0.125, 0.5, 0.375, 0.5, 0.375, 0.75, 0.125, 0.75],
  [0.625, 0.5, 0.875, 0.5, 0.875, 0.75, 0.625, 0.75]
];

export function createCube(bm: BMesh, m: Mat4, size: number, calcUvs: boolean): BMVert[] {
  const h = size / 2;
  const vs: BMVert[] = [];
  for (const x of [-h, h]) for (const y of [-h, h]) for (const z of [-h, h]) vs.push(vert(bm, m, [x, y, z]));
  if (calcUvs) ensureUv(bm);
  CUBE_FACES.forEach((f, i) => {
    const face = bm.newFace(f.map((k) => vs[k]).filter((v): v is BMVert => !!v), false);
    if (calcUvs) setUv(face, CUBE_UVS[i] ?? []);
  });
  return vs;
}

export function createGrid(bm: BMesh, m: Mat4, xSeg: number, ySeg: number, size: number, calcUvs: boolean): BMVert[] {
  // Blender takes at least one segment each way: the vertex count is segments + 1
  const nx = Math.max(xSeg, 1) + 1;
  const ny = Math.max(ySeg, 1) + 1;
  const vs: BMVert[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) vs.push(vert(bm, m, [size * (-1 + (2 * i) / (nx - 1)), size * (-1 + (2 * j) / (ny - 1)), 0]));
  if (calcUvs) ensureUv(bm);
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const k = j * nx + i;
    const face = bm.newFace([k, k + 1, k + 1 + nx, k + nx].map((x) => vs[x]).filter((v): v is BMVert => !!v), false);
    const u0 = i / (nx - 1), u1 = (i + 1) / (nx - 1), v0 = j / (ny - 1), v1 = (j + 1) / (ny - 1);
    if (calcUvs) setUv(face, [u0, v0, u1, v0, u1, v1, u0, v1]);
  }
  return vs;
}

export type Fill = 'NOTHING' | 'NGON' | 'TRIFAN';

export function createCircle(bm: BMesh, m: Mat4, segments: number, radius: number, fill: Fill, calcUvs: boolean): BMVert[] {
  if (calcUvs && fill !== 'NOTHING') ensureUv(bm);
  const center = fill === 'TRIFAN' ? vert(bm, m, [0, 0, 0]) : undefined;
  const ring: BMVert[] = [];
  const pos = (i: number): Vec3 => {
    const a = (2 * Math.PI * i) / segments;
    return [-radius * Math.sin(a), radius * Math.cos(a), 0];
  };
  const uvOf = (i: number) => {
    const a = (2 * Math.PI * i) / segments;
    return [0.5 - 0.5 * Math.sin(a), 0.5 + 0.5 * Math.cos(a)];
  };
  for (let i = 0; i < segments; i++) {
    const v = vert(bm, m, pos(i));
    const prev = ring[ring.length - 1];
    ring.push(v);
    if (prev) {
      bm.newEdge(v, prev, false);
      if (center) {
        bm.newEdge(v, center, false);
        const f = bm.newFace([center, prev, v], false);
        if (calcUvs) setUv(f, [0.5, 0.5, ...uvOf(i - 1), ...uvOf(i)]);
      }
    }
  }
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first && last && first !== last) {
    bm.newEdge(first, last, false);
    if (center) {
      const f = bm.newFace([center, last, first], false);
      if (calcUvs) setUv(f, [0.5, 0.5, ...uvOf(segments - 1), ...uvOf(0)]);
    } else if (fill === 'NGON') {
      const f = bm.newFace(ring, false);
      if (calcUvs) setUv(f, ring.flatMap((_, i) => uvOf(i)));
    }
  }
  return center ? [center, ...ring] : ring;
}

/**
 * create_cone (and the cylinder and cone operators): rings at the bottom (radius1) and top (radius2); a ring of
 * radius 0 is one vertex. Caps are n-gons or triangle fans. The corner and edge orders are Blender's, which come out
 * of its building the caps as fans and dissolving them
 */
export function createCone(bm: BMesh, m: Mat4, segments: number, r1: number, r2: number, depth: number, fill: Fill, calcUvs: boolean): BMVert[] {
  const n = segments;
  const h = depth / 2;
  const ang = (i: number) => (2 * Math.PI * i) / n;
  const ringPos = (r: number, z: number, i: number): Vec3 => [r * Math.sin(ang(i)), r * Math.cos(ang(i)), z];
  const caps = fill !== 'NOTHING';
  if (calcUvs) ensureUv(bm);
  // The UVs: sides across the top half (all of it without caps), from u = 1 down; caps as circles at the lower left (top) and right (bottom)
  const vLow = caps ? 0.5 : 0;
  const sideUv = (i: number, top: boolean) => [1 - i / n, top ? 1 : vLow];
  const capUv = (cx: number, i: number) => [cx + 0.24 * Math.sin(ang(i)), 0.25 + 0.24 * Math.cos(ang(i))];
  const out: BMVert[] = [];
  const face = (vs: (BMVert | undefined)[], uv: number[]) => {
    const f = bm.newFace(vs.filter((v): v is BMVert => !!v), false);
    if (calcUvs) setUv(f, uv);
    return f;
  };
  const apexTop = r2 === 0;
  const apexBottom = r1 === 0 && !apexTop;
  if (!apexTop && !apexBottom) {
    const c1 = fill === 'TRIFAN' ? vert(bm, m, [0, 0, -h]) : undefined;
    const c2 = fill === 'TRIFAN' ? vert(bm, m, [0, 0, h]) : undefined;
    const b: BMVert[] = [];
    const t: BMVert[] = [];
    for (let i = 0; i < n; i++) {
      b.push(vert(bm, m, ringPos(r1, -h, i)));
      t.push(vert(bm, m, ringPos(r2, h, i)));
    }
    if (c1 && c2) out.push(c1, c2);
    for (let i = 0; i < n; i++) out.push(b[i] ?? b[0] ?? c1 ?? out[0] ?? vert(bm, m, [0, 0, 0]), t[i] ?? t[0] ?? out[0] ?? vert(bm, m, [0, 0, 0]));
    const side = (i: number) => face([b[i], t[i], t[(i + 1) % n], b[(i + 1) % n]], [...sideUv(i, false), ...sideUv(i, true), ...sideUv(i + 1, true), ...sideUv(i + 1, false)]);
    if (fill === 'NGON') {
      // The edges in Blender's order, then the faces: sides, with the top cap after the side n - 2 and the bottom last
      const e = (p: BMVert | undefined, q: BMVert | undefined) => p && q && bm.newEdge(p, q, false);
      e(b[0], b[1]);
      e(t[1], t[0]);
      e(b[0], t[0]);
      e(t[1], b[1]);
      for (let i = 1; i < n - 1; i++) {
        e(b[i], b[i + 1]);
        e(t[i + 1], t[i]);
        e(t[i + 1], b[i + 1]);
      }
      e(b[n - 1], b[0]);
      e(t[0], t[n - 1]);
      const top = [1, 0, ...Array.from({ length: n - 2 }, (_, k) => n - 1 - k)];
      for (let i = 0; i < n; i++) {
        if (i === n - 2) face(top.map((k) => t[k]), top.flatMap((k) => capUv(0.25, k)));
        side(i);
      }
      face(b, b.flatMap((_, k) => capUv(0.75, k)));
    } else {
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        if (c1 && c2) {
          face([c1, b[i], b[j]], [0.75, 0.25, ...capUv(0.75, i), ...capUv(0.75, j)]);
          face([c2, t[j], t[i]], [0.25, 0.25, ...capUv(0.25, j), ...capUv(0.25, i)]);
        }
        side(i);
      }
    }
    return out;
  }
  // A cone: one ring and an apex (Blender welds the collapsed ring into its last vertex)
  const z = apexTop ? -h : h;
  const r = apexTop ? r1 : r2;
  const c = fill === 'TRIFAN' ? vert(bm, m, [0, 0, z]) : undefined;
  const ring: BMVert[] = [];
  for (let i = 0; i < n; i++) ring.push(vert(bm, m, ringPos(r, z, i)));
  const apex = vert(bm, m, [0, 0, -z]);
  out.push(...(c ? [c] : []), ...ring, apex);
  const sideF = (i: number) => {
    const j = (i + 1) % n;
    return apexTop ? face([ring[i], apex, ring[j]], [...capUv(0.25, i), 0.25, 0.25, ...capUv(0.25, j)]) : face([ring[j], apex, ring[i]], [...capUv(0.75, j), 0.75, 0.25, ...capUv(0.75, i)]);
  };
  if (fill === 'NGON') {
    for (let i = 0; i < n; i++) {
      if (i === 0) {
        bm.newEdge(ring[0] ?? apex, ring[1] ?? apex, false);
        bm.newEdge(ring[0] ?? apex, apex, false);
      }
      if (i === n - 2) face(ring, ring.flatMap((_, k) => capUv(apexTop ? 0.75 : 0.25, k)));
      sideF(i);
    }
  } else {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      if (c) face([c, ring[i], ring[j]], [0.75, 0.25, ...capUv(0.75, i), ...capUv(0.75, j)]);
      sideF(i);
    }
  }
  return out;
}

/** create_uvsphere: the poles and rings of each meridian, from the top */
export function createUvSphere(bm: BMesh, m: Mat4, u: number, v: number, radius: number, calcUvs: boolean): BMVert[] {
  const pos = (j: number, r: number): Vec3 => {
    const th = (Math.PI * r) / v;
    const ph = (2 * Math.PI * j) / u;
    return [radius * Math.sin(th) * Math.sin(ph), radius * Math.sin(th) * Math.cos(ph), radius * Math.cos(th)];
  };
  const top = vert(bm, m, [0, 0, radius]);
  const mer: BMVert[][] = [];
  const first: BMVert[] = [];
  for (let r = 1; r < v; r++) first.push(vert(bm, m, pos(0, r)));
  const bottom = vert(bm, m, [0, 0, -radius]);
  mer.push(first);
  for (let j = 1; j < u; j++) {
    const ring: BMVert[] = [];
    for (let r = 1; r < v; r++) ring.push(vert(bm, m, pos(j, r)));
    mer.push(ring);
  }
  if (calcUvs) ensureUv(bm);
  const k = Math.floor((3 * u) / 4);
  for (let j = 0; j < u; j++) {
    const a = (((k - j) % u) + u) % u || u;
    const uL = a / u;
    const uR = (a - 1) / u;
    const L = mer[j] ?? [];
    const R = mer[(j + 1) % u] ?? [];
    const vv = (r: number) => 1 - r / v;
    for (let r = 1; r < v - 1; r++) {
      const f = bm.newFace([L[r], L[r - 1], R[r - 1], R[r]].filter((x): x is BMVert => !!x), false);
      if (calcUvs) setUv(f, [uL, vv(r + 1), uL, vv(r), uR, vv(r), uR, vv(r + 1)]);
    }
    const ft = bm.newFace([L[0], top, R[0]].filter((x): x is BMVert => !!x), false);
    if (calcUvs) setUv(ft, [uL, vv(1), (uL + uR) / 2, 1, uR, vv(1)]);
    const fb = bm.newFace([bottom, L[v - 2], R[v - 2]].filter((x): x is BMVert => !!x), false);
    if (calcUvs) setUv(fb, [(uL + uR) / 2, 0, uL, vv(v - 1), uR, vv(v - 1)]);
  }
  return [top, ...first, bottom, ...mer.slice(1).flat()];
}

const ICO_VERTS: Vec3[] = [
  [0, 0, -1], [0.7236, -0.52572, -0.447215], [-0.276385, -0.85064, -0.447215], [-0.894425, 0, -0.447215], [-0.276385, 0.85064, -0.447215], [0.7236, 0.52572, -0.447215],
  [0.276385, -0.85064, 0.447215], [-0.7236, -0.52572, 0.447215], [-0.7236, 0.52572, 0.447215], [0.276385, 0.85064, 0.447215], [0.894425, 0, 0.447215], [0, 0, 1]
];
const ICO_FACES = [[0, 1, 2], [1, 0, 5], [0, 2, 3], [0, 3, 4], [0, 4, 5], [1, 5, 10], [2, 1, 6], [3, 2, 7], [4, 3, 8], [5, 4, 9], [1, 10, 6], [2, 6, 7], [3, 7, 8], [4, 8, 9], [5, 9, 10], [6, 10, 11], [7, 6, 11], [8, 7, 11], [9, 8, 11], [10, 9, 11]];

/** create_icosphere: an icosahedron, its triangles split in four (subdivisions - 1) times onto the sphere */
export function createIcosphere(bm: BMesh, m: Mat4, subdivisions: number, radius: number): BMVert[] {
  let verts: Vec3[] = ICO_VERTS.map((p) => {
    const l = Math.hypot(...p);
    return [(p[0] / l) * radius, (p[1] / l) * radius, (p[2] / l) * radius];
  });
  let faces = ICO_FACES;
  for (let s = 1; s < subdivisions; s++) {
    const mid = new Map<string, number>();
    const nv = [...verts];
    const midOf = (a: number, b: number) => {
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      const have = mid.get(key);
      if (have !== undefined) return have;
      const p = verts[a] ?? [0, 0, 0];
      const q = verts[b] ?? [0, 0, 0];
      const c: Vec3 = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];
      const l = Math.hypot(...c) || 1;
      nv.push([(c[0] / l) * radius, (c[1] / l) * radius, (c[2] / l) * radius]);
      mid.set(key, nv.length - 1);
      return nv.length - 1;
    };
    const nf: number[][] = [];
    for (const [a = 0, b = 0, c = 0] of faces) {
      const ab = midOf(a, b), bc = midOf(b, c), ca = midOf(c, a);
      nf.push([a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]);
    }
    verts = nv;
    faces = nf;
  }
  const vs = verts.map((p) => vert(bm, m, p));
  for (const f of faces) bm.newFace(f.map((i) => vs[i]).filter((v): v is BMVert => !!v), false);
  return vs;
}

/** The torus operator's mesh (Blender's add_mesh_torus.py), with its UVs */
export function torusMesh(majorR: number, minorR: number, majorSeg: number, minorSeg: number): MeshData {
  const me = new MeshData();
  const faces: number[][] = [];
  const tot = majorSeg * minorSeg;
  let i1 = 0;
  for (let mi = 0; mi < majorSeg; mi++) {
    const a = (mi / majorSeg) * 2 * Math.PI;
    const c = Math.cos(a), s = Math.sin(a);
    for (let ni = 0; ni < minorSeg; ni++) {
      const b = (2 * Math.PI * ni) / minorSeg;
      const x = majorR + Math.cos(b) * minorR;
      const z = Math.sin(b) * minorR;
      me.co.push(Math.fround(c * x), Math.fround(s * x), Math.fround(z));
      let i2: number, i3: number, i4: number;
      if (ni + 1 === minorSeg) {
        i2 = mi * minorSeg;
        i3 = i1 + minorSeg;
        i4 = i2 + minorSeg;
      } else {
        i2 = i1 + 1;
        i3 = i1 + minorSeg;
        i4 = i3 + 1;
      }
      faces.push([i1, i3 % tot, i4 % tot, i2 % tot]);
      i1++;
    }
  }
  me.addFaces(faces);
  me.calcEdges();
  const uv: number[] = Array.from({ length: me.loopCount * 2 }, () => 0);
  const uStep = 1 / majorSeg, vStep = 1 / minorSeg;
  const uInit = 0.5 + (0.5 % uStep), vInit = 0.5 + (0.5 % vStep);
  const uWrap = 1 - uStep / 2, vWrap = 1 - vStep / 2;
  let f = 0;
  let uPrev = uInit, uNext = uPrev + uStep;
  for (let mi = 0; mi < majorSeg; mi++) {
    let vPrev = vInit, vNext = vPrev + vStep;
    for (let ni = 0; ni < minorSeg; ni++) {
      const l = f * 4;
      const set = (k: number, u: number, v: number) => {
        uv[(l + k) * 2] = Math.fround(u);
        uv[(l + k) * 2 + 1] = Math.fround(v);
      };
      set(0, uPrev, vPrev);
      set(1, uNext, vPrev);
      set(3, uPrev, vNext);
      set(2, uNext, vNext);
      vPrev = vNext > vWrap ? vNext - 1 : vNext;
      vNext = vPrev + vStep;
      f++;
    }
    uPrev = uNext > uWrap ? uNext - 1 : uNext;
    uNext = uPrev + uStep;
  }
  me.uvLayers = [{ name: UV, uv }];
  // The operator makes its faces flat
  me.sharpFace = me.sharpFace.map(() => true);
  return me;
}

