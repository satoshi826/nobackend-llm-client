// bmesh.ops.inset_individual, inset_region and poke: new faces within the ones there are
import { edgeWeightedCenter, faceCenter, shellFactor, type BMEdge, type BMesh, type BMFace, type BMVert } from './bmesh';
import { isOfColors, isOfVertices } from './carry';
import { isCarried } from './columns';
import { add, at, cross, dot, f32, length, normalize, scale, sub, type Vec3 } from './math';
import { unsupported } from './scene';

export interface Inset {
  thickness: number;
  depth: number;
  /** Whether the frame is as wide at the corners as along the edges, and what the lengths are parts of: 1, or the edges */
  even: boolean;
  relative: boolean;
  /** Whether what lies on the face stays where it was on it, instead of shrinking with it */
  interpolate: boolean;
}

const nth = <T>(list: readonly T[], i: number): T => {
  const x = list[i];
  if (x === undefined) throw new RangeError(`index ${i} of ${list.length}`);
  return x;
};
const rounded = (co: Vec3): Vec3 => [f32(co[0]), f32(co[1]), f32(co[2])];
const next = (f: BMFace, i: number): BMVert => nth(f.verts, (i + 1) % f.verts.length);
const corners = (f: BMFace, name: string, order: number[]): number[] => order.flatMap((i) => f.uv.get(name)?.slice(i * 2, i * 2 + 2) ?? [0, 0]);

/** The way into a face from the edge at one of its corners */
const inward = (f: BMFace, i: number): Vec3 => normalize(cross(f.normal, sub(next(f, i).co, nth(f.verts, i).co)));

/** The angle between two directions, as Blender takes it: of one with none, a sixth of a turn */
const turn = (a: Vec3, b: Vec3): number => (dot(a, b) < 0 ? Math.PI - 2 * Math.asin(Math.min(1, length(add(a, b)) / 2)) : 2 * Math.asin(Math.min(1, length(sub(a, b)) / 2)));

/** Where a corner goes for the edges at it to go inward by 1: between their ways, and further by the angle they make when even */
function between(ways: Vec3[], even: boolean): Vec3 {
  const way = normalize(ways.reduce(add, [0, 0, 0]));
  const cos = dot(way, ways[0] ?? way);
  return even && cos > 1e-6 ? scale(way, 1 / cos) : way;
}

/** What a face's corners have once it is at new places: the same, or what was there on the face */
function kept(bm: BMesh, f: BMFace, places: Vec3[], interpolate: boolean): Map<string, number[]> {
  const spots = interpolate ? places.map((co) => bm.within(f, co)) : [];
  return new Map([...f.uv].map(([name, uv]) => [name, interpolate ? spots.flatMap((s) => s.get(name) ?? [0, 0]) : [...uv]]));
}

/** The face along an edge of an inset one, from its corners there: they have what the inner face has at its corners i and j, and it had */
function side(bm: BMesh, verts: BMVert[], f: BMFace, was: Map<string, number[]>, [i, j]: [number, number], innerFirst: boolean): BMFace {
  const made = bm.newFace(verts, false);
  made.smooth = f.smooth;
  made.materialIndex = f.materialIndex;
  for (const [name, uv] of was) {
    const outer = [i, j].map((k) => uv.slice(k * 2, k * 2 + 2));
    made.uv.set(name, innerFirst ? [...corners(f, name, [j, i]), ...outer.flat()] : [...outer.flat(), ...corners(f, name, [j, i])]);
  }
  return made;
}

