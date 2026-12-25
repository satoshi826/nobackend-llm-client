// bmesh.ops.grid_fill: a grid of quads between two open chains of edges, whose ends are joined by rails
import type { BMEdge, BMesh, BMFace, BMVert } from './bmesh';
import { layersOf } from './carry';
import { add, at, cross, dot, f32, length, scale, sub, type Vec3 } from './math';
import { unsupported } from './scene';

/** The two chains and the two rails, each vertex by vertex: the rails from the chains' first and last vertices */
interface Border {
  a: BMVert[];
  b: BMVert[];
  first: BMVert[];
  last: BMVert[];
}

export function gridFill(bm: BMesh, edges: BMEdge[], o: { material: number; smooth: boolean; simple: boolean }): BMFace[] {
  const border = findBorder(bm, edges);
  if (!border) return [];
  const [nu, nv] = [Math.max(border.a.length, border.b.length) - 1, Math.max(border.first.length, border.last.length) - 1];
  const sides = { a: stretched(border.a, nu), b: stretched(border.b, nu), first: stretched(border.first, nv), last: stretched(border.last, nv) };
  const even = { a: sides.a.vs, b: sides.b.vs, first: sides.first.vs, last: sides.last.vs };
  const flip = turned(bm, border, sides);
  const inner = nu > 1 && nv > 1 ? (o.simple ? blended(even) : carriedOver(even)) : [];
  const rows = even.first.map((v, y) => (y === 0 ? even.a : y === nv ? even.b : [v, ...(inner[y - 1] ?? []).map((co, x) => innerVert(bm, even, co, x + 1, y)), even.last[y] ?? v]));
  const corners = layersOf(bm.carried).flatMap((l) => (l.domain === 'CORNER' ? [l.name] : []));
  const layers = [...bm.uvLayers, ...corners];
  const outside = { a: beside(bm, border.a, sides.a), b: beside(bm, border.b, sides.b), first: beside(bm, border.first, sides.first), last: beside(bm, border.last, sides.last) };
  const faces: BMFace[] = [];
  for (let x = 0; x < nu; x++) for (let y = 0; y < nv; y++) {
    const ring = flip ? [[0, 0], [0, 1], [1, 1], [1, 0]] : [[1, 0], [1, 1], [0, 1], [0, 0]];
    const cell = ring.flatMap(([i = 0, j = 0]) => {
      const v = rows[y + j]?.[x + i];
      return v ? [{ v, i, j }] : [];
    });
    const kept = cell.filter(({ v }, k) => cell[(k + 1) % cell.length]?.v !== v);
    if (kept.length < 3 || new Set(kept.map(({ v }) => v)).size < kept.length) continue;
    const f = bm.newFace(kept.map(({ v }) => v), false, true);
    const near = { a: outside.a[x], b: outside.b[x], first: outside.first[y], last: outside.last[y] };
    // For the values in a script's own face layers
    bm.copyTo(f, (near.a ?? near.b ?? near.first ?? near.last)?.face);
    f.materialIndex = o.material;
    f.smooth = o.smooth;
    for (const l of layers) {
      const values = kept.map(({ i, j }) => cornerValue(near, l, i, j, (x + i) / nu, (y + j) / nv));
      if (values.every((two) => two !== undefined)) f.uv.set(l, values.flat());
    }
    faces.push(f);
  }
  return faces.sort((x, y) => x.slot - y.slot);
}

/** What the edges mark, when it is two open chains with a rail between their starts and one between their ends */
function findBorder(bm: BMesh, edges: BMEdge[]): Border | undefined {
  const chains = openChains(edges);
  const [a, b] = chains ?? [];
  if (!a || !b || chains?.length !== 2) return undefined;
  const marked = new Set(edges);
  const rails = (to: BMVert[]) => [rail(bm, a[0], to[0], marked), rail(bm, a[a.length - 1], to[to.length - 1], marked)];
  const found = [b, [...b].reverse()].map((to) => ({ to, rails: rails(to) })).find((r) => r.rails.some(Boolean));
  const [first, last] = found?.rails ?? [];
  if (!found || !first || !last || first.some((v) => last.includes(v))) return undefined;
  return { a, b: found.to, first, last };
}

