// Subdivide Mesh and Subdivision Surface: every edge in 2, 4, 8… parts and every face in a grid of quads, in the order
// Blender's subdivision makes them. The smooth surface's places come from the modifier (mod-subsurf.ts)
import { CREASE_VERT } from '../../attributes';
import { UvLayer } from '../../columns';
import { add, at, scale, sub, type Vec3 } from '../../math';
import { edgeKey, type MeshData } from '../../mesh';
import { subdivided } from '../../mod-subsurf';
import { unsupported } from '../../scene';
import type { Share } from '../curve-eval';
import { ctxOf, pick } from '../field';
import type { NodeCall, NodeFn } from '../node';
import { GeoMesh, type Comp } from '../set';
import { meshNode } from './mesh-ops';
import { Remade, type How } from './remade';

/** A place in a face: shares of corners */
type Place = Share[];
/** Per corner of the divided mesh, the old corners it lies between */
export type Places = Place[];

/** The places of a grid between four, of h steps each way: from the first towards the second in x, towards the last in y */
function between(four: [Place, Place, Place, Place], h: number, x: number, y: number): Place {
  const out = new Map<number, number>();
  [(h - x) * (h - y), x * (h - y), x * y, (h - x) * y].forEach((w, i) => {
    for (const [c, share] of w ? (four[i] ?? []) : []) out.set(c, (out.get(c) ?? 0) + (share * w) / (h * h));
  });
  return [...out];
}

/** half: this is the first step of a further one, where every edge is divided alike. The middle of an edge is there twice then,
 * from either end, as a rotation half the way from one to another comes out turned over from the other side */
