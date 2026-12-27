// The triangles of a mesh as the nodes that sample a surface look for them, and values read at a place on one of them
import { f32, type Vec3 } from '../../math';
import { MeshData } from '../../mesh';
import { triangulate } from '../../polyfill';
import { TriTree } from '../../tri-tree';
import { pick, type Vals } from '../field';
import { asVectors, rounded } from '../ops';
import { rowOf, WIDTH, type Row } from '../set';
import { mixedMatrices } from './matrices';

/** The corners of a mesh's triangles, three each, and the face each triangle is from */
export function trianglesOf(me: MeshData): { corners: number[]; faces: number[] } {
  const corners: number[] = [];
  const faces: number[] = [];
  for (let f = 0; f < me.faceCount; f++) {
    const own = triangulate(me, f);
    for (const l of own) corners.push(l);
    for (let i = 0; i < own.length; i += 3) faces.push(f);
  }
  return { corners, faces };
}

/** A tree over triangles given by their vertices, three each. A point or an edge is a triangle without a surface */
export function treeOf(co: Row, verts: ArrayLike<number>): TriTree {
  const n = verts.length / 3;
  const me = new MeshData();
  me.co = co;
  me.loopVert = Int32Array.from(verts);
  me.loopStart = Int32Array.from({ length: n }, (_, i) => i * 3);
  me.loopTotal = new Int32Array(n).fill(3);
  return new TriTree(me);
}

/** Three corners and how much of each a place has; none: there is no such place, and its value is zeros */
export type Blend = { corners: Vec3; parts: Vec3 } | undefined;

/** The same for matrices. A place without a value has zeros, not the matrix that does nothing */
function matricesAt(from: Vals, blends: Blend[]): Row {
  const own = rowOf('MATRIX', blends.length * 3);
  blends.forEach((b, i) => b?.corners.forEach((l, j) => {
    for (let k = 0; k < 16; k++) own[(i * 3 + j) * 16 + k] = pick(from, l, k);
  }));
  const flat = blends.map((b, i): Blend => b && { corners: [i * 3, i * 3 + 1, i * 3 + 2], parts: b.parts });
  const out = mixedMatrices(own, (t, a) => mixedAt({ t, n: blends.length * 3, a }, flat));
  blends.forEach((b, i) => b ?? out.fill(0, i * 16, i * 16 + 16));
  return out;
}

/** The values at places between corners */
export function mixedAt(from: Vals, blends: Blend[]): Row {
  const { t } = from;
  if (t === 'MATRIX') return matricesAt(from, blends);
  // Where there is no such place the fourth number is set, which leaves the rotation zeros
  if (t === 'ROTATION') return asVectors({ t, domain: 'CORNER', a: from.a }, (v) => {
    const out = mixedAt({ t: 'RGBA', n: from.n, a: v.a }, blends);
    blends.forEach((b, i) => (out[i * 4 + 3] = Number(!b)));
    return out;
  });
  const w = WIDTH[t];
  const out = rowOf(t, blends.length);
  blends.forEach((b, i) => {
    if (!b) return;
    for (let k = 0; k < w; k++) {
      const x = f32(b.parts[0] * pick(from, b.corners[0], k) + b.parts[1] * pick(from, b.corners[1], k) + b.parts[2] * pick(from, b.corners[2], k));
      out[i * w + k] = t === 'INT' ? rounded(x) : t === 'BOOLEAN' ? Number(x >= 0.5) : x;
    }
  });
  return out;
}