/** The chains of edges, in the order of the mesh; undefined when they branch or close. A chain starts at the end its first edge runs to */
function openChains(edges: BMEdge[]): BMVert[][] | undefined {
  const left = new Set([...edges].sort((x, y) => x.slot - y.slot));
  const edgesAt = new Map<BMVert, BMEdge[]>();
  for (const e of left) for (const v of [e.v1, e.v2]) edgesAt.set(v, [...(edgesAt.get(v) ?? []), e]);
  if ([...edgesAt.values()].some((es) => es.length > 2)) return undefined;
  const chains: BMVert[][] = [];
  for (const e of left) {
    left.delete(e);
    const walk = (from: BMVert): BMVert[] => {
      const vs = [from];
      for (let v = from, next; (next = edgesAt.get(v)?.find((x) => left.has(x))); vs.push(v)) {
        left.delete(next);
        v = next.other(v);
      }
      return vs;
    };
    const chain = [...walk(e.v2).reverse(), ...walk(e.v1)];
    if (new Set(chain).size < chain.length) return undefined;
    chains.push(chain);
  }
  return chains;
}

/**
 * The shortest way between two vertices along edges with at most one face that are not in the chains. Of several as
 * short, it is Blender's: searched from both ends by turns, at each vertex from the edge after the one it came by
 */
function rail(bm: BMesh, from: BMVert | undefined, to: BMVert | undefined, marked: Set<BMEdge>): BMVert[] | undefined {
  if (!from || !to) return undefined;
  const reached = (start: BMVert) => ({ by: new Map<BMVert, BMEdge | undefined>([[start, undefined]]), rim: [start] });
  let [here, there] = [reached(from), reached(to)];
  const back = ({ by }: typeof here, v: BMVert): BMVert[] => {
    const way = [v];
    for (let x = v, e = by.get(x); e; e = by.get(x)) way.push((x = e.other(x)));
    return way;
  };
  while (here.rim.length) {
    const rim: BMVert[] = [];
    for (const v of here.rim) {
      const es = bm.edgesOfVert(v);
      const k = es.findIndex((e) => e === here.by.get(v)) + 1;
      for (const e of [...es.slice(k), ...es.slice(0, k)]) {
        const w = e.other(v);
        if (here.by.has(w) || marked.has(e) || bm.facesOfEdge(e).length > 1) continue;
        if (there.by.has(w)) {
          const way = [...back(here, v).reverse(), ...back(there, w)];
          return way[0] === from ? way : way.reverse();
        }
        here.by.set(w, e);
        rim.push(w);
      }
    }
    [here, there] = [there, { ...here, rim }];
  }
  return undefined;
}

/** A side of the grid brought to a number of edges: some vertices repeat, and each edge is, or comes from, one of the side's own */
interface Side {
  vs: BMVert[];
  from: number[];
}
/**
 * As Blender spreads the repeats: evenly over the edges, by turns at their start and their end, and a side that has to
 * more than double is doubled first
 */
function stretched(list: BMVert[], size: number): Side {
  let vs = list;
  let from = list.slice(1).map((_, i) => i);
  for (let atEnd = false; from.length < size; atEnd = !atEnd) {
    const n = vs.length;
    const more = Math.min(n, size - from.length);
    const split = new Map<number, boolean>();
    for (let s = 0; s < more; s++, atEnd = !atEnd) {
      const i = Math.ceil(((2 * s + 1) * n) / (2 * more)) - 1;
      split.set(i, atEnd);
    }
    const [was, own] = [vs, from];
    vs = [];
    from = [];
    const extra = split.get(n - 1) ? n - 2 : -1;
    was.forEach((v, i) => {
      const [edge, end] = [own[i] ?? at(own, i - 1), was[i + 1]];
      vs.push(v);
      if (i === extra) {
        vs.push(v);
        from.push(edge);
      }
      if (split.get(i) === false) {
        vs.push(v);
        from.push(edge);
      }
      if (!end) return;
      from.push(edge);
      if (split.get(i)) {
        vs.push(end);
        from.push(edge);
      }
    });
  }
  return { vs, from };
}

