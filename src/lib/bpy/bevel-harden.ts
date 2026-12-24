// The Bevel modifier's harden_normals: the faces the mesh had are shaded as if the bevel were not there, and the bevel
// turns from one to the next. Blender's own turn is up to 10 degrees off that of a round edge where a beveled edge runs
// on over a vertex to the next one (the rim of a cylinder with 16 sides; 2 degrees with 64); here it is the round edge's
import type { BevelResult } from './bevel';
import { add, at, dot, f32, normalize, type Vec3 } from './math';
import type { MeshData } from './mesh';

const up: Vec3 = [0, 0, 1];

export function hardenNormals({ mesh, newFaces, strips }: BevelResult): MeshData {
  const isNew = new Set(newFaces);
  // The new faces' borders on the old ones are sharp, unless a flat face is there anyway. Of each new face, the old faces across them
  const across = new Map<number, number[]>();
  mesh.facesByEdge().forEach((fs, e) => {
    const olds = fs.filter((f) => !isNew.has(f));
    if (!olds.length || olds.length === fs.length) return;
    if (!fs.some((f) => mesh.sharpFace[f])) mesh.sharpEdge[e] = true;
    for (const f of fs) if (isNew.has(f)) across.set(f, [...(across.get(f) ?? []), ...olds]);
  });
  const corners = mesh.cornerNormals();
  const faceNormals = mesh.faceNormals();
  // Of each vertex, the normals its old faces have there, and those of the strips over it, each counting the same
  const old = new Map<number, { f: number; n: Vec3 }[]>();
  for (let f = 0; f < mesh.faceCount; f++) if (!isNew.has(f)) mesh.faceVerts(f).forEach((v, i) => {
    const list = old.get(v) ?? [];
    list.push({ f, n: corners[at(mesh.loopStart, f) + i] ?? up });
    old.set(v, list);
  });
  const turn = new Map<number, Vec3>();
  for (const f of strips) for (const v of mesh.faceVerts(f)) turn.set(v, add(turn.get(v) ?? [0, 0, 0], faceNormals[f] ?? up));
  const smooth = mesh.vertexNormals();
  for (const f of newFaces) mesh.faceVerts(f).forEach((v, i) => {
    const here = old.get(v);
    const n = faceNormals[f] ?? up;
    // The normal of the old face across the border, else of the one that turns least from this face
    const own = here?.find((x) => across.get(f)?.includes(x.f)) ?? here?.reduce((a, b) => (dot(b.n, n) > dot(a.n, n) ? b : a));
    corners[at(mesh.loopStart, f) + i] = own?.n ?? normalize(turn.get(v) ?? smooth[v] ?? n);
  });
  mesh.customNormals = corners.flatMap((n) => n.map(f32));
  return mesh;
}
