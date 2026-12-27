// A mesh, or points, with some points made one: each of what is left has the mean of what went into it
import { at } from '../../math';
import { edgeKey } from '../../mesh';
import { Mix, type Share } from '../curve-eval';
import { asVectors } from '../ops';
import { Cloud, type Attr, type GeoMesh } from '../set';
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

/** A face that comes back to a vertex, as the faces it falls into there: what is left when each ring that closes is taken off, then those rings */
function ringsOf(verts: number[]): number[][] {
  const rest: number[] = [];
  const closed: number[][] = [];
  for (const v of verts) {
    const back = rest.indexOf(v);
    if (back >= 0) closed.push(rest.splice(back));
    rest.push(v);
  }
  return [rest, ...closed];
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
  for (const [, of] of gathered(me.edges.length / 2, (e) => edgeKey(...ends(e)))) {
    const [a, b] = ends(at(of, 0));
    if (a !== b) out.edge(a, b, ...even(of));
  }
  // The rings that close come after all that is left of the faces
  const rest: { verts: number[]; from: number }[] = [];
  const closed: typeof rest = [];
  for (let f = 0; f < me.faceCount; f++) {
    // Corners that come together are one, the last with the first too
    const verts = me.faceVerts(f).map(place).filter((v, i, all) => !i || v !== all[i - 1]);
    while (verts.length > 1 && verts[0] === verts.at(-1)) verts.pop();
    const [first = [], ...others] = ringsOf(verts);
    rest.push({ verts: first, from: f });
    closed.push(...others.map((ring) => ({ verts: ring, from: f })));
  }
  const seen = new Set<string>();
  for (const { verts, from } of [...rest, ...closed]) {
    const key = ringKey(verts);
    if (verts.length < 3 || seen.has(key)) continue;
    seen.add(key);
    const own = cornersOf(me, from);
    out.face(verts, verts.map((v) => even(own.filter((l) => place(at(me.loopVert, l)) === v))), from);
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
  const mean = (name: string, a: Attr): Attr => (name === 'id' ? first.of(a) : a.t === 'BOOLEAN' ? { ...a, a: anyOf(mix, a) } : a.t === 'ROTATION' ? { ...a, a: asVectors(a, (v) => mix.of(v).a) } : mix.of(a));
  return new Cloud(mix.n, new Map([...points.attrs].map(([name, a]) => [name, mean(name, a)])));
}
