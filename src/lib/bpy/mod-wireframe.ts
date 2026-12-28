// The Wireframe modifier: each face edge becomes a beam. Every vertex of a face gets one point under it and one over it
// along its normal, every corner one point inside its face, and with use_boundary every vertex on an open edge one point
// outside; each side of each face edge is a quad from these, with the face's material, shading and the corners' UVs
import { groupLayer } from './carry';
import { UvLayer } from './columns';
import { add, angle, at, cross, dot, f32, normalize, scale, sub, type Vec3 } from './math';
import { MeshData, UNMARKED } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { Edges } from './rows';
import { Sides } from './sides';

/** How much each vertex's thickness is scaled: by its group and, with use_relative_offset, the mean length of its edges, of which one to a vertex on no face counts as 0 long */
function factors(me: MeshData, s: Settings): number[] {
  const group = me.uvLayers.find((l) => l.name === groupLayer({ id: 0, name: s.str('vertex_group') }));
  const out = Array.from({ length: me.vertCount }, () => 1);
  if (group) {
    const least = s.num('thickness_vertex_group');
    const weights = Array.from({ length: me.vertCount }, () => 0);
    me.loopVert.forEach((v, l) => (weights[v] = at(group.uv, l * 2)));
    weights.forEach((w, v) => (out[v] = least + (1 - least) * (s.bool('invert_vertex_group') ? 1 - w : w)));
  }
  if (s.bool('use_relative_offset')) {
    const sum = Array.from({ length: me.vertCount }, () => 0);
    const count = Array.from({ length: me.vertCount }, () => 0);
    const onFace = new Set(me.loopVert);
    for (let e = 0; e < me.edges.length; e += 2) {
      const ends = [at(me.edges, e), at(me.edges, e + 1)];
      const long = ends.every((v) => onFace.has(v)) ? Math.hypot(...sub(me.vert(at(ends, 0)), me.vert(at(ends, 1)))) : 0;
      for (const v of ends) {
        sum[v] = at(sum, v) + long;
        count[v] = at(count, v) + 1;
      }
    }
    return out.map((f, v) => f * (at(sum, v) / (at(count, v) || 1)));
  }
  return out;
}

/** An open edge as one of its vertices sees it: the way to the other, the way out of its face, and that face's normal */
interface OpenEdge {
  away: Vec3;
  out: Vec3;
  normal: Vec3;
}
/** The least a sine or a cosine counts as, so that no point goes endlessly far */
const LEAST = 1e-7;

