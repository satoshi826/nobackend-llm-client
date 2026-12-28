// A mesh, or points, with some points made one: each of what is left has the mean of what went into it
import { at } from '../../math';
import { Edges } from '../../rows';
import { Mix, type Share } from '../curve-eval';
import { asBytes, asVectors, wholeIds } from '../ops';
import { Cloud, isOne, oneFor, type Attr, type GeoMesh, type Row } from '../set';
import { mixedMatrices } from './matrices';
import { cornersOf } from './mesh-ops';
import { anyOf, Remade } from './remade';

const even = (of: number[]): Share[] => of.map((i): Share => [i, 1 / of.length]);
/** The numbers of the elements that go to the same place, by it */
function gathered(n: number, to: (i: number) => number): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const have = out.get(to(i));
    if (have) have.push(i);
    else out.set(to(i), [i]);
  }
  return out;
}

/** A face that comes back to a vertex, as the faces it falls into there. The first is what is left when each ring that closes
 * is taken off, or the ring that leaves too little; the rings that are faces of their own follow */
function ringsOf(verts: number[]): number[][] {
  const from = verts.findIndex((v, i) => verts.includes(v, i + 1));
  if (from < 0) return [verts];
  const to = verts.indexOf(at(verts, from), from + 1);
  const [ring, rest] = [verts.slice(from, to), [...verts.slice(0, from), ...verts.slice(to)]];
  if (rest.length < 3) return ringsOf(ring);
  const [first = [], ...later] = ringsOf(rest);
  return [first, ...(ring.length < 3 ? [] : ringsOf(ring)), ...later];
}
/** A face by its corners whichever it starts from and whichever way it runs */
function ringKey(verts: number[]): string {
  const from = verts.indexOf(Math.min(...verts));
  const around = [...verts.slice(from), ...verts.slice(0, from)];
  const back = [at(around, 0), ...around.slice(1).reverse()];
  return (at(around, 1) < at(back, 1) ? around : back).join(',');
}

/** map: for each vertex the one it goes to, which goes to itself. Of edges and faces that become the same the first is kept */
export function mergedMesh(mesh: GeoMesh, map: number[]): GeoMesh {
  const { me } = mesh;
  const sets = gathered(me.vertCount, (v) => at(map, v));
  const now = new Map([...sets.keys()].sort((a, b) => a - b).map((v, i): [number, number] => [v, i]));
  const place = (v: number): number => now.get(at(map, v)) ?? 0;
  const out = new Remade(mesh, true);
  for (const v of now.keys()) out.vert(...even(sets.get(v) ?? []));
  const ends = (e: number): [number, number] => [place(at(me.edges, e * 2)), place(at(me.edges, e * 2 + 1))];
  const edges = new Edges();
  for (const [, of] of gathered(me.edges.length / 2, (e) => edges.of(...ends(e)))) {
    const [a, b] = ends(at(of, 0));
    if (a !== b) out.edge(a, b, ...even(of));
  }
  // The rings that become faces come after all the others, and have nothing of their face but its corners
  const rest: { verts: number[]; from: number; like?: number }[] = [];
  const closed: typeof rest = [];
  for (let f = 0; f < me.faceCount; f++) {
    // Corners that come together are one, the last with the first too
    const verts = me.faceVerts(f).map(place).filter((v, i, all) => !i || v !== all[i - 1]);
    while (verts.length > 1 && verts[0] === verts.at(-1)) verts.pop();
    const [first = [], ...others] = ringsOf(verts);
    rest.push({ verts: first, from: f, like: f });
    closed.push(...others.map((ring) => ({ verts: ring, from: f })));
  }
  const seen = new Set<string>();
  for (const { verts, from, like } of [...rest, ...closed]) {
    const key = ringKey(verts);
    if (verts.length < 3 || seen.has(key)) continue;
    seen.add(key);
    const own = cornersOf(me, from);
    out.face(verts, verts.map((v) => even(own.filter((l) => place(at(me.loopVert, l)) === v))), like);
  }
  return out.done();
}

/** The same of points; takes: whether a point is among those looked at, which come after the others. A point keeps the id of its first */
export function mergedCloud(points: Cloud, map: number[], takes: (i: number) => boolean): Cloud {
  const sets = [...gathered(points.n, (i) => at(map, i))].sort(([p], [q]) => Number(takes(p)) - Number(takes(q)) || p - q);
  const [mix, first] = [new Mix(), new Mix()];
  for (const [, of] of sets) {
    mix.add(...even(of));
    first.add([at(of, 0), 1]);
  }
  const mean = (a: Attr): Row => {
    if (isOne(a)) return oneFor(a, mix.n);
    if (a.t === 'BOOLEAN') return anyOf(mix, a);
    if (a.t === 'ROTATION') return asVectors(a, (v) => mix.of(v).a);
    if (a.as === 'BYTE_COLOR') return asBytes(a, (bytes) => mix.of(bytes).a);
    if (a.t !== 'MATRIX') return mix.of(a, () => 64).a;
    // A matrix comes out without its shear, but for a point not looked at
    const row = mixedMatrices(a.a, (t, part) => mean({ ...a, t, a: part }));
    sets.forEach(([p], i) => takes(p) || row.set(a.a.subarray(p * 16, p * 16 + 16), i * 16));
    return row;
  };
  return new Cloud(mix.n, new Map([...points.attrs].map(([name, a]) => [name, name === 'id' && wholeIds(points.attrs) ? first.of(a) : { ...a, a: mean(a) }])));
}
