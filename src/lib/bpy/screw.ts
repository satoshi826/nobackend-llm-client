// The Screw modifier: a profile turned in steps about an axis of the object, or of another object through that one's origin
import { isOfFaces, isOfVertices } from './carry';
import { isCarried, UvLayer } from './columns';
import { add, at, cross, dot, f32, invert, length, mul, normalize, scale, sub, transformPoint, type Vec3 } from './math';
import { MeshData } from './mesh';
import type { Settings } from './modifiers';
import { EdgeMap } from './rows';
import { Obj, unsupported } from './scene';

type Edge = [number, number];

/**
 * The profile turned in steps, rising by the screw offset, as many times as the iterations. Merging puts the vertices
 * near the axis on it, once each, so that the quads on them become triangles; a turn that rises merges nothing
 */
export function screw(me: MeshData, s: Settings, _: unknown, o: Obj): MeshData {
  const axis = 'XYZ'.indexOf(s.str('axis'));
  const steps = Math.max(1, Math.round(s.num('steps')));
  const iterations = Math.max(1, Math.round(s.num('iterations')));
  const angle = s.num('angle');
  // The axis in this object's space: a point on it and its direction. Another object's scale does not count
  const other = s.get('object');
  const to = other instanceof Obj ? mul(invert(o.matrixWorld), other.matrixWorld) : undefined;
  const center: Vec3 = to ? transformPoint(to, [0, 0, 0]) : [0, 0, 0];
  const column = (i: number): Vec3 => {
    const unit: Vec3 = [Number(i === 0), Number(i === 1), Number(i === 2)];
    return to ? normalize(sub(transformPoint(to, unit), center)) : unit;
  };
  const along = column(axis);
  // With the object's screw offset a turn rises as far as that object lies along the axis
  const offset = to && s.bool('use_object_screw_offset') ? dot(center, along) : s.num('screw_offset');
  const n = me.vertCount;
  const turns = steps * iterations;
  // A full turn of two steps stays open
  const closed = turns > 2 && Math.abs(Math.abs(angle * iterations) - 2 * Math.PI) < 1e-6 && offset === 0;
  const rings = closed ? turns : turns + 1;
  const profile = Array.from({ length: n }, (_, v) => me.vert(v));
  const merge = s.bool('use_merge_vertices') && offset === 0;
  /** The point of the axis level with a point, and the way from there to it */
  const split = (p: Vec3): [Vec3, Vec3] => {
    const foot = add(center, scale(along, dot(sub(p, center), along)));
    return [foot, sub(p, foot)];
  };
  const onAxis = profile.map((p) => merge && length(split(p)[1]) <= s.num('merge_threshold'));
  profile.forEach((p, v) => {
    if (onAxis[v]) profile[v] = split(p)[0];
  });
  const out = new MeshData();
  // Each ring's copy of each profile vertex
  const copy = Array.from({ length: rings }, (): number[] => []);
  copy.forEach((ring, k) => {
    const t = (angle * k) / steps;
    const [c, sn] = [Math.cos(t), Math.sin(t)];
    profile.forEach((p, v) => {
      if (k > 0 && onAxis[v]) {
        ring.push(at(copy[0] ?? [], v));
        return;
      }
      const [foot, from] = split(p);
      ring.push(out.vertCount);
      out.addVert(...add(add(foot, scale(along, (offset * k) / steps)), add(scale(from, c), scale(cross(along, from), sn))));
    });
  });
  const beside = lastFaces(me);
  const lines = Array.from({ length: me.edges.length / 2 }, (_, e): Edge => {
    const own: Edge = [at(me.edges, e * 2), at(me.edges, e * 2 + 1)];
    return beside.get(...own)?.edge ?? own;
  });
  const edges = s.bool('use_normal_calculate') && !me.faceCount ? facingOut(lines, to ? profile.map((p): Vec3 => [dot(sub(p, center), column(0)), dot(sub(p, center), column(1)), dot(sub(p, center), column(2))]) : profile, axis, angle) : lines;
  const edge = (x: number | undefined, y: number | undefined) => {
    if (x !== undefined && y !== undefined) out.addEdge(x, y);
  };
  for (const [v1, v2] of edges) edge(v1, v2);
  for (let k = 1; k <= rings - (closed ? 0 : 1); k++) for (let v = 0; v < n; v++) if (!onAxis[v]) edge(copy[k % rings]?.[v], copy[k - 1]?.[v]);
  const flip = s.bool('use_normal_flip');
  // How far the texture goes in one step: a whole one in a full turn, or with use_stretch_u in the steps of one
  const step = s.bool('use_stretch_u') ? 1 / steps : angle / steps / (2 * Math.PI);
  // The last corner at each vertex
  const loops = new Map(Array.from(me.loopVert, (v, i) => [v, i]));
  out.uvLayers = me.uvLayers.map(({ name }) => new UvLayer(name));
  // An edge without a face has no texture of its own: along the axis it goes as far as the profile does
  const height = profile.map((p) => dot(p, along));
  const low = Math.min(...height);
  const rise = s.bool('use_stretch_v') ? Math.max(...height) - low : undefined;
  const up = (v: number) => (rise === undefined ? at(height, v) : rise && (at(height, v) - low) / rise);
  for (const [v1, v2] of edges) {
    if (onAxis[v1] && onAxis[v2]) continue;
    // Its faces look as the face it came from does; the texture goes on around the axis
    const from = beside.get(v1, v2);
    copy.forEach((ring, k) => {
      const next = copy[(k + 1) % rings];
      if (k > 0) edge(ring[v1], ring[v2]);
      if (!next || (!closed && k === rings - 1)) return;
      const [p1, p2, q2, q1] = [at(ring, v1), at(ring, v2), at(next, v2), at(next, v1)];
      const face = onAxis[v1] ? (flip ? [p1, q2, p2] : [p1, p2, q2]) : flip ? [q1, ...(onAxis[v2] ? [] : [q2]), p2, p1] : [p1, p2, ...(onAxis[v2] ? [] : [q2]), q1];
      out.addFace(face, from ? me.sharpFace[from.face] : !s.bool('use_smooth_shade'), from ? at(me.materialIndex, from.face) : 0);
      me.uvLayers.forEach(({ name, uv }, layer) => {
        if (isCarried(name)) {
          // A vertex on no face still has what it had there
          const alone = me.attributes.find((a) => a.name === name)?.v ?? [];
          const corner = (v: number): number[] => {
            const loop = from && isOfFaces(name) ? me.loopStart[from.face] : from || isOfVertices(name) ? loops.get(v) : undefined;
            return [0, 1].map((k) => (loop === undefined ? at(alone, v * 2 + k) : at(uv, loop * 2 + k)));
          };
          out.uvLayers[layer]?.add(...face.flatMap((x) => corner(x === p1 || x === q1 ? v1 : v2)));
          return;
        }
        const corner = (v: number, turn: number) => {
          const across = (onAxis[v] ? k + 0.5 : turn) * step;
          if (!from) return [f32(across), f32(up(v))];
          const loop = loops.get(v);
          return loop === undefined ? [0, 0] : [f32(at(uv, loop * 2) + across), at(uv, loop * 2 + 1)];
        };
        out.uvLayers[layer]?.add(...face.flatMap((x) => corner(x === p1 || x === q1 ? v1 : v2, x === p1 || x === p2 ? k : k + 1)));
      });
    });
  }
  return out;
}

