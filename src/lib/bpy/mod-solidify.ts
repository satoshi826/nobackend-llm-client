// The Solidify modifier, simple (EXTRUDE) mode: each vertex gets a copy along its normal, the original moved by
// thickness·(offset+1)/2 and the copy by thickness·(offset−1)/2 (swapped when the normals flip or the thickness is negative, not both;
// with even thickness, farther where the walls would else be thinner). The
// copies make a shell with the faces reversed, and each edge of a single face gets a rim face joining it to its copy. A
// vertex group makes it thinner, down to the share of the thickness outside the group; the copies and the vertices of the
// rim may be put in groups of their own. With thickness_clamp no vertex goes too far beside short edges,
// and with rim only there is no shell: just the rim and the copies it needs
import { faceless, groupLayer } from './carry';
import { UvLayer } from './columns';
import { groupNamed, influence } from './influence';
import { add, angle, at, dot, length, normalize, scale, sub, UP, type Vec3 } from './math';
import { MeshData } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { unsupported, type Obj } from './scene';
import { Sides } from './sides';

export function solidify(me: MeshData, s: Settings, ctx: EvalContext, _o: Obj, { groups }: MeshData): MeshData {
  const n = me.vertCount;
  const t = s.num('thickness');
  const ofs = s.num('offset');
  let ofKept = (ofs + 1) / 2;
  let ofCopy = (ofs - 1) / 2;
  // A negative thickness grows to the other side, so the two trade places to keep the shell facing out
  if (s.bool('use_flip_normals') !== t < 0) [ofKept, ofCopy] = [ofCopy, ofKept];
  const nrm = s.bool('use_quality_normals') ? qualityNormals(me) : me.vertexNormals();
  // How many times as far as the thickness says each vertex goes
  const factor = s.bool('use_even_offset') ? evenly(me, nrm) : new Float64Array(n).fill(1);
  const clamp = s.num('thickness_clamp');
  if (clamp > 0) shortestEdges(me).forEach((l, v) => (factor[v] = at(factor, v) * Math.min(1, l / (clamp * Math.abs(t)))));
  const share = influence(groups, s);
  const least = s.num('thickness_vertex_group');
  const out = new MeshData();
  const place = (k: number) => (v: number) => {
    const p = me.vert(v);
    const d = nrm[v] ?? [0, 0, 1];
    const w = t * k * at(factor, v) * (least + (1 - least) * share(v));
    out.keepVert(me, v);
    out.setVert(out.vertCount - 1, [p[0] + d[0] * w, p[1] + d[1] * w, p[2] + d[2] * w]);
  };
  const sides = new Sides(me);
  const rim = s.bool('use_rim');
  const edges = me.edges.length / 2;
  // The edges with one face, each with the face's direction along it and its corners there
  const single = Array.from({ length: edges }, (_, e) => sides.usesOf(at(me.edges, e * 2), at(me.edges, e * 2 + 1)) === 1);
  const boundary: { a: number; b: number; f: number; l: number; next: number }[] = [];
  for (let e = 0; e < edges; e++) if (single[e]) {
    const l = at(sides.first, sides.edges.at(at(me.edges, e * 2), at(me.edges, e * 2 + 1)));
    const f = at(sides.faceOf, l);
    const start = at(me.loopStart, f);
    const next = l + 1 === start + at(me.loopTotal, f) ? start : l + 1;
    boundary.push({ a: at(me.loopVert, l), b: at(me.loopVert, next), f, l, next });
  }
  const rimOnly = s.bool('use_rim') && s.bool('use_rim_only');
  const rimVerts = new Set(boundary.flatMap((x) => [x.a, x.b]));
  // The vertices that get a copy, and the number of each one's
  const copied = Array.from({ length: n }, (_, v) => v).filter((v) => !rimOnly || rimVerts.has(v));
  const copies = new Map(copied.map((v, i) => [v, n + i]));
  const copy = (v: number) => copies.get(v) ?? v;
  for (let v = 0; v < n; v++) place(ofKept)(v);
  for (const v of copied) place(ofCopy)(v);
  // The edges copied: all of them, or with rim only those of the border
  const doubled = Array.from({ length: edges }, (_, e) => e).filter((e) => !rimOnly || single[e]);
  out.keepEdges(me);
  for (const e of doubled) out.addEdge(copy(at(me.edges, e * 2)), copy(at(me.edges, e * 2 + 1)), me.markOf(e));
  if (rim) {
    for (let v = 0; v < n; v++) if (rimVerts.has(v)) out.addEdge(v, copy(v), { sharp: 0, seam: 0, crease: s.num('edge_crease_rim') });
    const more = (e: number, by: number): void => {
      if (by) out.crease[e] = Math.min(1, (out.crease[e] ?? 0) + by);
    };
    single.forEach((open, e) => open && more(e, s.num('edge_crease_outer')));
    doubled.forEach((e, i) => single[e] && more(edges + i, s.num('edge_crease_inner')));
  }
  out.uvLayers = me.uvLayers.map((l) => new UvLayer(l.name, l.uv));
  out.activeUv = me.activeUv;
  out.renderUv = me.renderUv;
  out.loopStart = me.loopStart;
  out.loopTotal = me.loopTotal;
  out.loopVert = me.loopVert;
  out.sharpFace = [...me.sharpFace];
  out.materialIndex = me.materialIndex;
  // The corners of the other side, by those they come from
  const turned: number[] = [];
  const slots = Math.max(1, ctx.slotsOf(me).length);
  const material = (f: number, offset: string) => Math.min(Math.max(at(me.materialIndex, f) + Math.round(s.num(offset)), 0), slots - 1);
  for (let f = 0; f < (rimOnly ? 0 : me.faceCount); f++) {
    const st = at(me.loopStart, f);
    const cnt = at(me.loopTotal, f);
    const order = [0, ...Array.from({ length: cnt - 1 }, (_, i) => cnt - 1 - i)];
    out.addFace(order.map((i) => copy(at(me.loopVert, st + i))), me.sharpFace[f], material(f, 'material_offset'));
    turned.push(...order.map((i) => st + i));
    me.uvLayers.forEach((l, i) => out.uvLayers[i]?.add(...order.flatMap((k) => [at(l.uv, (st + k) * 2), at(l.uv, (st + k) * 2 + 1)])));
  }
  if (rim) for (const x of boundary) {
    out.addFace([x.b, x.a, copy(x.a), copy(x.b)], me.sharpFace[x.f], material(x.f, 'material_offset_rim'));
    me.uvLayers.forEach((l, i) => {
      const ua = [at(l.uv, x.l * 2), at(l.uv, x.l * 2 + 1)];
      const ub = [at(l.uv, x.next * 2), at(l.uv, x.next * 2 + 1)];
      out.uvLayers[i]?.add(...ub, ...ua, ...ua, ...ub);
    });
  }
  const join = (setting: string, takes: (v: number) => boolean): void => {
    const group = groupNamed(groups, s, setting);
    const layer = group && out.uvLayers.find((l) => l.name === groupLayer(group));
    if (layer) out.loopVert.forEach((v, l) => {
      if (takes(v)) layer.uv.fill(1, l * 2, l * 2 + 2);
    });
  };
  if (groupNamed(groups, s, 'shell_vertex_group') && faceless(me).length) throw unsupported('shell_vertex_group on a mesh with vertices on no face', 'Remove the loose vertices and edges, or keep them in an object of their own.');
  join('shell_vertex_group', (v) => v >= n);
  if (rim) join('rim_vertex_group', (v) => rimVerts.has(v < n ? v : at(copied, v - n)));
  if (me.hasCustomNormals) {
    // The other side has them turned round; the rim has those of its faces
    const own = me.cornerNormals();
    out.setNormals([...own, ...turned.map((l) => scale(own[l] ?? UP, -1)), ...out.cornerNormals().slice(own.length * 2)]);
  }
  return out;
}

