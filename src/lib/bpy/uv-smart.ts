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
  /** The number of corners of each face */
  sizes: number[];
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
  // The tighter of two layouts: shelves of bounding boxes (best for boxy islands) and islands placed by their shape
  // on a grid (best for curved bands and rings)
  const shelf = packShelves(islands, o.margin);
  const shaped = packShapes(islands, o.margin);
  const scale = place(islands, shaped && shaped.side < shelf.side ? shaped : shelf);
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
  return { faces, sizes: faces.map((f) => at(me.loopTotal, f)), uv, w: b.x1 - b.x0, h: b.y1 - b.y0 };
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

/** Where each island goes: its corner offset after turning it by rot quarter turns, in the units of its corners */
interface Layout {
  side: number;
  at: { x: number; y: number; rot: number }[];
}

/** Moves each island's corners to its place; gives the factor that fits the layout in the unit square */
function place(islands: Island[], layout: Layout): number {
  islands.forEach((isl, n) => {
    const p = item(layout.at, n);
    const [w, h] = p.rot % 2 ? [isl.h, isl.w] : [isl.w, isl.h];
    for (let k = 0; k < isl.uv.length; k += 2) {
      const [x, y] = turn(at(isl.uv, k), at(isl.uv, k + 1), p.rot, isl.w, isl.h);
      isl.uv[k] = Math.min(Math.max(x, 0), w) + p.x;
      isl.uv[k + 1] = Math.min(Math.max(y, 0), h) + p.y;
    }
  });
  return layout.side > 0 ? 1 / layout.side : 1;
}

/** A point of a w × h island turned by rot quarter turns, kept in the positive quadrant */
function turn(x: number, y: number, rot: number, w: number, h: number): [number, number] {
  if (rot === 1) return [h - y, x];
  if (rot === 2) return [w - x, h - y];
  if (rot === 3) return [y, w - x];
  return [x, y];
}

/** The margin as a length: a fraction of the final square, which is about the square root of the area in use */
const padOf = (islands: Island[], margin: number): number => margin * Math.sqrt(islands.reduce((t, i) => t + i.w * i.h, 0)) * 1.2;

/** Shelves, tallest first, trying several shelf widths and keeping the one whose square is smallest */
function packShelves(islands: Island[], margin: number): Layout {
  const order = islands.map((_, n) => n).sort((a, b) => item(islands, b).h - item(islands, a).h || item(islands, b).w - item(islands, a).w);
  const total = islands.reduce((t, i) => t + i.w * i.h, 0);
  const widest = Math.max(...islands.map((i) => i.w));
  const pad = padOf(islands, margin);
  let best: Layout = { side: Infinity, at: [] };
  for (let k = 0; k <= 24; k++) {
    const width = Math.max(widest + 2 * pad, Math.sqrt(total) * (0.8 + k * 0.05));
    const spots: Layout['at'] = [];
    let x = 0;
    let y = 0;
    let row = 0;
    let used = 0;
    for (const n of order) {
      const i = item(islands, n);
      const w = i.w + 2 * pad;
      if (x > 0 && x + w > width) {
        y += row;
        x = 0;
        row = 0;
      }
      spots[n] = { x: x + pad, y: y + pad, rot: 0 };
      x += w;
      used = Math.max(used, x);
      row = Math.max(row, i.h + 2 * pad);
    }
    const side = Math.max(used, y + row);
    if (side < best.side) best = { side, at: spots };
  }
  return best;
}

/** An island drawn on the grid: the cells its faces touch, grown by the margin */
interface Mask {
  w: number;
  h: number;
  cells: Uint8Array;
}

/**
 * Islands placed by their shape: each is drawn on a grid in its four quarter turns, and placed, largest first, where
 * it fits nearest the corner of the smallest square. Undefined when there are too many islands for the grid to pay.
 */
function packShapes(islands: Island[], margin: number): Layout | undefined {
  if (islands.length < 2 || islands.length > 400) return undefined;
  const area = islands.reduce((t, i) => t + trueArea(i), 0);
  if (!(area > 0)) return undefined;
  // About a dozen cells across an island of average size, and at most 200 across the whole
  const cell = Math.sqrt(area) / Math.min(200, 30 * Math.sqrt(islands.length));
  const pad = Math.ceil(padOf(islands, margin) / cell);
  const masks = islands.map((isl) => [0, 1, 2, 3].map((rot) => draw(isl, rot, cell, pad)));
  const order = islands.map((_, n) => n).sort((a, b) => trueArea(item(islands, b)) - trueArea(item(islands, a)));
  const filled = masks.reduce((t, m) => t + count(item(m, 0)), 0);
  let side = Math.max(Math.ceil(Math.sqrt(filled)), ...masks.map((m) => Math.min(item(m, 0).w, item(m, 0).h)));
  for (let attempt = 0; attempt < 40; attempt++, side = Math.ceil(side * 1.05) + 1) {
    const grid = new Uint8Array(side * side);
    const spots: Layout['at'] = [];
    let used = 0;
    let ok = true;
    for (const n of order) {
      let best: { x: number; y: number; rot: number; score: number } | undefined;
      for (let rot = 0; rot < 4; rot++) {
        const m = item(item(masks, n), rot);
        const spot = firstFit(grid, side, m);
        if (!spot) continue;
        const score = Math.max(used, spot.x + m.w, spot.y + m.h) * side + spot.y + spot.x / side;
        if (!best || score < best.score) best = { ...spot, rot, score };
      }
      if (!best) {
        ok = false;
        break;
      }
      const m = item(item(masks, n), best.rot);
      stamp(grid, side, m, best.x, best.y);
      used = Math.max(used, best.x + m.w, best.y + m.h);
      spots[n] = { x: (best.x + pad) * cell, y: (best.y + pad) * cell, rot: best.rot };
    }
    if (ok) return { side: used * cell, at: spots };
  }
  return undefined;
}