/** bmesh.ops.inset_individual: each face shrinks, and a frame of faces fills the rest, which is given back */
export function insetIndividual(bm: BMesh, faces: BMFace[], { thickness, depth, even, relative, interpolate }: Inset): BMFace[] {
  return faces.flatMap((f) => {
    const outer = [...f.verts];
    const n = outer.length;
    const edges = bm.faceEdges(f);
    const long = outer.map((v, i) => length(sub(next(f, i).co, v.co)));
    const places = outer.map((v, i) => {
      const by = relative ? (at(long, i) + at(long, (i + n - 1) % n)) / 2 : 1;
      return rounded(add(add(v.co, scale(between([inward(f, i), inward(f, (i + n - 1) % n)], even), thickness * by)), scale(f.normal, depth * by)));
    });
    const was = new Map([...f.uv].map(([name, uv]) => [name, [...uv]]));
    const now = kept(bm, f, places, interpolate);
    const inner = places.map((co) => bm.newVert(co));
    const to = new Map(outer.map((v, i) => [v, nth(inner, i)]));
    // An edge another face is on stays with it and the inner face gets a copy; one of this face alone goes inward with it
    for (const i of [0, n - 1, ...edges.keys()]) {
      const e = edges[i];
      const [a, b] = [e && to.get(e.v1), e && to.get(e.v2)];
      if (!e || !a || !b) continue;
      if (bm.facesOfEdge(e).length > 1) bm.copyTo(bm.newEdge(a, b, false), e);
      else bm.setEdgeVerts(e, a, b);
    }
    bm.setFaceVerts(f, inner);
    for (const [name, uv] of now) f.uv.set(name, uv);
    return outer.map((v, i) => {
      const j = (i + 1) % n;
      const outside = bm.newEdge(v, nth(outer, j), false);
      if (outside !== edges[i]) bm.copyTo(outside, edges[i]);
      bm.newEdge(nth(inner, i), v, false);
      return side(bm, [v, nth(outer, j), nth(inner, j), nth(inner, i)], f, was, [i, j], false);
    });
  });
}

export interface RegionInset extends Inset {
  /** Whether the frame runs along the mesh's own border too, and whether a corner on that border keeps to the edge it is on */
  boundary: boolean;
  rail: boolean;
}

