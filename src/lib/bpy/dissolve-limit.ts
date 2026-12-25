// bmesh.ops.dissolve_limit: nearly flat faces joined across their edges, then the corners left on nearly straight
// lines taken out, each time the one with the smallest angle first. Which of two equal angles goes first shows in the
// result, so the angles are worked out in 32 bits, as Blender's are
import type { BMEdge, BMesh, BMFace, BMVert } from './bmesh';
import { Heap } from './heap';
import { angle32, cross32, dot32, f32, sub32, unit32, type Vec3 } from './math';

export type Delimit = 'NORMAL' | 'MATERIAL' | 'SEAM' | 'SHARP' | 'UV';

type Vec2 = [number, number];
const sub2 = (a: Vec2, b: Vec2): Vec2 => [f32(a[0] - b[0]), f32(a[1] - b[1])];
const cross2 = (a: Vec2, b: Vec2): number => f32(f32(a[0] * b[1]) - f32(a[1] * b[0]));
const QUARTER_TURN = f32(Math.PI / 2);
const TINY = 2 ** -23;

/** Gives the joined faces that are left. A corner goes for a turn of less than 90° at most, whatever the angle */
export function dissolveLimited(bm: BMesh, verts: BMVert[], edges: BMEdge[], angle: number, boundaries: boolean, delimit: Set<Delimit>): BMFace[] {
  const joined = joinFlat(bm, edges, f32(angle), delimit);
  if (boundaries) {
    for (const v of verts) if (v.alive && v.edges.length === 2) takeOut(bm, v);
  } else straighten(bm, verts, Math.min(f32(angle), QUARTER_TURN), delimit);
  return [...joined].filter((f) => f.alive).sort((a, b) => a.slot - b.slot);
}

function joinFlat(bm: BMesh, edges: BMEdge[], limit: number, delimit: Set<Delimit>): Set<BMFace> {
  // The faces along an edge are looked up once, and then followed into what they became
  const became = new Map<BMFace, BMFace>();
  const now = (f: BMFace): BMFace => {
    const next = became.get(f);
    if (!next) return f;
    // Halved each time, for a face can have come from thousands of joins one after the other
    const later = became.get(next);
    if (!later) return next;
    became.set(f, later);
    return now(later);
  };
  const along = new Map(edges.map((e) => [e, bm.facesOfEdge(e)]));
  const facesAt = (e: BMEdge): BMFace[] => [...new Set(along.get(e)?.map(now) ?? bm.facesOfEdge(e))];
  // Joins change this for none of them
  const held = new Set(edges.filter((e) => ends(e, facesAt(e), delimit)));
  const bend = (e: BMEdge): number => {
    const [f, g, more] = facesAt(e);
    if (!f || !g || more || held.has(e) || (delimit.has('UV') && uvApart(bm, e, f, g))) return Infinity;
    const alike = dot32(f.normal, g.normal);
    return !delimit.has('NORMAL') && opposed(e, f, g) ? alike : -alike;
  };
  const rims = new Map<BMFace, BMEdge[]>();
  const rim = (f: BMFace): BMEdge[] => rims.get(f) ?? bm.faceEdges(f);
  const joined = new Set<BMFace>();
  const failed = new Set<BMEdge>();
  // Faces that did not join along one edge do not along the others between them
  const apart = new Map<BMFace, Set<BMFace>>();
  const left = new Heap<BMEdge>();
  for (const e of edges) left.add(e, bend(e));
  for (let top = left.first; top && top.cost < -f32(Math.cos(limit)); top = left.first) {
    const e = top.of;
    const [f, g] = facesAt(e);
    // The newest face comes first
    const pair: [BMFace, BMFace] | undefined = f && g && (e.v1.faces.indexOf(f) > e.v1.faces.indexOf(g) ? [f, g] : [g, f]);
    const made = e.alive && pair && !apart.get(pair[0])?.has(pair[1]) && joinTwo(bm, e, pair, [rim(pair[0]), rim(pair[1])], (x) => pair.every((y) => facesAt(x).includes(y)));
    if (!made) {
      left.update(e, () => Infinity);
      failed.add(e);
      for (const [x, y] of pair ? [pair, [pair[1], pair[0]] as const] : []) apart.set(x, (apart.get(x) ?? new Set()).add(y));
      continue;
    }
    left.delete(e);
    const kept = sole(bm, made.face);
    joined.add(kept);
    rims.set(kept, made.rim);
    // Along a face that lay as the new one does, only what could not be joined can have changed
    const all = kept !== made.face || delimit.has('UV');
    const turned = new Set(pair.filter((x) => all || x.normal.some((c, i) => c !== kept.normal[i])).flatMap(rim));
    for (const x of pair) {
      became.set(x, kept);
      rims.delete(x);
    }
    if (turned.size || failed.size) for (const x of made.rim) if (turned.has(x) || failed.delete(x)) left.update(x, () => bend(x));
  }
  return joined;
}

