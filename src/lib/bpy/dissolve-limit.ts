// bmesh.ops.dissolve_limit: nearly flat faces joined across their edges, then the corners left on nearly straight
// lines taken out, each time the one with the smallest angle first. Which of two equal angles goes first shows in the
// result, so the angles are worked out in 32 bits, as Blender's are
import type { BMEdge, BMesh, BMFace, BMVert } from './bmesh';
import { sole, takeOut } from './dissolve';
import { Heap } from './heap';
import { cross, dot, dot32, f32, sub32, unit32, type Vec3 } from './math';

export type Delimit = 'NORMAL' | 'MATERIAL' | 'SEAM' | 'SHARP' | 'UV';

type Vec2 = [number, number];
const sub2 = (a: Vec2, b: Vec2): Vec2 => [f32(a[0] - b[0]), f32(a[1] - b[1])];
const QUARTER_TURN = f32(Math.PI / 2);
/** How far apart, squared, the UVs of two faces at a vertex are for the map to part there */
const UV_APART = f32(1e-5);

/** Gives the joined faces that are left. A corner goes for a turn of less than 90° at most, whatever the angle */
export function dissolveLimited(bm: BMesh, verts: BMVert[], edges: BMEdge[], angle: number, boundaries: boolean, delimit: Set<Delimit>): BMFace[] {
  const joined = joinFlat(bm, edges, Math.min(f32(angle), QUARTER_TURN), delimit);
  if (boundaries) {
    for (const v of verts) if (v.alive && v.edges.length === 2) takeOut(bm, v);
  } else straighten(bm, verts, Math.min(f32(angle), QUARTER_TURN), delimit);
  return [...joined].filter((f) => f.alive).sort((a, b) => a.slot - b.slot);
}

/** Joins the faces along the edges where they turn by less than the limit, the flattest first, but not across what delimit names; gives the faces made that are left */
function joinFlat(bm: BMesh, edges: BMEdge[], limit: number, delimit: Set<Delimit>): Set<BMFace> {
  const rims = new Map<BMFace, BMEdge[]>();
  const rimOf = (f: BMFace): BMEdge[] => rims.get(f) ?? bm.faceEdges(f);
  // Kept, as looking for an edge in a face of thousands after each join would take longer than the joins
  const sides = new Map<BMEdge, BMFace[]>();
  const sidesOf = (e: BMEdge): BMFace[] => sides.get(e) ?? bm.facesOfEdge(e);
  // Worked out anew after each join, delimit too: the joined face can have another material or UVs there
  const cost = (e: BMEdge): number => {
    const [f, g, more] = sidesOf(e);
    return !f || !g || more || parts(bm, e, f, g, delimit) ? Infinity : bend(e, f, g);
  };
  const open = new Heap<BMEdge>();
  for (const e of edges) open.add(e, cost(e));
  const made = new Set<BMFace>();
  for (let next = open.first; next && next.cost <= limit; next = open.first) {
    const e = next.of;
    // The face put at the edge last gives the joined one its first corner and its looks
    const put = e.v1.faces;
    const [f, g] = !e.alive ? [] : [...sidesOf(e)].sort((a, b) => put.indexOf(b) - put.indexOf(a));
    const joined = f && g && joinTwo(bm, e, [f, g], [rimOf(f), rimOf(g)], (x) => {
      const at = sidesOf(x);
      return at.length === 2 && at.includes(f) && at.includes(g);
    });
    if (!joined) {
      // It waits until one of its faces is another
      open.update(e, () => Infinity);
      continue;
    }
    open.delete(e);
    for (const x of [f, g]) {
      rims.delete(x);
      made.delete(x);
    }
    const face = sole(bm, joined.face);
    rims.set(face, joined.rim);
    made.add(face);
    for (const x of joined.rim) {
      sides.set(x, [...sidesOf(x).filter((h) => h.alive && h !== face), face]);
      open.update(x, () => cost(x));
    }
  }
  return made;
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
  for (const [l, uv] of uvs) face.uv.set(l, uv);
  bm.copyTo(face, first);
  for (const x of [first, second]) bm.killFace(x);
  for (const x of inner) if (!bm.facesOfEdge(x).length) bm.killLooseEdge(x);
  for (const x of inner) for (const v of [x.v1, x.v2]) if (v.alive && !v.edges.length) bm.killVert(v);
  return { face, rim: ring(firsts, seconds, 1, step < 0 ? 1 : 0) };
}