export function wireframe(me: MeshData, s: Settings, ctx: EvalContext): MeshData {
  const even = s.bool('use_even_offset');
  const offset = s.num('offset');
  const normals = me.vertexNormals();
  const thick = factors(me, s).map((f) => (f * s.num('thickness')) / 2);
  const faces = Array.from({ length: me.faceCount }, (_, f) => me.faceVerts(f));
  const onFace = new Set(me.loopVert);
  const sides = new Sides(me);
  const boundary = (a: number, b: number) => s.bool('use_boundary') && sides.usesOf(a, b) === 1;
  // The open edges at each vertex, in the mesh's order. Where faces only touch at a vertex it has more than two
  const open = new Map<number, OpenEdge[]>();
  for (let e = 0; e < me.edges.length; e += 2) {
    const [p, q] = [at(me.edges, e), at(me.edges, e + 1)];
    if (!boundary(p, q)) continue;
    const corner = at(sides.first, sides.edges.at(p, q));
    const [a, b] = at(me.loopVert, corner) === p ? [p, q] : [q, p];
    const [way, normal] = [normalize(sub(me.vert(b), me.vert(a))), me.faceNormal(at(sides.faceOf, corner))];
    const out = normalize(cross(way, normal));
    open.set(a, [...(open.get(a) ?? []), { away: way, out, normal }]);
    open.set(b, [...(open.get(b) ?? []), { away: scale(way, -1), out, normal }]);
  }

  // Without use_replace the beams join the mesh as it is
  const out = s.bool('use_replace') ? Object.assign(new MeshData(), { uvLayers: me.uvLayers.map((l) => new UvLayer(l.name)), activeUv: me.activeUv, renderUv: me.renderUv }) : Object.assign(me.copy(), { select: undefined, customNormals: [] });
  const point = (v: number, way: Vec3, along: number): number => {
    const n = normals[v] ?? [0, 0, 1];
    const p = add(add(me.vert(v), scale(way, at(thick, v))), scale(n, along * at(thick, v)));
    out.addVert(f32(p[0]), f32(p[1]), f32(p[2]));
    return out.vertCount - 1;
  };
  const rails = new Map<number, [number, number]>();
  for (let v = 0; v < me.vertCount; v++) if (onFace.has(v)) rails.set(v, [point(v, [0, 0, 0], offset - 1), point(v, [0, 0, 0], offset + 1)]);

  /** The point outside an open edge's vertex: across its first two open edges, in the mean of their faces' planes, or across the only one */
  const outer = new Map<number, number>();
  const outside = (v: number): number => {
    const found = outer.get(v);
    if (found !== undefined) return found;
    const [one, two] = open.get(v) ?? [];
    if (!one) return at(rails.get(v) ?? [], 0);
    // In along the first and on along the second
    const came = scale(one.away, -1);
    const on = two?.away ?? came;
    const normal = normalize(add(one.normal, two?.normal ?? [0, 0, 0]));
    let across = normalize(cross(normalize(add(came, on)), normal));
    if (dot(across, add(one.out, two?.out ?? [0, 0, 0])) < 0) across = scale(across, -1);
    // How far the two turn from each other in that plane says how much longer it has to be
    const flat = (way: Vec3): Vec3 => sub(way, scale(normal, dot(way, normal)));
    const by = even ? 1 / Math.max(LEAST, Math.cos(angle(flat(came), flat(on)) / 2)) : 1;
    const made = point(v, scale(across, by), offset);
    outer.set(v, made);
    return made;
  };
  /** The point inside a face's corner: along its bisector */
  const inside = (f: number, i: number): number => {
    const vs = faces[f] ?? [];
    const v = at(vs, i);
    const a = normalize(sub(me.vert(at(vs, (i + vs.length - 1) % vs.length)), me.vert(v)));
    const b = normalize(sub(me.vert(at(vs, (i + 1) % vs.length)), me.vert(v)));
    const inward = cross(me.faceNormal(f), sub(b, a));
    let way = normalize(add(a, b));
    if (!way.some((x) => Math.abs(x) > 1e-4)) way = normalize(inward);
    else if (dot(way, inward) < 0) way = scale(way, -1);
    const by = even ? 1 / Math.max(LEAST, Math.sin(angle(a, b) / 2)) : 1;
    return point(v, scale(way, by), offset);
  };

  const slots = ctx.slotsOf(me).length;
  const shift = s.num('material_offset');
  const creased = new Edges();
  const crease = (...edges: [number, number][]): void => edges.forEach(([a, b]) => creased.of(a, b));
  const layers = me.uvLayers;
  for (const [f, vs] of faces.entries()) {
    const n = vs.length;
    const inner: number[] = [];
    const corners: number[] = [];
    // The inner points, and the outer ones, in the order the corners come to them
    for (let i = 0; i < n; i++) {
      inner.push(inside(f, i));
      if (boundary(at(vs, i), at(vs, (i + 1) % n))) corners.push(outside(at(vs, i)), outside(at(vs, (i + 1) % n)));
    }
    const material = Math.max(0, Math.min(Math.max(0, slots - 1), at(me.materialIndex, f) + shift));
    const start = at(me.loopStart, f);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const [a, b] = [at(vs, i), at(vs, j)];
      const [lowA, highA] = rails.get(a) ?? [0, 0];
      const [lowB, highB] = rails.get(b) ?? [0, 0];
      // A quad, and the corner of the face whose data each of its corners has
      const quad = (verts: number[], from: number[]) => {
        out.addFace(verts, me.sharpFace[f], material);
        layers.forEach((l, k) => out.uvLayers[k]?.add(...from.flatMap((c) => [at(l.uv, (start + c) * 2), at(l.uv, (start + c) * 2 + 1)])));
      };
      const [p, q] = [at(inner, i), at(inner, j)];
      quad([p, q, lowB, lowA], [i, j, j, i]);
      quad([q, p, highA, highB], [j, i, i, j]);
      crease([p, lowA], [p, highA]);
      if (!boundary(a, b)) continue;
      const [x, y] = [outside(a), outside(b)];
      quad([y, x, lowA, lowB], [j, i, i, j]);
      quad([x, y, highB, highA], [i, j, j, i]);
      crease([x, lowA], [x, highA], [y, lowB], [y, highB]);
    }
  }
  out.calcEdges();
  if (s.bool('use_crease')) out.markEdges((a, b) => (creased.has(a, b) ? { ...UNMARKED, crease: s.num('crease_weight') } : undefined));
  out.fitAttributes();
  return out;
}