/**
 * Whether the new faces run round the other way: along more of the border, a single face outside would have it so than
 * not. An edge counts as often as the grid has edges from it
 */
function turned(bm: BMesh, border: Border, sides: Record<keyof Border, Side>): boolean {
  let ours = 0;
  for (const [name, way] of [['a', 1], ['b', -1], ['first', -1], ['last', 1]] as const) for (const k of sides[name].from) {
    const [v, w] = border[name].slice(k, k + 2);
    const e = v && w && bm.edgeBetween(v, w);
    const [face, second] = e ? bm.facesOfEdge(e) : [];
    if (!face || second || !v) continue;
    const { verts } = face;
    ours += verts[(verts.indexOf(v) + 1) % verts.length] === w ? way : -way;
  }
  return ours > 0;
}

/** A value in the grid from the four on its border: along both ways, each weighted by how far inside it is */
function mix(u: number, v: number, ends: number[]): number {
  const [across, along] = [u * (1 - u), v * (1 - v)];
  return ((at(ends, 0) * (1 - v) + at(ends, 1) * v) * across + (at(ends, 2) * (1 - u) + at(ends, 3) * u) * along) / (across + along);
}

/** A vertex inside the grid. What the border's vertices have in their layers is blended for it */
function innerVert(bm: BMesh, { a, b, first, last }: Border, co: Vec3, x: number, y: number): BMVert {
  const v = bm.newVert(co);
  const ends = [a[x], b[x], first[y], last[y]];
  for (const l of layersOf(bm.carried)) {
    if (l.domain !== 'POINT') continue;
    const twos = ends.map((w) => (w ? bm.ofVert(w, l) : []));
    const of = (k: number) => mix(x / (a.length - 1), y / (first.length - 1), twos.map((two) => at(two, k)));
    bm.setOfVert(v, l.name, [of(0), of(1)]);
  }
  return v;
}

/** use_interp_simple: the places blended from the border alone */
function blended({ a, b, first, last }: Border): Vec3[][] {
  const [nu, nv] = [a.length - 1, first.length - 1];
  const on = (vs: BMVert[], i: number, k: number) => vs[i]?.co[k] ?? 0;
  return first.slice(1, -1).map((_, j) => a.slice(1, -1).map((__, i) => {
    const of = (k: number) => mix((i + 1) / nu, (j + 1) / nv, [on(a, i + 1, k), on(b, i + 1, k), on(first, j + 1, k), on(last, j + 1, k)]);
    return [of(0), of(1), of(2)];
  }));
}

const unit = (v: Vec3): Vec3 => {
  const l = length(v);
  return l > 1e-12 ? scale(v, 1 / l) : [0, 0, 0];
};

/** What spans a row of the grid: from rail to rail, on along the rails and as long, and square to both */
interface Span {
  from: Vec3;
  chord: Vec3;
  ahead: Vec3;
  up: Vec3;
  area: number;
}
function spans(first: BMVert[], last: BMVert[]): Span[] {
  const way = (vs: BMVert[], i: number): Vec3 => {
    const [v, w] = [vs[i], vs[i + 1]];
    return v && w ? unit(sub(w.co, v.co)) : [0, 0, 0];
  };
  const step = (i: number) => unit(add(way(first, i), way(last, i)));
  return first.map((v, i) => {
    const chord = sub(last[i]?.co ?? v.co, v.co);
    const ahead = scale(unit(add(step(i - 1), step(i))), length(chord));
    const normal = cross(chord, ahead);
    return { from: v.co, chord, ahead, up: unit(normal), area: length(normal) };
  });
}