export function divided(mesh: GeoMesh, level: number, half = false): { mesh: GeoMesh; places: Places } {
  const { me } = mesh;
  const N = 2 ** level;
  // Blender divides a face that is no quad once, whole numbers rounded, and takes the rest from that
  const once = !half && me.loopTotal.some((n) => n !== 4) ? divided(mesh, 1, true) : undefined;
  const src = once?.mesh ?? mesh;
  const out = new Remade(src, true);
  for (let v = 0; v < me.vertCount; v++) out.vert([v, 1]);
  const edgeOf = new Map<number, number>();
  const ends = (e: number): [number, number] => [at(me.edges, e * 2), at(me.edges, e * 2 + 1)];
  for (let e = 0; e < me.edges.length / 2; e++) edgeOf.set(edgeKey(...ends(e)), e);
  // An edge is divided as the first face on it is
  const inQuad: (boolean | undefined)[] = [];
  me.loopTotal.forEach((n, f) => {
    const verts = me.faceVerts(f);
    verts.forEach((v, k) => {
      const e = edgeOf.get(edgeKey(v, at(verts, (k + 1) % n)));
      if (e !== undefined) inQuad[e] ??= n === 4;
    });
  });
  /** In the first step's mesh, the middle of edge e from one of its ends */
  const middleFrom = (e: number, a: number): number => me.vertCount + 2 * e + (ends(e)[0] === a ? 0 : 1);
  // The points on edge e are those from first[e] on, along it
  const first: number[] = [];
  for (let e = 0; e < me.edges.length / 2; e++) {
    const [a, b] = ends(e);
    for (let i = 1; i < N; i++) {
      const t = i / N;
      const line: Share[] = [[a, 1 - t], [b, t]];
      const v = inQuad[e] && !half ? out.vertOf({ of: line, how: 'FOUR' }) : !once || inQuad[e] === undefined ? out.vertOf({ of: line, how: 'TWO' }) : out.vertOf({ of: t <= 0.5 ? [[a, 1 - 2 * t], [middleFrom(e, a), 2 * t]] : [[middleFrom(e, b), 2 - 2 * t], [b, 2 * t - 1]], how: 'FOUR' });
      if (i === 1) first[e] = v;
      if (half) out.vertOf({ of: [[b, t], [a, 1 - t]], how: 'TWO' });
    }
  }
  /** The point i steps from one end of an edge to the other */
  const along = (a: number, b: number, i: number): number => {
    const e = edgeOf.get(edgeKey(a, b)) ?? 0;
    return i === 0 ? a : i === N ? b : half ? middleFrom(e, a) : at(first, e) + (ends(e)[0] === a ? i : N - i) - 1;
  };
  first.forEach((_, e) => {
    const [a, b] = ends(e);
    for (let i = 0; i < N; i++) out.edge(along(a, b, i), along(a, b, i + 1), [once ? 2 * e : e, 1]);
  });
  const lines: [number, number][] = [];
  const faces: { from: number; verts: number[]; places: Place[]; howOf: (of: Place) => How | undefined }[] = [];
  me.loopStart.forEach((s, f) => {
    const verts = me.faceVerts(f);
    const n = verts.length;
    // A face that is no quad is divided once by the middles of its sides and its own
    const howOf = (of: Place): How | undefined => {
      if (!half || (n === 4 && of.length > 1)) return 'FOUR';
      return of.length > 2 ? 'MIDDLE' : of.length === 2 ? 'TWO' : undefined;
    };
    const corner = (k: number): number => (k + n) % n;
    const onSide = (k: number, i: number): number => along(at(verts, corner(k)), at(verts, corner(k + 1)), i);
    const inner = (place: Place): number => out.vertOf({ of: place.map(([c, w]) => [at(src.me.loopVert, c), w]), how: howOf(place) });
    const cells = (vert: (x: number, y: number) => number, place: (x: number, y: number) => Place) => (x: number, y: number) => {
      const square = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]] as const;
      faces.push({ howOf, from: once ? s : f, verts: square.map(([i, j]) => vert(i, j)), places: square.map(([i, j]) => place(i, j)) });
    };
    if (n === 4) {
      // Divided once, the k-th of its four faces has its k-th corner as its own k-th
      const own = (k: number): Place => [[once ? 4 * (s + k) + k : s + k, 1]];
      const place = (x: number, y: number) => between([own(0), own(1), own(2), own(3)], N, x, y);
      const start = inner(place(1, 1));
      for (let i = 1; i < (N - 1) ** 2; i++) inner(place(1 + (i % (N - 1)), 1 + Math.floor(i / (N - 1))));
      const vert = (x: number, y: number): number => (y === 0 ? onSide(0, x) : x === N ? onSide(1, y) : y === N ? onSide(2, N - x) : x === 0 ? onSide(3, N - y) : start + (y - 1) * (N - 1) + x - 1);
      for (let y = 1; y < N; y++) {
        for (let x = 1; x < N - 1; x++) lines.push([vert(x, y), vert(x + 1, y)]);
        for (let x = 1; x < N && y < N - 1; x++) lines.push([vert(x, y), vert(x, y + 1)]);
      }
      for (let i = 1; i < N; i++) lines.push([vert(i, 0), vert(i, 1)]);
      for (let i = 1; i < N; i++) lines.push([vert(N, i), vert(N - 1, i)]);
      for (let i = 1; i < N; i++) lines.push([vert(N - i, N), vert(N - i, N - 1)]);
      for (let i = 1; i < N; i++) lines.push([vert(0, N - i), vert(1, N - i)]);
      const cell = cells(vert, place);
      // The cells inside, then those around, from the first corner on
      for (let y = 1; y < N - 1; y++) for (let x = 1; x < N - 1; x++) cell(x, y);
      for (let x = 0; x < N; x++) cell(x, 0);
      for (let y = 1; y < N; y++) cell(N - 1, y);
      for (let x = N - 2; x >= 0; x--) cell(x, N - 1);
      for (let y = N - 2; y > 0; y--) cell(0, y);
      return;
    }
    // Any other face: a grid at each corner, to the middles of its two sides and that of the face
    const h = N / 2;
    const all = verts.map((_, k): Share => [s + k, 1 / n]);
    const side = (k: number): Place => [[s + corner(k), 0.5], [s + corner(k + 1), 0.5]];
    const four = (k: number): [Place, Place, Place, Place] => {
      const own = (i: number): Place => [[4 * (s + k) + i, 1]];
      return once ? [own(0), own(1), own(2), own(3)] : [[[s + k, 1]], side(k), all, side(k - 1)];
    };
    const place = (k: number) => (x: number, y: number) => between(four(k), h, x, y);
    const middle = inner(four(0)[2]);
    verts.forEach((_, k) => {
      for (let y = 1; y < h; y++) for (let x = 1; x <= h; x++) inner(place(k)(x, y));
    });
    const vert = (k: number) => (x: number, y: number): number =>
      y === 0 ? onSide(k, x) : x === 0 ? along(at(verts, k), at(verts, corner(k - 1)), y) : x === h && y === h ? middle : y === h ? vert(corner(k - 1))(h, x) : middle + 1 + (k * (h - 1) + y - 1) * h + x - 1;
    const sides = verts.map((_, k) => k);
    for (const k of sides) for (let y = 1; y < h; y++) {
      for (let x = 1; x < h; x++) lines.push([vert(k)(x, y), vert(k)(x + 1, y)]);
      for (let x = 1; x <= h && y < h - 1; x++) lines.push([vert(k)(x, y), vert(k)(x, y + 1)]);
    }
    for (const k of sides) for (let y = 1; y < h; y++) lines.push([vert(k)(h, y), vert(corner(k + 1))(y, h - 1)]);
    if (h > 1) for (const k of sides) lines.push([middle, vert(k)(h, h - 1)]);
    for (const k of sides) {
      for (let x = 1; x <= h; x++) lines.push([vert(k)(x, 0), vert(k)(x, 1)]);
      for (let y = 1; y < h; y++) lines.push([vert(k)(0, y), vert(k)(1, y)]);
    }
    const cell = sides.map((k) => cells(vert(k), place(k)));
    for (const k of sides) for (let y = 1; y < h - 1; y++) for (let x = 1; x < h; x++) cell[k]?.(x, y);
    for (const k of sides) for (let x = 1; x < h - 1; x++) cell[corner(k + 1)]?.(x, h - 1);
    if (h > 1) for (const k of sides) cell[k]?.(h - 1, h - 1);
    for (const k of sides) {
      for (let x = 0; x < h; x++) cell[k]?.(x, 0);
      for (let y = 1; y < h; y++) cell[k]?.(0, y);
    }
  });
  for (const [a, b] of lines) out.edge(a, b);
  for (const { from, verts, places, howOf } of faces) out.face(verts, places.map((of) => ({ of, how: howOf(of) })), from);
  const places = faces.flatMap((f) => f.places);
  // What was a share of the once divided mesh's corners is one of the old corners
  return { mesh: out.done(), places: once ? places.map((p) => p.flatMap(([c, w]) => (once.places[c] ?? []).map(([o, part]): Share => [o, part * w]))) : places };
}

