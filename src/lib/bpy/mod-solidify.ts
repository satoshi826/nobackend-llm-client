// The Solidify modifier, simple (EXTRUDE) mode: each vertex gets a copy along its normal, the original moved by
// thickness·(offset+1)/2 and the copy by thickness·(offset−1)/2 (swapped when the normals flip or the thickness is negative, not both; with even thickness,
// each scaled by the mean of 1/cos from its faces to its normal, a face with a narrower corner there counting more). The
// copies make a shell with the faces reversed, and each edge of a single face gets a rim face joining it to its copy. A
// vertex group makes it thinner, down to the share of the thickness outside the group; the copies and the vertices of the
// rim may be put in groups of their own
import { faceless, groupLayer } from './carry';
import { UvLayer } from './columns';
import { groupNamed, influence } from './influence';
import { angle, at, dot, scale, sub, UP } from './math';
import { edgeKey, MeshData } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { unsupported, type Obj } from './scene';

export function solidify(me: MeshData, s: Settings, ctx: EvalContext, _o: Obj, { groups }: MeshData): MeshData {
  const n = me.vertCount;
  const t = s.num('thickness');
  const ofs = s.num('offset');
  let ofsOrig = (ofs + 1) / 2;
  let ofsNew = (ofs - 1) / 2;
  if (s.bool('use_flip_normals') !== t < 0) [ofsOrig, ofsNew] = [ofsNew, ofsOrig];
  const nrm = me.vertexNormals();
  const factor = Array.from({ length: n }, () => 1);
  if (s.bool('use_even_offset')) {
    const sum = Array.from({ length: n }, () => 0);
    const acc = Array.from({ length: n }, () => 0);
    for (let f = 0; f < me.faceCount; f++) {
      const fn = me.faceNormal(f);
      const vs = me.faceVerts(f);
      vs.forEach((v, i) => {
        const p = me.vert(at(vs, (i + vs.length - 1) % vs.length));
        const q = me.vert(at(vs, (i + 1) % vs.length));
        const c = me.vert(v);
        const a = Math.PI - angle(sub(p, c), sub(q, c));
        const d = Math.abs(dot(nrm[v] ?? [0, 0, 1], fn));
        sum[v] = at(sum, v) + (d > 1e-6 ? 1 / d : 1e6) * a;
        acc[v] = at(acc, v) + a;
      });
    }
    for (let v = 0; v < n; v++) if (at(acc, v) > 0) factor[v] = at(sum, v) / at(acc, v);
  }
  const share = influence(groups, s);
  const least = s.num('thickness_vertex_group');
  const out = new MeshData();
  const place = (k: number) => (v: number) => {
    const p = me.vert(v);
    const d = nrm[v] ?? [0, 0, 1];
    const w = t * k * at(factor, v) * (least + (1 - least) * share(v));
    out.addVert(p[0] + d[0] * w, p[1] + d[1] * w, p[2] + d[2] * w);
  };
  for (let v = 0; v < n; v++) place(ofsOrig)(v);
  for (let v = 0; v < n; v++) place(ofsNew)(v);
  // The edges with one face, each with the face's direction along it
  const uses = new Map<number, { count: number; from: number; to: number; f: number; l: number }>();
  for (let f = 0; f < me.faceCount; f++) {
    const vs = me.faceVerts(f);
    vs.forEach((a, i) => {
      const b = at(vs, (i + 1) % vs.length);
      const u = uses.get(edgeKey(a, b));
      if (u) u.count++;
      else uses.set(edgeKey(a, b), { count: 1, from: a, to: b, f, l: at(me.loopStart, f) + i });
    });
  }
  const rim = s.bool('use_rim');
  const edges = me.edges.length / 2;
  const boundary: { a: number; b: number; f: number; l: number }[] = [];
  for (let e = 0; e < edges; e++) {
    const u = uses.get(edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1)));
    if (u && u.count === 1) boundary.push({ a: u.from, b: u.to, f: u.f, l: u.l });
  }
  out.edges = [...me.edges, ...me.edges.map((v) => v + n)];
  out.sharpEdge = [...me.sharpEdge, ...me.sharpEdge];
  out.crease = [...me.crease, ...me.crease];
  const rimVerts = new Set(boundary.flatMap((x) => [x.a, x.b]));
  if (rim) {
    for (let v = 0; v < n; v++) if (rimVerts.has(v)) out.addEdge(v, v + n, false, s.num('edge_crease_rim'));
    const outer = s.num('edge_crease_outer');
    const inner = s.num('edge_crease_inner');
    if (outer || inner) for (let e = 0; e < edges; e++) if (uses.get(edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1)))?.count === 1) {
      out.crease[e] = Math.min(1, at(me.crease, e) + outer);
      out.crease[e + edges] = Math.min(1, at(me.crease, e) + inner);
    }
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
  for (let f = 0; f < me.faceCount; f++) {
    const st = at(me.loopStart, f);
    const cnt = at(me.loopTotal, f);
    const order = [0, ...Array.from({ length: cnt - 1 }, (_, i) => cnt - 1 - i)];
    out.addFace(order.map((i) => at(me.loopVert, st + i) + n), me.sharpFace[f], material(f, 'material_offset'));
    turned.push(...order.map((i) => st + i));
    me.uvLayers.forEach((l, i) => out.uvLayers[i]?.add(...order.flatMap((k) => [at(l.uv, (st + k) * 2), at(l.uv, (st + k) * 2 + 1)])));
  }
  if (rim) for (const x of boundary) {
    out.addFace([x.b, x.a, x.a + n, x.b + n], me.sharpFace[x.f], material(x.f, 'material_offset_rim'));
    const st = at(me.loopStart, x.f);
    const cnt = at(me.loopTotal, x.f);
    const next = st + ((x.l - st + 1) % cnt);
    me.uvLayers.forEach((l, i) => {
      const ua = [at(l.uv, x.l * 2), at(l.uv, x.l * 2 + 1)];
      const ub = [at(l.uv, next * 2), at(l.uv, next * 2 + 1)];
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
  if (rim) join('rim_vertex_group', (v) => rimVerts.has(v % n));
  if (me.hasCustomNormals) {
    // The other side has them turned round; the rim has those of its faces
    const own = me.cornerNormals();
    out.setNormals([...own, ...turned.map((l) => scale(own[l] ?? UP, -1)), ...out.cornerNormals().slice(own.length * 2)]);
  }
  return out;
}