/** Both chains are carried along the rails, turned and scaled as the rows are, and each row is blended from the two */
function carriedOver({ a, b, first, last }: Border): Vec3[][] {
  const rows = spans(first, last);
  const nv = rows.length - 1;
  const carry = (vs: BMVert[], start: Span | undefined): ((row: Span) => Vec3[]) => {
    if (!start || start.area < 1e-7 * dot(start.chord, start.chord) || !start.area) throw unsupported('bmesh.ops.grid_fill where the edges run on in the line of their rails', 'Give use_interp_simple=True, or the two other sides as the edges.');
    const normal = scale(start.up, start.area);
    const parts = vs.slice(1, -1).map(({ co }) => {
      const d = sub(co, start.from);
      const k = 1 / (start.area * start.area);
      return [dot(cross(d, start.ahead), normal) * k, dot(cross(start.chord, d), normal) * k, dot(d, start.up)];
    });
    return (row) => parts.map(([c = 0, h = 0, u = 0]) => add(add(row.from, scale(row.chord, c)), add(scale(row.ahead, h), scale(row.up, u * Math.sqrt(row.area / start.area)))));
  };
  const [fromA, fromB] = [carry(a, rows[0]), carry(b, rows[nv])];
  return rows.slice(1, -1).map((row, j) => {
    const [below, above, t] = [fromA(row), fromB(row), f32((j + 1) / nv)];
    return below.map((p, i) => add(scale(p, 1 - t), scale(above[i] ?? p, t)));
  });
}

/** The face outside a border edge and which of its corners are at the edge's vertices */
interface Beside {
  face: BMFace;
  ends: [number, number];
}
/** What is outside each edge of a side. Where a vertex repeats, both corners are the one at it in the face of the edge it comes from */
function beside(bm: BMesh, own: BMVert[], { vs, from }: Side): (Beside | undefined)[] {
  return from.map((k, i) => {
    const [v, w, p, q] = [vs[i], vs[i + 1], own[k], own[k + 1]];
    const e = p && q && bm.edgeBetween(p, q);
    const face = e && bm.loopsOfEdge(e)[0]?.face;
    return face && v && w && { face, ends: [face.verts.indexOf(v), face.verts.indexOf(w)] };
  });
}

/**
 * What a corner of a new face has in a layer: blended from the faces outside its row and column. Where a side has none,
 * the opposite one's corners stand in, exchanged. At the grid's own corners the chain's face counts, at the first rail's end the rail's
 */
function cornerValue(near: Record<keyof Border, Beside | undefined>, layer: string, i: number, j: number, u: number, v: number): [number, number] | undefined {
  const pair = (one: Beside | undefined, two: Beside | undefined, k: number) => {
    const value = (own: Beside | undefined, other: Beside | undefined, n: number) => {
      const [from, corner] = own ? [own, own.ends[k]] : [other, other?.ends[1 - k]];
      return at(from?.face.uv.get(layer) ?? [], (corner ?? 0) * 2 + n);
    };
    return one || two ? (n: number): [number, number] => [value(one, two, n), value(two, one, n)] : undefined;
  };
  const [across, along] = [pair(near.a, near.b, i), pair(near.first, near.last, j)];
  if (!across && !along) return undefined;
  const of = (n: number): number => {
    const [c, r] = [across?.(n), along?.(n)];
    const byColumn = c && c[0] * (1 - v) + c[1] * v;
    const byRow = r && r[0] * (1 - u) + r[1] * u;
    if (byColumn === undefined || byRow === undefined) return byColumn ?? byRow ?? 0;
    const inside = u * (1 - u) + v * (1 - v);
    return inside ? (byColumn * u * (1 - u) + byRow * v * (1 - v)) / inside : u === 0 && v === 1 ? byRow : byColumn;
  };
  return [of(0), of(1)];
}