/** Some of a ring's items from one on, or back from it; `width` of them to a corner */
function part<T>(ring: T[], from: number, count: number, step = 1, width = 1): T[] {
  const n = ring.length / width;
  if (step < 0) return Array.from({ length: count }, (_, k) => ((from - k + n) % n) * width).flatMap((i) => ring.slice(i, i + width));
  return [...ring.slice(from * width, (from + count) * width), ...ring.slice(0, Math.max(0, from + count - n) * width)];
}

/**
 * One face for two that meet along an edge and those next to it, with the first corner, material and shading of the first, and its
 * edges; undefined when they do not. Only the smaller of the two is gone through corner by corner: the
 * other can be nearly the whole mesh
 */
function joinTwo(bm: BMesh, e: BMEdge, [first, second]: [BMFace, BMFace], [firsts, seconds]: [BMEdge[], BMEdge[]], shared: (e: BMEdge) => boolean): { face: BMFace; rim: BMEdge[] } | undefined {
  const [small, large, edges] = firsts.length < seconds.length ? [first, second, firsts] : [second, first, seconds];
  const n = edges.length;
  let [from, run] = [edges.indexOf(e), 1];
  for (let x = edges.at(from - 1); run < n && x && shared(x); x = edges.at(from - 1)) [from, run] = [(from + n - 1) % n, run + 1];
  for (let x = edges[(from + run) % n]; run < n && x && shared(x); x = edges[(from + run) % n]) run++;
  const m = firsts.length;
  // Where they meet once more there is a hole, or a corner that the outline comes to twice
  const beyond = part(small.verts, (from + run + 1) % n, Math.max(0, n - run - 1));
  if (run === n || m + seconds.length - 2 * run < 3 || beyond.some((v) => v.faces.includes(large))) return undefined;
  const inner = new Set(part(edges, from, run));
  const isInner = (x: BMEdge | undefined): boolean => !!x && inner.has(x);
  // Where the run starts in the first face, and there the way along the second that leaves it
  const s = [from, from + run].map((i) => first.verts.findIndex((v) => v === small.verts[i % n])).find((i) => isInner(firsts[i])) ?? 0;
  const at = second.verts.findIndex((v) => v === first.verts[s]);
  const step = isInner(seconds[at]) ? -1 : 1;
  const whole = isInner(firsts[0]);
  const ring = <T>(a: T[], b: T[], width = 1, back = 0): T[] => [
    ...part(a, whole ? (s + run) % m : 0, whole ? m - run : s, 1, width),
    ...part(b, at - back, seconds.length - run, step, width),
    ...(whole ? [] : part(a, s + run, m - s - run, 1, width)),
  ];
  const uvs = bm.cornerLayers.map((l): [string, number[]] => [l, ring(first.uv.get(l) ?? [], second.uv.get(l) ?? [], 2)]);
  const face = bm.newFace(ring(first.verts, second.verts), false);
  bm.copyTo(face, first);
  for (const [l, uv] of uvs) face.uv.set(l, uv);
  for (const x of [first, second]) bm.killFace(x);
  for (const x of inner) if (!bm.facesOfEdge(x).length) bm.killLooseEdge(x);
  for (const x of inner) for (const v of [x.v1, x.v2]) if (v.alive && !v.edges.length) bm.killVert(v);
  return { face, rim: ring(firsts, seconds, 1, step < 0 ? 1 : 0) };
}