function trueArea(isl: Island): number {
  let a = 0;
  let k = 0;
  for (const n of isl.sizes) {
    for (let i = 1; i < n - 1; i++) {
      const [x0, y0, x1, y1, x2, y2] = [at(isl.uv, k), at(isl.uv, k + 1), at(isl.uv, k + i * 2), at(isl.uv, k + i * 2 + 1), at(isl.uv, k + i * 2 + 2), at(isl.uv, k + i * 2 + 3)];
      a += Math.abs((x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)) / 2;
    }
    k += n * 2;
  }
  return a;
}

const count = (m: Mask): number => m.cells.reduce((t, c) => t + c, 0);

/** The island turned by rot, drawn with cell-sized squares: every cell a face covers or touches, grown by the margin */
function draw(isl: Island, rot: number, cell: number, pad: number): Mask {
  const [iw, ih] = rot % 2 ? [isl.h, isl.w] : [isl.w, isl.h];
  const grow = pad;
  const w = Math.ceil(iw / cell) + 1 + 2 * grow;
  const h = Math.ceil(ih / cell) + 1 + 2 * grow;
  const core = new Uint8Array(w * h);
  let k = 0;
  for (const n of isl.sizes) {
    const pts: [number, number][] = [];
    for (let i = 0; i < n; i++, k += 2) {
      const [x, y] = turn(at(isl.uv, k), at(isl.uv, k + 1), rot, isl.w, isl.h);
      pts.push([x / cell + grow, y / cell + grow]);
    }
    for (let i = 1; i < n - 1; i++) fill(core, w, h, item(pts, 0), item(pts, i), item(pts, i + 1));
  }
  if (!grow) return { w, h, cells: core };
  // Grow by the margin
  const cells = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!core[y * w + x]) continue;
    for (let dy = -grow; dy <= grow; dy++) for (let dx = -grow; dx <= grow; dx++) {
      const X = x + dx;
      const Y = y + dy;
      if (X >= 0 && Y >= 0 && X < w && Y < h) cells[Y * w + X] = 1;
    }
  }
  return { w, h, cells };
}

/** Marks every cell the triangle covers or touches: those its edges pass through and those whose centre it holds */
function fill(cells: Uint8Array, w: number, h: number, a: [number, number], b: [number, number], c: [number, number]): void {
  const mark = (x: number, y: number): void => {
    cells[Math.min(h - 1, Math.max(0, Math.floor(y))) * w + Math.min(w - 1, Math.max(0, Math.floor(x)))] = 1;
  };
  for (const [p, q] of [[a, b], [b, c], [c, a]] as const) {
    const steps = Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) * 4) + 1;
    for (let i = 0; i <= steps; i++) mark(p[0] + ((q[0] - p[0]) * i) / steps, p[1] + ((q[1] - p[1]) * i) / steps);
  }
  const side = (p: [number, number], q: [number, number], x: number, y: number): number => (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]);
  const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])));
  const x1 = Math.min(w - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
  const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])));
  const y1 = Math.min(h - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const d1 = side(a, b, x + 0.5, y + 0.5);
    const d2 = side(b, c, x + 0.5, y + 0.5);
    const d3 = side(c, a, x + 0.5, y + 0.5);
    if ((d1 >= 0 && d2 >= 0 && d3 >= 0) || (d1 <= 0 && d2 <= 0 && d3 <= 0)) cells[y * w + x] = 1;
  }
}

/** The first place, row by row from the corner, where the mask meets no taken cell */
function firstFit(grid: Uint8Array, side: number, m: Mask): { x: number; y: number } | undefined {
  for (let y = 0; y + m.h <= side; y++) for (let x = 0; x + m.w <= side; x++) if (fits(grid, side, m, x, y)) return { x, y };
  return undefined;
}

function fits(grid: Uint8Array, side: number, m: Mask, ox: number, oy: number): boolean {
  for (let y = 0; y < m.h; y++) {
    const row = (oy + y) * side + ox;
    for (let x = 0; x < m.w; x++) if (m.cells[y * m.w + x] && grid[row + x]) return false;
  }
  return true;
}

function stamp(grid: Uint8Array, side: number, m: Mask, ox: number, oy: number): void {
  for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) if (m.cells[y * m.w + x]) grid[(oy + y) * side + ox + x] = 1;
}