/**
 * How many times the thickness each vertex goes along its normal for walls as thick as asked: what each of its faces needs,
 * 1 / the cosine between the normals, counted by how far the face's corner is from straight. 0 for a vertex on no face
 */
function evenly(me: MeshData, normals: Vec3[]): Float64Array {
  const far = new Float64Array(me.vertCount);
  const counted = new Float64Array(me.vertCount);
  for (let f = 0; f < me.faceCount; f++) {
    const n = me.faceNormal(f);
    const corners = me.faceVerts(f).map((v) => me.vert(v));
    me.faceVerts(f).forEach((v, i) => {
      const p = corners[i] ?? UP;
      const share = Math.PI - angle(sub(corners.at(i - 1) ?? UP, p), sub(corners[(i + 1) % corners.length] ?? UP, p));
      const along = Math.abs(dot(normals[v] ?? UP, n));
      far[v] = at(far, v) + share / (along < FLAT_ON ? 1 : along);
      counted[v] = at(counted, v) + share;
    });
  }
  return far.map((x, v) => (counted[v] ? x / at(counted, v) : 0));
}
/** The cosine under which a normal lies in the face, which says nothing about its thickness */
const FLAT_ON = 1e-12;

/** The length of the shortest edge at each vertex; endless where there is none */
function shortestEdges(me: MeshData): Float64Array {
  const shortest = new Float64Array(me.vertCount).fill(Infinity);
  for (let e = 0; e < me.edges.length; e += 2) {
    const [a, b] = [at(me.edges, e), at(me.edges, e + 1)];
    const l = length(sub(me.vert(a), me.vert(b)));
    for (const v of [a, b]) shortest[v] = Math.min(at(shortest, v), l);
  }
  return shortest;
}

/**
 * The normals of use_quality_normals: each edge's, halfway between its faces', weighted by the angle between these (an
 * edge of one face has that face's, weighted by a right angle), summed at the vertex
 */
function qualityNormals(me: MeshData): Vec3[] {
  const sides = new Sides(me);
  const sum: Vec3[] = Array.from({ length: me.vertCount }, () => [0, 0, 0]);
  sides.edges.ends.forEach((ends, e) => {
    const [a = UP, b] = sides.facesOn(e).map((f) => me.faceNormal(f));
    const n = b ? scale(normalize(add(a, b)), angle(a, b)) : scale(a, Math.PI / 2);
    for (const v of ends) sum[v] = add(sum[v] ?? [0, 0, 0], n);
  });
  // A flat vertex inside a surface has no weight at all
  const plain = me.vertexNormals();
  return sum.map((n, v) => (length(n) > 1e-6 ? normalize(n) : (plain[v] ?? UP)));
}