function straighten(bm: BMesh, verts: BMVert[], limit: number, delimit: Set<Delimit>): void {
  const stuck = new Set<BMVert>();
  const weigh = (v: BMVert): number => {
    const cost = turnAt(bm, v, delimit);
    if (cost === Infinity) stuck.add(v);
    else stuck.delete(v);
    return cost;
  };
  const left = new Heap<BMVert>();
  for (const v of verts) if (v.alive) left.add(v, weigh(v));
  for (let top = left.first; top && top.cost < limit; top = left.first) {
    const v = top.of;
    const [a, b] = v.edges.map((e) => e.other(v));
    if (!a || !b || !clear(v, a, b)) {
      left.update(v, () => Infinity);
      stuck.add(v);
      continue;
    }
    // A corner that had to stay is tried again when another of its face goes, but not when that is the next but one after it
    const again = v.faces.flatMap(({ verts: vs }) => {
      const i = vs.indexOf(v);
      return [...vs.slice(i + 2), ...vs.slice(0, i)].slice(0, -2).filter((x) => stuck.has(x));
    });
    left.delete(v);
    takeOut(bm, v);
    for (const x of [a, b, ...again.filter((y) => y !== a && y !== b)]) left.update(x, () => weigh(x));
  }
}

const after = ({ verts }: BMFace, v: BMVert): BMVert | undefined => verts[(verts.indexOf(v) + 1) % verts.length];
/** Whether two faces at an edge are wound against each other */
const opposed = (e: BMEdge, f: BMFace, g: BMFace): boolean => (after(f, e.v1) === e.v2) === (after(g, e.v1) === e.v2);

/** Whether the UVs of two faces part at one of an edge's ends */
function uvApart(bm: BMesh, e: BMEdge, f: BMFace, g: BMFace): boolean {
  const uvAt = (face: BMFace, v: BMVert, layer: string): Vec2 => {
    const i = face.verts.indexOf(v) * 2;
    const uv = face.uv.get(layer);
    return [uv?.[i] ?? 0, uv?.[i + 1] ?? 0];
  };
  return bm.uvLayers.some((l) =>
    [e.v1, e.v2].some((v) => {
      const [x, y] = sub2(uvAt(f, v, l), uvAt(g, v, l));
      return f32(f32(x * x) + f32(y * y)) > f32(1e-5);
    }),
  );
}

/** Whether something else than a UV island is to end at an edge between two faces */
const ends = (e: BMEdge, [f, g]: BMFace[], by: Set<Delimit>): boolean =>
  (by.has('SEAM') && e.seam) || (by.has('SHARP') && !e.smooth) || (!!f && !!g && ((by.has('MATERIAL') && f.materialIndex !== g.materialIndex) || (by.has('NORMAL') && opposed(e, f, g))));

/** How far the line turns at a vertex on two edges; between two faces it counts less the flatter they lie */
function turnAt(bm: BMesh, v: BMVert, delimit: Set<Delimit>): number {
  const [a, b, third] = v.edges;
  if (!a || !b || third || !v.faces.length) return Infinity;
  const turn = f32(f32(Math.PI) - angle32(unit32(sub32(a.other(v).co, v.co)), unit32(sub32(b.other(v).co, v.co))));
  const [f, g, more] = v.faces;
  if (!f || !g || more || opposed(a, f, g) || [a, b].some((e) => ends(e, [f, g], delimit) || (delimit.has('UV') && uvApart(bm, e, f, g)))) return turn;
  return f32(turn * f32(angle32(f.normal, g.normal) / QUARTER_TURN));
}

/** The one face there is with a new face's corners: where there was one, that stays and the new one goes */
function sole(bm: BMesh, f: BMFace): BMFace {
  const other = f.verts[0]?.faces.find((g) => g !== f && g.verts.length === f.verts.length && f.verts.every((v) => v.faces.includes(g)));
  if (other) bm.killFace(f);
  return other ?? f;
}