/** Which way a face turns at the second of three points: 1 out, -1 in, 0 straight on */
const side = (a: Vec3, b: Vec3, c: Vec3, normal: Vec3): number => {
  const turn = dot(cross(unit32(sub32(b, a)), unit32(sub32(c, b))), normal);
  return Math.abs(turn) < STRAIGHT ? 0 : Math.sign(turn);
};
const STRAIGHT = 1e-6;

/** Whether a face without one of its corners would turn otherwise at a corner beside it where others meet it: there it could come to lie over them */
function folds({ verts, normal }: BMFace, v: BMVert): boolean {
  if (verts.length < 4) return false;
  const i = verts.indexOf(v);
  const [a, b, c, d] = [-2, -1, 1, 2].map((k) => verts.at((i + k) % verts.length));
  if (!a || !b || !c || !d) return false;
  const other = (at: BMVert, before: number, after: number): boolean => at.edges.length > 2 && before !== after;
  return other(b, side(a.co, b.co, v.co, normal), side(a.co, b.co, c.co, normal)) || other(c, side(v.co, c.co, d.co, normal), side(b.co, c.co, d.co, normal));
}

/** Takes the vertices on two edges out where the line turns by less than the limit, the straightest first, and none that would fold a face over itself */
function straighten(bm: BMesh, verts: BMVert[], limit: number, delimit: Set<Delimit>): void {
  const cost = (v: BMVert): number => {
    const [d, e] = v.edges;
    if (!d || !e || v.edges.length !== 2) return Infinity;
    const line = arc(dot32(unit32(sub32(v.co, d.other(v).co)), unit32(sub32(e.other(v).co, v.co))));
    const [f, g, more] = bm.facesOfEdge(d);
    return f && g && !more && ![d, e].some((x) => parts(bm, x, f, g, delimit)) ? f32(f32(line * bend(d, f, g)) / QUARTER_TURN) : line;
  };
  const open = new Heap<BMVert>();
  for (const v of verts) if (v.alive) open.add(v, cost(v));
  for (let next = open.first; next && next.cost < limit; next = open.first) {
    const v = next.of;
    if (v.faces.some((f) => folds(f, v))) {
      // It waits until a vertex beside it has gone
      open.update(v, () => Infinity);
      continue;
    }
    open.delete(v);
    const sides = v.edges.map((e) => e.other(v));
    takeOut(bm, v);
    for (const w of sides) if (w.alive) open.update(w, () => cost(w));
  }
}

const after = ({ verts }: BMFace, v: BMVert): BMVert | undefined => verts[(verts.indexOf(v) + 1) % verts.length];
/** An angle from its cosine; which of two nearly equal ones goes first hangs on it */
const arc = (cos: number): number => f32(Math.acos(Math.max(-1, Math.min(1, cos))));
/** How much two faces turn at an edge, whichever way they are wound */
const bend = (e: BMEdge, f: BMFace, g: BMFace): number => arc(dot32(f.normal, g.normal) * (opposed(e, f, g) ? -1 : 1));
/** Whether two faces at an edge are wound against each other */
const opposed = (e: BMEdge, f: BMFace, g: BMFace): boolean => (after(f, e.v1) === e.v2) === (after(g, e.v1) === e.v2);

/** Whether the UVs of two faces part at one of an edge's ends */
export function uvApart(bm: BMesh, e: BMEdge, f: BMFace, g: BMFace): boolean {
  const uvAt = (face: BMFace, v: BMVert, layer: string): Vec2 => {
    const i = face.verts.indexOf(v) * 2;
    const uv = face.uv.get(layer);
    return [uv?.[i] ?? 0, uv?.[i + 1] ?? 0];
  };
  return bm.uvLayers.some((l) =>
    [e.v1, e.v2].some((v) => {
      const [x, y] = sub2(uvAt(f, v, l), uvAt(g, v, l));
      return f32(f32(x * x) + f32(y * y)) > UV_APART;
    }),
  );
}

/** Whether something that is to stay ends at an edge between two faces */
const parts = (bm: BMesh, e: BMEdge, f: BMFace, g: BMFace, by: Set<Delimit>): boolean => ends(e, [f, g], by) || (by.has('UV') && uvApart(bm, e, f, g));
/** Whether something else than a UV island is to end at an edge between two faces */
const ends = (e: BMEdge, [f, g]: BMFace[], by: Set<Delimit>): boolean =>
  (by.has('SEAM') && e.seam) || (by.has('SHARP') && !e.smooth) || (!!f && !!g && ((by.has('MATERIAL') && f.materialIndex !== g.materialIndex) || (by.has('NORMAL') && opposed(e, f, g))));