/** Puts the points of the edges without a face, which are divided to n parts each, on a smooth line through them. It bends at a vertex
 * with two such edges and no other, and goes straight into any other end */
function curved(me: MeshData, n: number, co: Float32Array): void {
  const facesAt = me.facesByEdge();
  const others = Array.from({ length: me.vertCount }, (): number[] => []);
  me.edges.forEach((v, i) => others[v]?.push(at(me.edges, i ^ 1)));
  const next = (v: number, from: number): Vec3 => {
    const [a, b, more] = others[v] ?? [];
    const on = a === from ? b : a;
    return on === undefined || b === undefined || more !== undefined ? sub(scale(me.vert(v), 2), me.vert(from)) : me.vert(on);
  };
  for (let e = 0; e < me.edges.length / 2; e++) {
    if (facesAt[e]?.length) continue;
    const [a, b] = [at(me.edges, e * 2), at(me.edges, e * 2 + 1)];
    const four = [next(a, b), me.vert(a), me.vert(b), next(b, a)];
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const w = [(1 - t) ** 3 / 6, (3 * t ** 3 - 6 * t ** 2 + 4) / 6, (-3 * t ** 3 + 3 * t ** 2 + 3 * t + 1) / 6, t ** 3 / 6];
      const v = i === 0 ? a : i === n ? b : me.vertCount + e * (n - 1) + i - 1;
      co.set(four.reduce((sum, p, k) => add(sum, scale(p, at(w, k))), [0, 0, 0]), v * 3);
    }
  }
}

