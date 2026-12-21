// UV Smart Project, our own: the selected faces split into islands that each face one way, each island laid flat
// along its own direction at the mesh's true scale, turned to its smallest bounding box and packed tight in the unit
// square. The layout is not Blender's: it aims at low stretch, few islands and little empty space.
import { at, cross, dot, normalize, type Vec3 } from './math';
import type { MeshData } from './mesh';

export interface SmartProjectOptions {
  /** Faces whose normals part by more than this (radians) do not share an island */
  angleLimit: number;
  /** Space around each island, as a fraction of the square */
  margin: number;
}

function item<T>(a: readonly T[], i: number): T {
  const v = a[i];
  if (v === undefined) throw new RangeError(`index ${i} of ${a.length}`);
  return v;
}

interface Island {
  faces: number[];
  /** Two numbers per corner of each face, in the order of faces */
  uv: number[];
  w: number;
  h: number;
}

export function smartProject(me: MeshData, o: SmartProjectOptions): void {
  const faces = Array.from({ length: me.faceCount }, (_, f) => f).filter((f) => !me.select || me.select.face[f]);
  if (!faces.length) return;
  if (!me.uvLayers.length) me.uvLayers.push({ name: 'UVMap', uv: Array.from({ length: me.loopCount * 2 }, () => 0) });
  const layer = me.uvLayers[me.activeUv] ?? me.uvLayers[0];
  if (!layer) return;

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
  const cosEdge = Math.cos(o.angleLimit);
  const cosCone = Math.cos(o.angleLimit / 2);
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

  const islands = groups.map((g) => flatten(me, g.faces, g.dir));
  const scale = pack(islands, o.margin);
  for (const isl of islands) {
    let k = 0;
    for (const f of isl.faces) {
      const s = at(me.loopStart, f);
      for (let l = s; l < s + at(me.loopTotal, f); l++) {
        layer.uv[l * 2] = at(isl.uv, k++) * scale;
        layer.uv[l * 2 + 1] = at(isl.uv, k++) * scale;
      }
    }
  }
}

function newell(me: MeshData, f: number): Vec3 {
  const vs = me.faceVerts(f).map((v) => me.vert(v));
  const n: Vec3 = [0, 0, 0];
  vs.forEach((a, i) => {
    const b = item(vs, (i + 1) % vs.length);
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

/** The island's corners projected along its direction, turned to the smallest bounding box and moved to the origin */
function flatten(me: MeshData, faces: number[], dir: Vec3): Island {
  const ref: Vec3 = Math.abs(dir[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
  const u = normalize(cross(ref, dir));
  const v = cross(dir, u);
  const pts: [number, number][] = [];
  for (const f of faces) for (const vi of me.faceVerts(f)) {
    const p = me.vert(vi);
    pts.push([dot(p, u), dot(p, v)]);
  }
  const hull = convexHull(pts);
  let best = { a: 0, area: Infinity };
  for (let i = 0; i < hull.length; i++) {
    const p = item(hull, i);
    const q = item(hull, (i + 1) % hull.length);
    const a = -Math.atan2(q[1] - p[1], q[0] - p[0]);
    const b = bounds(hull, a);
    const ar = (b.x1 - b.x0) * (b.y1 - b.y0);
    if (ar < best.area - 1e-12) best = { a, area: ar };
  }
  let b = bounds(pts, best.a);
  // Wider than tall, so the shelves of the packer stay low
  let a = best.a;
  if (b.y1 - b.y0 > b.x1 - b.x0) {
    a += Math.PI / 2;
    b = bounds(pts, a);
  }
  const c = Math.cos(a);
  const s = Math.sin(a);
  const uv = pts.flatMap(([x, y]) => [x * c - y * s - b.x0, x * s + y * c - b.y0]);
  return { faces, uv, w: b.x1 - b.x0, h: b.y1 - b.y0 };
}

function bounds(pts: [number, number][], a: number): { x0: number; x1: number; y0: number; y1: number } {
  const c = Math.cos(a);
  const s = Math.sin(a);
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const [x, y] of pts) {
    const rx = x * c - y * s;
    const ry = x * s + y * c;
    x0 = Math.min(x0, rx);
    x1 = Math.max(x1, rx);
    y0 = Math.min(y0, ry);
    y1 = Math.max(y1, ry);
  }
  return { x0, x1, y0, y1 };
}

function convexHull(pts: [number, number][]): [number, number][] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const turn = (o: [number, number], a: [number, number], b: [number, number]): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: [number, number][]): [number, number][] => {
    const h: [number, number][] = [];
    for (const q of list) {
      while (h.length >= 2 && turn(item(h, h.length - 2), item(h, h.length - 1), q) <= 0) h.pop();
      h.push(q);
    }
    h.pop();
    return h;
  };
  return [...half(p), ...half([...p].reverse())];
}

/**
 * Places the islands on shelves, tallest first, trying several shelf widths and keeping the one whose square is
 * smallest. Moves each island's corners in place; gives the factor that fits the whole layout in the unit square.
 */
function pack(islands: Island[], margin: number): number {
  const order = [...islands].sort((a, b) => b.h - a.h || b.w - a.w);
  const total = islands.reduce((t, i) => t + i.w * i.h, 0);
  const widest = Math.max(...islands.map((i) => i.w));
  // The margin is a fraction of the final square, which is about the square root of the area in use
  const pad = margin * Math.sqrt(total) * 1.2;
  let best: { side: number; at: [number, number][] } = { side: Infinity, at: [] };
  for (let k = 0; k <= 24; k++) {
    const width = Math.max(widest + 2 * pad, Math.sqrt(total) * (0.8 + k * 0.05));
    const at_: [number, number][] = [];
    let x = 0;
    let y = 0;
    let row = 0;
    let used = 0;
    for (const i of order) {
      const w = i.w + 2 * pad;
      if (x > 0 && x + w > width) {
        y += row;
        x = 0;
        row = 0;
      }
      at_.push([x + pad, y + pad]);
      x += w;
      used = Math.max(used, x);
      row = Math.max(row, i.h + 2 * pad);
    }
    const side = Math.max(used, y + row);
    if (side < best.side) best = { side, at: at_ };
  }
  order.forEach((isl, n) => {
    const [ox, oy] = item(best.at, n);
    for (let k = 0; k < isl.uv.length; k += 2) {
      isl.uv[k] = at(isl.uv, k) + ox;
      isl.uv[k + 1] = at(isl.uv, k + 1) + oy;
    }
  });
  return best.side > 0 ? 1 / best.side : 1;
}