/** bmesh.ops.inset_region: the faces shrink as one, with a frame of faces along their outline, which is given back */
export function insetRegion(bm: BMesh, region: Set<BMFace>, o: RegionInset): BMFace[] {
  const outline = bm.edges.all.flatMap((e) => {
    const around = bm.facesOfEdge(e);
    const [f, ...more] = around.filter((x) => region.has(x));
    return f && !more.length && (around.length > 1 || o.boundary) ? [{ e, f, i: bm.faceEdges(f).indexOf(e), shared: around.length > 1 }] : [];
  });
  const onOutline = new Map(outline.map((x) => [x.e, x]));
  const by = (at0: { e: BMEdge }[]) => (o.relative ? at0.reduce((sum, { e }) => sum + length(sub(e.v1.co, e.v2.co)), 0) / at0.length : 1);

  // Where every corner of the region goes, by the faces that hang together there
  const inner = new Map<BMVert, { faces: BMFace[]; vert: BMVert; co: Vec3 }[]>();
  for (const v of new Set([...region].sort((a, b) => a.slot - b.slot).flatMap((f) => f.verts))) {
    const left = new Set(bm.facesOfVert(v).filter((f) => region.has(f)));
    const parts = [...left].flatMap((start) => {
      if (!left.delete(start)) return [];
      const part = [start];
      for (const f of part) for (const e of v.edges) if (!onOutline.has(e) && bm.facesOfEdge(e).includes(f)) for (const g of bm.facesOfEdge(e)) if (left.delete(g)) part.push(g);
      return [part];
    });
    inner.set(v, parts.map((faces) => {
      const at0 = v.edges.flatMap((e) => onOutline.get(e) ?? []).filter((x) => faces.includes(x.f));
      let co = v.co;
      if (at0.length) {
        const ways = at0.map((x) => inward(x.f, x.i));
        // As in Blender, a corner with one edge on the outline keeps to its other edge only with even offsets
        const rails = o.rail && (o.even || at0.length > 1) ? v.edges.filter((e) => !at0.some((x) => x.e === e) && bm.facesOfEdge(e).some((f) => faces.includes(f))) : [];
        const along = rails.length === 1 && rails[0] ? normalize(sub(rails[0].other(v).co, v.co)) : undefined;
        const cos = along ? Math.min(...ways.map((w) => dot(along, w))) : 0;
        co = add(co, scale(along && cos > 1e-6 ? scale(along, o.even ? 1 / cos : 1) : between(ways, o.even), o.thickness * by(at0)));
      }
      return { faces, vert: v, co };
    }));
  }
  const spot = (f: BMFace, v: BMVert) => inner.get(v)?.find((p) => p.faces.includes(f));
  const was = new Map(outline.map(({ f }) => [f, new Map([...f.uv].map(([name, uv]) => [name, [...uv]]))]));
  const now = new Map([...region].map((f) => [f, kept(bm, f, f.verts.map((v) => spot(f, v)?.co ?? v.co), o.interpolate)]));
  // The two faces on the outline at a corner have one place in a layer if they had: that of the face whose edge there is later
  if (o.interpolate)
    for (const [v, parts] of inner)
      for (const { faces } of parts) {
        const [a, b, ...more] = outline.filter(({ e, f }) => (e.v1 === v || e.v2 === v) && faces.includes(f)).map(({ f }) => f);
        if (!a || !b || a === b || more.length) continue;
        const [i, j] = [a.verts.indexOf(v), b.verts.indexOf(v)];
        for (const [name, uv] of now.get(a) ?? []) {
          const [from, to] = [corners(a, name, [i]), corners(b, name, [j])];
          // A script's own attribute of the corners is not a place on the faces
          if ((!isCarried(name) || isOfColors(name) || isOfVertices(name)) && from.every((x, k) => Math.abs(x - nth(to, k)) < 1e-5)) uv.splice(i * 2, 2, ...(now.get(b)?.get(name)?.slice(j * 2, j * 2 + 2) ?? to));
        }
      }

  if (o.depth) {
    // Then out by the depth. The way is the faces' on the outline there; even, it counts the frame's corners too
    const raised = [...inner].flatMap(([v, parts]) =>
      parts.map((p) => {
        const mine = outline.filter(({ e, f }) => (e.v1 === v || e.v2 === v) && p.faces.includes(f));
        if (o.relative && !mine.length) throw unsupported('bmesh.ops.inset_region(depth=…, use_relative_offset=True) of faces with a vertex inside their outline', 'Leave use_relative_offset out and give the lengths themselves.');
        const normal = mine.length ? normalize(mine.reduce<Vec3>((sum, { f }) => add(sum, f.normal), [0, 0, 0])) : v.normal;
        const to = (f: BMFace, w: BMVert) => normalize(sub(spot(f, w)?.co ?? w.co, p.co));
        const turns = p.faces.map((f): [number, Vec3] => {
          const i = f.verts.indexOf(v);
          return [turn(to(f, nth(f.verts, (i + f.verts.length - 1) % f.verts.length)), to(f, next(f, i))), f.normal];
        });
        const frame = mine.map(({ e, f }): [number, Vec3] => [turn(to(f, e.other(v)), normalize(sub(v.co, p.co))), f.normal]);
        return { p, co: add(p.co, scale(normal, o.depth * by(mine) * (o.even ? shellFactor([...turns, ...frame], normal) : 1))) };
      })
    );
    for (const { p, co } of raised) p.co = co;
  }
  for (const parts of inner.values()) for (const p of parts) p.co = rounded(p.co);
  // The outline's vertices come apart. As in Blender, the oldest edge at one says which part gets a new vertex
  const outer = new Map<BMVert, BMVert>();
  for (const v of new Set(outline.flatMap(({ e }) => [e.v1, e.v2]))) {
    const parts = inner.get(v) ?? [];
    const oldest = v.edges[0] && onOutline.get(v.edges[0]);
    const within = v.edges[0] && !oldest?.shared && parts.some((p) => p.faces.some((f) => v.edges[0] && bm.facesOfEdge(v.edges[0]).includes(f)));
    const stays = within || v.edges.some((e) => onOutline.get(e)?.shared === false) ? undefined : parts.at(-1);
    const copy = () => {
      const n = bm.newVert(v.co);
      bm.copyTo(n, v);
      return n;
    };
    outer.set(v, stays ? copy() : v);
    for (const p of parts) if (p !== stays) p.vert = copy();
  }
  const out = (v: BMVert) => outer.get(v) ?? v;
  const ends = outline.map(({ f, i }): [BMVert, BMVert] => [nth(f.verts, i), next(f, i)]);
  const inside = new Map([...region].map((f) => [f, f.verts.map((v) => spot(f, v)?.vert ?? v)]));
  // An edge on the outline stays outside and the region gets a copy; one that only the region is on goes with it
  const edges = [...new Set([...outer.keys()].flatMap((v) => v.edges))].map((e) => ({ e, f: bm.facesOfEdge(e).find((f) => region.has(f)), shared: onOutline.get(e)?.shared }));
  const copies = outline.map(({ e, f, shared }) => {
    const [a, b] = [spot(f, e.v1)?.vert ?? e.v1, spot(f, e.v2)?.vert ?? e.v2];
    return { e, a: shared ? a : out(e.v1), b: shared ? b : out(e.v2) };
  });
  for (const { e, f, shared } of edges) {
    const own = f && !shared;
    bm.setEdgeVerts(e, own ? (spot(f, e.v1)?.vert ?? e.v1) : out(e.v1), own ? (spot(f, e.v2)?.vert ?? e.v2) : out(e.v2));
  }
  for (const f of new Set([...outer].filter(([v, n]) => v !== n).flatMap(([v]) => v.faces))) if (!region.has(f)) bm.setFaceVerts(f, f.verts.map(out));
  for (const { e, a, b } of copies) bm.copyTo(bm.newEdge(a, b, false), e);
  for (const f of region) {
    bm.setFaceVerts(f, inside.get(f) ?? f.verts);
    for (const [name, uv] of now.get(f) ?? []) f.uv.set(name, uv);
  }
  for (const parts of inner.values()) for (const p of parts) p.vert.co = p.co;
  return outline.map(({ f, i }, k) => {
    const [a, b] = nth(ends, k);
    return side(bm, [next(f, i), nth(f.verts, i), out(a), out(b)], f, was.get(f) ?? f.uv, [i, (i + 1) % f.verts.length], true);
  });
}