/** Takes a vertex out of its faces and its two edges, of which the later stays, also in place of another between their ends */
function takeOut(bm: BMesh, v: BMVert): void {
  const [gone, stays] = v.edges;
  if (!gone || !stays) return;
  const [a, b] = [gone.other(v), stays.other(v)];
  const faces = bm.facesOfVert(v);
  for (const f of faces) {
    const i = f.verts.indexOf(v);
    if (f.verts.length < 4) {
      bm.killFace(f);
      continue;
    }
    // Without its first corner a face starts from the end of the edge that goes
    const toLast = i === 0 && f.verts[1] !== a;
    const cut = <T>(list: T[], width: number): T[] => {
      list.splice(i * width, width);
      return toLast ? [...list.splice(-width), ...list] : list;
    };
    f.verts = cut(f.verts, 1);
    for (const [l, uv] of f.uv) f.uv.set(l, cut(uv, 2));
    f.loopStart = -1;
    f.custom = undefined;
  }
  const between = bm.edgeBetween(a, b);
  for (const e of between ? [between, gone] : [gone]) bm.killLooseEdge(e);
  bm.setEdgeVerts(stays, stays.v1 === v ? a : stays.v1, stays.v2 === v ? a : stays.v2);
  v.faces.length = 0;
  bm.killVert(v);
  for (const f of faces)
    if (f.alive) {
      f.normal = bm.calcNormal(f);
      sole(bm, f);
    }
}

/**
 * Whether a corner can go, seen along the normal of each of its faces: no other corner lies in the triangle that this
 * cuts off or fills, and no neighbour that other edges hold in place comes to turn the other way
 */
function clear(v: BMVert, a: BMVert, b: BMVert): boolean {
  const [toA, toB] = [sub32(a.co, v.co), sub32(b.co, v.co)];
  if (f32(1 + dot32(unit32(toA), unit32(toB))) <= TINY) return true;
  return v.faces.every(({ verts, normal: n }) => {
    const across = f32(f32(n[0] * n[0]) + f32(n[1] * n[1]));
    const by = f32(1 / f32(Math.sqrt(across)));
    const x: Vec3 = across > TINY ? [f32(n[1] * by), f32(-n[0] * by), 0] : [n[2] < 0 ? -1 : 1, 0, 0];
    const y: Vec3 = across > TINY ? cross32(n, x) : [0, 1, 0];
    const flat = (d: Vec3): Vec2 => [dot32(d, x), dot32(d, y)];
    const [p, q] = [flat(toA), flat(toB)];
    const turnsOver = (c: BMVert, at: Vec2, other: Vec2): boolean => {
      const i = verts.indexOf(c);
      const beyond = [verts[(i + 1) % verts.length], verts[(i + verts.length - 1) % verts.length]].find((w) => w !== v);
      if (!beyond || c.edges.length < 3) return false;
      const along = sub2(at, flat(sub32(beyond.co, v.co)));
      return Math.sign(cross2(along, sub2([0, 0], at))) !== Math.sign(cross2(along, sub2(other, at)));
    };
    if (verts.length > 3 && (turnsOver(a, p, q) || turnsOver(b, q, p))) return false;
    const way = cross2(q, p) >= 0 ? 1 : -1;
    // Written out, for a large face comes here once for each of its corners
    const side = (px: number, py: number, qx: number, qy: number): boolean => f32(f32(px * qy) - f32(py * qx)) * way >= 0;
    return !verts.some((w) => {
      if (w === v || w === a || w === b) return false;
      const [dx, dy, dz] = [f32(w.co[0] - v.co[0]), f32(w.co[1] - v.co[1]), f32(w.co[2] - v.co[2])];
      const wx = f32(f32(f32(dx * x[0]) + f32(dy * x[1])) + f32(dz * x[2]));
      const wy = f32(f32(f32(dx * y[0]) + f32(dy * y[1])) + f32(dz * y[2]));
      const [rx, ry, sx, sy] = [f32(q[0] - wx), f32(q[1] - wy), f32(p[0] - wx), f32(p[1] - wy)];
      return side(-wx, -wy, rx, ry) && side(rx, ry, sx, sy) && side(sx, sy, -wx, -wy);
    });
  });
}
