// The parts of a Boolean's mesh that are inside out, which Blender counts as solid all the same
import { at, cross, dot, length, sub, type Vec3 } from './math';

/**
 * The triangles (each with its face) without the parts whose faces point inward: turned around, or left out for a mesh that
 * is taken away, where Blender cuts nothing for them. Such a part inside another is a hole and stays as it is. joined: the
 * vertex that stands for each at its place
 */
export function facingOut(co: number[], tris: number[], ids: number[], joined: (v: number) => number, cutter: boolean): { tris: number[]; ids: number[]; dropped: boolean } {
  const parent = Array.from({ length: co.length / 3 }, (_, v) => joined(v));
  const vert = (v: number): Vec3 => [at(co, v * 3), at(co, v * 3 + 1), at(co, v * 3 + 2)];
  const rootOf = (v: number) => {
    let r = v;
    for (let p = parent[r]; p !== undefined && p !== r; p = parent[r]) {
      parent[r] = parent[p] ?? p;
      r = p;
    }
    return r;
  };
  for (let i = 0; i < tris.length; i += 3) {
    const r = rootOf(at(tris, i));
    parent[rootOf(at(tris, i + 1))] = r;
    parent[rootOf(at(tris, i + 2))] = r;
  }
  // Six times each part's volume, and that of its pieces whichever way they face
  const volumes = new Map<number, number>();
  const sizes = new Map<number, number>();
  const corners = (i: number): [Vec3, Vec3, Vec3] => [vert(at(tris, i)), vert(at(tris, i + 1)), vert(at(tris, i + 2))];
  for (let i = 0; i < tris.length; i += 3) {
    const r = rootOf(at(tris, i));
    // From the part's own vertex, so that a part far from the origin keeps its digits
    const o = vert(r);
    const [a, b, c] = corners(i);
    const piece = dot(sub(a, o), cross(sub(b, o), sub(c, o)));
    volumes.set(r, (volumes.get(r) ?? 0) + piece);
    sizes.set(r, (sizes.get(r) ?? 0) + Math.abs(piece));
  }
  // How many times the other parts wind around a vertex of one, by the solid angles of their triangles
  const hole = (part: number) => {
    const o = vert(part);
    let turns = 0;
    for (let i = 0; i < tris.length; i += 3) {
      if (rootOf(at(tris, i)) === part) continue;
      const [a, b, c] = corners(i).map((p) => sub(p, o));
      if (!a || !b || !c) continue;
      const [la, lb, lc] = [length(a), length(b), length(c)];
      turns += Math.atan2(dot(a, cross(b, c)), la * lb * lc + dot(a, b) * lc + dot(b, c) * la + dot(c, a) * lb) / (2 * Math.PI);
    }
    return turns > 0.5;
  };
  const inward = new Set([...volumes].flatMap(([part, volume]) => (volume < -1e-6 * (sizes.get(part) ?? 0) && !hole(part) ? [part] : [])));
  if (!inward.size) return { tris, ids, dropped: false };
  const out: { tris: number[]; ids: number[]; dropped: boolean } = { tris: [], ids: [], dropped: cutter };
  ids.forEach((id, t) => {
    const [a, b, c] = [at(tris, t * 3), at(tris, t * 3 + 1), at(tris, t * 3 + 2)];
    const turn = inward.has(rootOf(a));
    if (turn && cutter) return;
    out.tris.push(a, turn ? c : b, turn ? b : c);
    out.ids.push(id);
  });
  return out;
}