export const CENTERS = ['MEAN_WEIGHTED', 'MEAN', 'BOUNDS'] as const;

/** bmesh.ops.poke: a vertex over the middle of each face, and a triangle from there to each edge in its place */
export function poke(bm: BMesh, faces: BMFace[], offset: number, center: (typeof CENTERS)[number], relative: boolean): { verts: BMVert[]; faces: BMFace[] } {
  const made: { verts: BMVert[]; faces: BMFace[] } = { verts: [], faces: [] };
  for (const f of faces) {
    const middle = center === 'MEAN' ? faceCenter(f) : center === 'BOUNDS' ? boxCenter(f) : edgeWeightedCenter(f);
    const by = relative ? f.verts.reduce((sum, v) => sum + length(sub(v.co, middle)), 0) / f.verts.length : 1;
    const there = bm.within(f, middle);
    const top = bm.newVert(add(middle, scale(f.normal, offset * by)));
    made.verts.push(top);
    f.verts.forEach((v, i) => {
      const j = (i + 1) % f.verts.length;
      const t = bm.newFace([v, nth(f.verts, j), top], false);
      t.smooth = f.smooth;
      t.materialIndex = f.materialIndex;
      for (const [name, two] of there) t.uv.set(name, [...corners(f, name, [i, j]), ...two]);
      made.faces.push(t);
    });
    bm.killFace(f);
  }
  return made;
}

function boxCenter(f: BMFace): Vec3 {
  const middle = (k: 0 | 1 | 2) => (Math.min(...f.verts.map((v) => v.co[k])) + Math.max(...f.verts.map((v) => v.co[k]))) / 2;
  return [middle(0), middle(1), middle(2)];
}
