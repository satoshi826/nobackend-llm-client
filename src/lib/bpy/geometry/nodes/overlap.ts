// Whether the closed bodies of one mesh run into each other, which a Boolean cannot take as one shape
import { add, at, cross, dot, f32, length, normalize, scale, sub, type Vec3 } from '../../math';
import { MeshData } from '../../mesh';
import { TriTree } from '../../tri-tree';

interface Body {
  me: MeshData;
  tree: TriTree;
  /** Its faces point out: a hollow in a body has them the other way */
  out: boolean;
}

/** The parts of a mesh that hang together, vertices at one place counted as one */
function bodiesOf(me: MeshData): Body[] {
  const root = new Map<string, string>();
  const find = (k: string): string => {
    let r = k;
    for (let up = root.get(r); up !== undefined && up !== r; up = root.get(r)) r = up;
    root.set(k, r);
    return r;
  };
  const keys = Array.from({ length: me.vertCount }, (_, v) => me.vert(v).map(f32).join());
  const all = Array.from({ length: me.faceCount }, (_, f) => me.faceVerts(f));
  const keyOf = (v = 0): string => keys[v] ?? '';
  for (const [first, ...rest] of all) for (const v of rest) root.set(find(keyOf(v)), find(keyOf(first)));
  const faces = new Map<string, number[][]>();
  for (const f of all) {
    const k = find(keyOf(f[0]));
    const have = faces.get(k);
    if (have) have.push(f);
    else faces.set(k, [f]);
  }
  return [...faces.values()].map((fs) => {
    const own = new Map([...new Set(fs.flat())].map((v, i) => [v, i]));
    const part = new MeshData();
    for (const v of own.keys()) part.addVert(...me.vert(v));
    part.addFaces(fs.map((f) => f.map((v) => own.get(v) ?? 0)));
    const tree = new TriTree(part);
    const volume = tree.faceOf.reduce((sum, _, t) => {
      const [a, b, c] = tree.corners(t);
      return sum + dot(a, cross(b, c));
    }, 0);
    return { me: part, tree, out: volume > 0 };
  });
}

// A way that no edge of a made shape runs
const WAY: Vec3 = normalize([0.5312, 0.3271, 0.7815]);

/** touching: whether it is enough that they touch */
export function overlapping(me: MeshData, touching: boolean): boolean {
  const bodies = bodiesOf(me);
  return bodies.some((body) => {
    const others = bodies.filter((b) => b !== body);
    if (!others.length) return false;
    for (let e = 0; e < body.me.edges.length / 2; e++) {
      const [a, b] = [body.me.vert(at(body.me.edges, e * 2)), body.me.vert(at(body.me.edges, e * 2 + 1))];
      const size = length(sub(b, a));
      const way = normalize(sub(b, a));
      const slack = (touching ? -1e-4 : 1e-4) * size;
      if (others.some((o) => o.tree.ahead(add(a, scale(way, slack)), way, size - 2 * slack).tri >= 0)) return true;
    }
    // Of bodies that do not cross, one lies in another or beside it: a full one belongs in no other, a hollow in one
    const from = body.me.vert(0);
    const within = others.reduce((n, o) => {
      const { tri } = o.tree.ahead(from, WAY, Infinity);
      return n + (tri >= 0 && dot(o.tree.normal(tri), WAY) > 0 === o.out ? (o.out ? 1 : -1) : 0);
    }, 0);
    return within !== (body.out ? 0 : 1);
  });
}

/** Whether a face of one mesh lies on a face of another, by the boxes around them */
export function flush(meshes: MeshData[]): boolean {
  const size = Math.max(1e-9, ...meshes.flatMap((me) => Array.from(me.co, Math.abs)));
  const planes = new Map<string, { of: number; lo: Vec3; hi: Vec3 }[]>();
  return meshes.some((me, of) =>
    me.faceNormals().some((n, f) => {
      const places = me.faceVerts(f).map((v) => me.vert(v));
      const lead = n.find((x) => Math.abs(x) > 1e-3) ?? 1;
      const way = scale(n, Math.sign(lead));
      const [first = [0, 0, 0]] = places;
      // Moved off the round numbers, where rounding would part what is equal
      const key = [...way.map((x) => x * 1e4), (dot(first, way) / size) * 1e4].map((x) => Math.floor(x + 0.137)).join();
      const along = (pick: (...x: number[]) => number): Vec3 => [pick(...places.map((p) => p[0])), pick(...places.map((p) => p[1])), pick(...places.map((p) => p[2]))];
      const box = { of, lo: along(Math.min), hi: along(Math.max) };
      const there = planes.get(key) ?? [];
      planes.set(key, [...there, box]);
      // Only where they share more than an edge: along at least two axes
      return there.some((o) => o.of !== of && [0, 1, 2].filter((k) => Math.min(at(o.hi, k), at(box.hi, k)) - Math.max(at(o.lo, k), at(box.lo, k)) > 1e-5 * size).length >= 2);
    })
  );
}