/** The last face along each edge, and the edge as it runs there */
function lastFaces(me: MeshData): EdgeMap<{ face: number; edge: Edge }> {
  const out = new EdgeMap<{ face: number; edge: Edge }>();
  for (let face = 0; face < me.faceCount; face++) {
    const vs = me.faceVerts(face);
    vs.forEach((v, i) => {
      const w = at(vs, (i + 1) % vs.length);
      out.set(v, w, { face, edge: [v, w] });
    });
  }
  return out;
}

/**
 * The edges turned so that each chain runs one way and its faces look out (use_normal_calculate). Blender takes the
 * vertex farthest from the axis, there the edge that rises least, and makes it run down for a positive angle
 */
function facingOut(edges: Edge[], p: Vec3[], axis: number, angle: number): Edge[] {
  const at2 = new Map<number, number[]>();
  edges.forEach((e, i) => e.forEach((v) => at2.set(v, [...(at2.get(v) ?? []), i])));
  if ([...at2.values()].some((es) => es.length > 2)) throw unsupported('ScrewModifier.use_normal_calculate on a profile with branches', 'Leave it off, or make the profile one line.');
  const out: Edge[] = edges.map(([x, y]) => [x, y]);
  const seen = new Set<number>();
  // The ends of the lines first, so that a line is walked from its end; what is left are loops
  const starts = [...at2.keys()].sort((x, y) => (at2.get(x)?.length ?? 0) - (at2.get(y)?.length ?? 0));
  for (const start of starts) {
    const chain = [start];
    const own: number[] = [];
    for (let v = start, i = at2.get(v)?.find((x) => !seen.has(x)); i !== undefined; i = at2.get(v)?.find((x) => !seen.has(x))) {
      const [x, y] = edges[i] ?? [v, v];
      out[i] = x === v ? [x, y] : [y, x];
      seen.add(i);
      own.push(i);
      v = x === v ? y : x;
      chain.push(v);
    }
    if (own.length && runsUp(chain.map((v) => p[v] ?? [0, 0, 0]), chain, axis) === angle > 0) for (const i of own) out[i]?.reverse();
  }
  return out;
}

/** Whether a chain of vertices, given with their indices, runs up at the one farthest from the axis, along the edge there that rises least */
function runsUp(p: Vec3[], index: number[], axis: number): boolean {
  const far = p.map((q) => Math.hypot(...q.filter((_, i) => i !== axis)));
  const most = Math.max(...far);
  const tied = index.filter((_, i) => at(far, i) > most - 1e-6);
  const loop = index[0] === index[index.length - 1];
  const inOrder = [1, -1].some((way) => index.slice(1).filter((v, i) => v - at(index, i) !== way).length <= (loop ? 1 : 0));
  if (new Set(tied).size > 1 && !inOrder) throw unsupported('ScrewModifier.use_normal_calculate on a profile whose vertices are not in order', 'List the vertices along the profile, or leave it off and turn the faces with bmesh.ops.recalc_face_normals.');
  const top = Math.max(...tied);
  const [flat, steep] = p
    .slice(1)
    .flatMap((q, i) => {
      const from = p[i];
      if (!from || (index[i] !== top && index[i + 1] !== top)) return [];
      const dz = at(q, axis) - at(from, axis);
      return [{ out: at(far, i + 1) - at(far, i), dz, rise: Math.abs(dz) / (length(sub(q, from)) || 1) }];
    })
    .sort((x, y) => x.rise - y.rise);
  if (!flat) return false;
  if (flat.dz !== 0) return flat.dz > 0;
  return steep ? steep.dz < 0 : flat.out < 0;
}
