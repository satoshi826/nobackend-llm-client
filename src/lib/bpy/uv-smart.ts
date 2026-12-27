// UV Smart Project, our own: the selected faces split into islands that each face one way, each island laid flat
// along its own direction at the mesh's true scale, turned to its smallest bounding box and packed tight in the unit
// square. The layout is not Blender's: it aims at low stretch, few islands and little empty space.
import { at, cross, dot, normalize, type Vec3 } from './math';
import type { MeshData } from './mesh';
import { layOut, type FlatIsland } from './uv-pack';

export interface SmartProjectOptions {
  /** Faces whose normals part by more than this (radians) do not share an island */
  angleLimit: number;
  /** Space around each island, as a fraction of the square */
  margin: number;
}

export function smartProject(me: MeshData, o: SmartProjectOptions): void {
  const faces = Array.from({ length: me.faceCount }, (_, f) => f).filter((f) => !me.select || me.select.face[f]);
  if (!faces.length) return;
  layOut(me, patches(me, faces, o.angleLimit), o.margin);
}

/** Faces split into patches that each face one way, laid flat along it */
export function patches(me: MeshData, faces: number[], angleLimit: number): FlatIsland[] {
  const normal = new Map<number, Vec3>();
  const area = new Map<number, number>();
  for (const f of faces) {
    const n = newell(me, f);
    const len = Math.hypot(...n);
    normal.set(f, len > 0 ? [n[0] / len, n[1] / len, n[2] / len] : [0, 0, 1]);
    area.set(f, len / 2);
  }
  const neighbours = faceNeighbours(me, new Set(faces));

  // Grow islands from the largest faces: a face joins when it shares an edge with the island, its normal is within
  // the limit of that neighbour's and within half the limit of the seed's, so a curved surface is cut into patches
  // that flatten with little stretch; each is laid flat along its area-weighted mean normal
  const cosEdge = Math.cos(angleLimit);
  const cosCone = Math.cos(angleLimit / 2);
  const owner = new Map<number, number>();
  const groups: { faces: number[]; dir: Vec3 }[] = [];
  for (const seed of [...faces].sort((a, b) => (area.get(b) ?? 0) - (area.get(a) ?? 0))) {
    if (owner.has(seed)) continue;
    const sn = normal.get(seed) ?? [0, 0, 1];
    const sum: Vec3 = [sn[0] * (area.get(seed) ?? 0), sn[1] * (area.get(seed) ?? 0), sn[2] * (area.get(seed) ?? 0)];
    const g = { faces: [seed], dir: sn };
    owner.set(seed, groups.length);
    for (let i = 0; i < g.faces.length; i++) {
      const f = at(g.faces, i);
      const fn = normal.get(f) ?? sn;
      for (const nb of neighbours.get(f) ?? []) {
        if (owner.has(nb)) continue;
        const nn = normal.get(nb) ?? sn;
        if (dot(fn, nn) < cosEdge || dot(sn, nn) < cosCone) continue;
        owner.set(nb, groups.length);
        g.faces.push(nb);
        const a = area.get(nb) ?? 0;
        sum[0] += nn[0] * a;
        sum[1] += nn[1] * a;
        sum[2] += nn[2] * a;
        if (Math.hypot(...sum) > 0) g.dir = normalize(sum);
      }
    }
    groups.push(g);
  }

  return groups.map((g) => ({ faces: g.faces, corners: projected(me, g.faces, g.dir) }));
}

/** A face's normal, as long as twice its area */
export function newell(me: MeshData, f: number): Vec3 {
  const vs = me.facePoints(f);
  const n: Vec3 = [0, 0, 0];
  vs.forEach((a, i) => {
    const b = vs[(i + 1) % vs.length] ?? a;
    n[0] += (a[1] - b[1]) * (a[2] + b[2]);
    n[1] += (a[2] - b[2]) * (a[0] + b[0]);
    n[2] += (a[0] - b[0]) * (a[1] + b[1]);
  });
  return n;
}

/** The faces of the set that share an edge with each face of it */
function faceNeighbours(me: MeshData, set: Set<number>): Map<number, number[]> {
  const byEdge = new Map<string, number[]>();
  for (const f of set) {
    const vs = me.faceVerts(f);
    vs.forEach((a, i) => {
      const b = at(vs, (i + 1) % vs.length);
      const k = a < b ? `${a},${b}` : `${b},${a}`;
      const l = byEdge.get(k);
      if (l) l.push(f);
      else byEdge.set(k, [f]);
    });
  }
  const out = new Map<number, number[]>();
  for (const fs of byEdge.values()) {
    const [a, b] = fs;
    if (fs.length !== 2 || a === undefined || b === undefined) continue;
    out.set(a, [...(out.get(a) ?? []), b]);
    out.set(b, [...(out.get(b) ?? []), a]);
  }
  return out;
}

/** The faces' corners seen along a direction */
export function projected(me: MeshData, faces: number[], dir: Vec3): [number, number][] {
  const ref: Vec3 = Math.abs(dir[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
  const u = normalize(cross(ref, dir));
  const v = cross(dir, u);
  return faces.flatMap((f) => me.faceVerts(f)).map((vi) => {
    const p = me.vert(vi);
    return [dot(p, u), dot(p, v)];
  });
}