/** Subdivision Surface: the same elements and values as Subdivide Mesh, but for the places and the UVs, which are the modifier's */
function smoothed(c: NodeCall, mesh: GeoMesh, level: number): GeoMesh {
  const { me } = mesh;
  const uvSmooth = c.text('UV Smooth');
  const uvs = [...mesh.attrs].filter(([, a]) => a.domain === 'CORNER' && a.as === 'FLOAT2');
  if (uvs.length && uvSmooth !== 'None' && uvSmooth !== 'Keep Boundaries') throw unsupported(`UV Smooth '${uvSmooth}' of the Subdivision Surface node, on a mesh with a UV map`, 'Use Keep Boundaries or None.');
  const own = new GeoMesh(me).copy().me;
  const comp: Comp = { k: 'MESH', mesh };
  const crease = c.field('Edge Crease').at(ctxOf(comp, 'EDGE'));
  own.crease = Array.from({ length: me.edges.length / 2 }, (_, e) => pick(crease, e));
  const points = c.field('Vertex Crease').at(ctxOf(comp, 'POINT'));
  // A vertex of a face that an edge without a face ends at stays where it is
  const facesAt = me.facesByEdge();
  const held = new Set(Array.from(me.edges).filter((_, i) => !facesAt[i >> 1]?.length));
  own.attributes = [{ name: CREASE_VERT, type: 'FLOAT', domain: 'POINT', v: Array.from({ length: me.vertCount }, (_, v) => (held.has(v) ? 1 : pick(points, v))) }];
  // Its elements come in another order: a corner carries its face and its place there along, on a circle round it
  const spots = Array.from(me.loopFaces(), (f, l): [number, number] => {
    const turn = (2 * Math.PI * (l - at(me.loopStart, f))) / at(me.loopTotal, f);
    return [Math.cos(turn), Math.sin(turn)];
  });
  const layer = (name: string, uv: ArrayLike<number>): UvLayer => new UvLayer(name, Array.from(uv));
  own.uvLayers = [layer('\0face', Array.from(me.loopFaces()).flatMap((f) => [f, 0])), layer('\0spot', spots.flat()), ...uvs.map(([name, a]) => layer(name, Array.from({ length: me.loopCount * 2 }, (_, i) => at(a.a, (i >> 1) * 3 + (i % 2)))))];
  const round = subdivided(own, { levels: level, simple: false, uvSmooth: uvSmooth === 'None' ? 'NONE' : 'PRESERVE_BOUNDARIES', boundarySmooth: c.text('Boundary Smooth') === 'Keep Corners' ? 'PRESERVE_CORNERS' : 'ALL', useLimit: c.bool('Limit Surface'), quality: Math.max(1, c.int('Quality')), useCreases: true }, own);
  // A little off, for the many places that would lie halfway between two numbers
  const key = (f: number, x: number, y: number): string => `${f} ${Math.round(x * 1e4 + 0.137)} ${Math.round(y * 1e4 + 0.137)}`;
  const [faceAt, spotAt, ...uvAt] = round.uvLayers.map((l) => l.uv);
  const cornerAt = new Map(Array.from({ length: round.loopCount }, (_, l): [string, number] => [key(at(faceAt ?? [], l * 2), at(spotAt ?? [], l * 2), at(spotAt ?? [], l * 2 + 1)), l]));
  const { mesh: out, places } = divided(mesh, level);
  const co = Float32Array.from(out.me.co);
  curved(me, 2 ** level, co);
  const faceOf = me.loopFaces();
  const rows = uvs.map(([name]) => out.attrs.get(name)?.a);
  places.forEach((place, l) => {
    const [x, y] = [0, 1].map((k) => place.reduce((sum, [o, w]) => sum + w * (spots[o]?.[k] ?? 0), 0));
    const from = cornerAt.get(key(at(faceOf, place[0]?.[0] ?? 0), x ?? 0, y ?? 0)) ?? 0;
    co.set(round.vert(at(round.loopVert, from)), at(out.me.loopVert, l) * 3);
    rows.forEach((row, i) => row?.set([at(uvAt[i] ?? [], from * 2), at(uvAt[i] ?? [], from * 2 + 1)], l * 3));
  });
  out.me.co = co;
  return out;
}

export const SUBDIVIDE_NODES: Record<string, NodeFn> = {
  GeometryNodeSubdivideMesh: (c) => {
    const level = c.int('Level');
    return { Mesh: meshNode(c, 'Mesh', (m) => (level > 0 ? divided(m, level).mesh : m)) };
  },
  GeometryNodeSubdivisionSurface: (c) => {
    const level = c.int('Level');
    return { Mesh: meshNode(c, 'Mesh', (m) => (level > 0 ? smoothed(c, m, level) : m)) };
  }
};
