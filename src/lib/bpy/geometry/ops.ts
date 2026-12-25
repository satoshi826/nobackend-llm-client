// Joining, moving and realizing geometry, and an attribute's values from one domain of a mesh on another
import { at, det3, f32, mul, type Mat4 } from '../math';
import { edgeKey, MeshData } from '../mesh';
import type { Material } from '../scene';
import { Cloud, Curves, Geo, GeoMesh, Instances, rowOf, WIDTH, type Attr, type Attrs, type Domain, type InstanceRef, type Row } from './set';

/** What an element has of an attribute its part lacks, where that is not zero */
const STARTS: Record<string, number[] | undefined> = { resolution: [12], radius: [1], nurbs_order: [4], nurbs_weight: [1], custom_normal: [0, 0, 1], curve_type: [1] };

/** The attributes of several parts in a row: each by its name, with zeros where a part lacks it */
function joinAttrs(parts: { attrs: Attrs; size: (d: Domain) => number }[]): Attrs {
  const out: Attrs = new Map();
  for (const p of parts) for (const [name, a] of p.attrs) if (!out.has(name)) out.set(name, { ...a, a: rowOf(a.t, 0) });
  for (const [name, first] of out) {
    const w = WIDTH[first.t];
    const total = parts.reduce((n, p) => n + p.size(first.domain), 0);
    const row = rowOf(first.t, total);
    let from = 0;
    for (const p of parts) {
      const have = p.attrs.get(name);
      const n = p.size(first.domain);
      if (have?.t === first.t && have.domain === first.domain) row.set(have.a.subarray(0, n * w), from * w);
      else if (name in STARTS) for (let i = 0; i < n; i++) (STARTS[name] ?? []).forEach((x, k) => (row[(from + i) * w + k] = x));
      else if (first.t === 'ROTATION') for (let i = 0; i < n; i++) row[(from + i) * 4] = 1;
      else if (first.t === 'MATRIX') for (let i = 0; i < n; i++) for (let k = 0; k < 4; k++) row[(from + i) * 16 + k * 5] = 1;
      from += n;
    }
    out.set(name, { ...first, a: row });
  }
  return out;
}

/** The places of a row of points moved by a matrix */
export function movedPoints(co: ArrayLike<number>, m: Mat4, out = new Float32Array(co.length), into = 0): Float32Array {
  const [a, b, c, d, e, f, g, h, i, j, k, l] = m;
  for (let p = 0; p < co.length; p += 3) {
    const x = at(co, p);
    const y = at(co, p + 1);
    const z = at(co, p + 2);
    out[into + p] = (a ?? 0) * x + (b ?? 0) * y + (c ?? 0) * z + (d ?? 0);
    out[into + p + 1] = (e ?? 0) * x + (f ?? 0) * y + (g ?? 0) * z + (h ?? 0);
    out[into + p + 2] = (i ?? 0) * x + (j ?? 0) * y + (k ?? 0) * z + (l ?? 0);
  }
  return out;
}

const meshSize = (me: MeshData) => (d: Domain): number => (d === 'POINT' ? me.vertCount : d === 'EDGE' ? me.edges.length / 2 : d === 'FACE' ? me.faceCount : d === 'CORNER' ? me.loopCount : 0);

/** Several meshes as one, each moved by its matrix: their elements in a row, their material slots together */
export function joinMeshes(parts: { mesh: GeoMesh; m?: Mat4 }[]): GeoMesh {
  const [only] = parts;
  if (parts.length === 1 && only && !only.m) return only.mesh;
  const count = (of: (me: MeshData) => number) => parts.reduce((n, p) => n + of(p.mesh.me), 0);
  const co = new Float32Array(count((me) => me.co.length));
  const edges = new Int32Array(count((me) => me.edges.length));
  const loopVert = new Int32Array(count((me) => me.loopCount));
  const faces = count((me) => me.faceCount);
  const loopStart = new Int32Array(faces);
  const loopTotal = new Int32Array(faces);
  const materialIndex = new Int32Array(faces);
  const sharpFace = new Uint8Array(faces);
  const sharpEdge = new Uint8Array(edges.length / 2);
  const slots: (Material | null)[] = [];
  let v = 0;
  let e = 0;
  let l = 0;
  let f = 0;
  for (const { mesh, m } of parts) {
    const me = mesh.me;
    if (m) movedPoints(me.co, m, co, v * 3);
    else co.set(me.co, v * 3);
    for (let i = 0; i < me.edges.length; i++) edges[e * 2 + i] = at(me.edges, i) + v;
    sharpEdge.set(me.sharpEdge.subarray(0, me.edges.length / 2), e);
    for (let i = 0; i < me.loopCount; i++) loopVert[l + i] = at(me.loopVert, i) + v;
    const map = (me.slots ?? []).map((mat) => {
      const have = slots.indexOf(mat);
      return have >= 0 ? have : slots.push(mat) - 1;
    });
    const last = Math.max(0, map.length - 1);
    for (let i = 0; i < me.faceCount; i++) {
      loopStart[f + i] = at(me.loopStart, i) + l;
      loopTotal[f + i] = at(me.loopTotal, i);
      materialIndex[f + i] = map[Math.min(last, Math.max(0, at(me.materialIndex, i)))] ?? 0;
    }
    sharpFace.set(me.sharpFace, f);
    // A mirroring matrix turns the faces inside out: their corners go round the other way
    if (m && det3(m) < 0) {
      for (let i = 0; i < me.faceCount; i++) {
        const s = at(loopStart, f + i);
        loopVert.subarray(s + 1, s + at(loopTotal, f + i)).reverse();
      }
    }
    v += me.vertCount;
    e += me.edges.length / 2;
    l += me.loopCount;
    f += me.faceCount;
  }
  const me = new MeshData();
  Object.assign(me, { co, edges, loopStart, loopTotal, loopVert, materialIndex, sharpFace, sharpEdge });
  me.slots = slots;
  return new GeoMesh(me, joinAttrs(parts.map((p) => ({ attrs: p.mesh.attrs, size: meshSize(p.mesh.me) }))));
}

const withPlaces = (attrs: Attrs, m: Mat4 | undefined, names: string[]): Attrs => {
  if (!m) return attrs;
  const out = new Map(attrs);
  for (const name of names) {
    const a = attrs.get(name);
    if (a) out.set(name, { ...a, a: movedPoints(a.a, m) });
  }
  return out;
};

export function joinClouds(parts: { points: Cloud; m?: Mat4 }[]): Cloud {
  const [only] = parts;
  if (parts.length === 1 && only && !only.m) return only.points;
  return new Cloud(parts.reduce((n, p) => n + p.points.n, 0), joinAttrs(parts.map((p) => ({ attrs: withPlaces(p.points.attrs, p.m, ['position']), size: () => p.points.n }))));
}

export function joinCurves(parts: { curves: Curves; m?: Mat4 }[]): Curves {
  const [only] = parts;
  if (parts.length === 1 && only && !only.m) return only.curves;
  const offsets = new Int32Array(parts.reduce((n, p) => n + p.curves.curveCount, 0) + 1);
  let c = 0;
  let from = 0;
  for (const { curves } of parts) {
    for (let i = 0; i < curves.curveCount; i++) offsets[++c] = from + at(curves.offsets, i + 1);
    from += curves.pointCount;
  }
  return new Curves(offsets, joinAttrs(parts.map((p) => ({ attrs: withPlaces(p.curves.attrs, p.m, ['position', 'handle_left', 'handle_right']), size: (d) => (d === 'POINT' ? p.curves.pointCount : d === 'CURVE' ? p.curves.curveCount : 0) }))));
}

/** A matrix times each of a row of matrices */
export function movedTransforms(t: ArrayLike<number>, m: Mat4): Float32Array {
  const out = new Float32Array(t.length);
  for (let i = 0; i < t.length; i += 16) out.set(mul(m, Array.from({ length: 16 }, (_, k) => at(t, i + k))), i);
  return out;
}

export function joinInstances(parts: { instances: Instances; m?: Mat4 }[]): Instances {
  const [only] = parts;
  if (parts.length === 1 && only && !only.m) return only.instances;
  const refs: InstanceRef[] = [];
  const joined = joinAttrs(
    parts.map(({ instances, m }) => {
      const attrs = new Map(instances.attrs);
      const base = refs.length;
      refs.push(...instances.refs);
      attrs.set('.reference_index', { t: 'INT', domain: 'INSTANCE', a: Int32Array.from(instances.index, (i) => i + base) });
      attrs.set('instance_transform', { t: 'MATRIX', domain: 'INSTANCE', a: m ? movedTransforms(instances.transforms, m) : instances.transforms });
      return { attrs, size: () => instances.n };
    })
  );
  return new Instances(refs, parts.reduce((n, p) => n + p.instances.n, 0), joined);
}

/** Several geometries as one: each kind of part joined in the order given */
export function joinGeos(all: Geo[]): Geo {
  const meshes = all.flatMap((g) => (g.mesh ? [{ mesh: g.mesh }] : []));
  const clouds = all.flatMap((g) => (g.points ? [{ points: g.points }] : []));
  const curves = all.flatMap((g) => (g.curves ? [{ curves: g.curves }] : []));
  const instances = all.flatMap((g) => (g.instances ? [{ instances: g.instances }] : []));
  return new Geo({ mesh: meshes.length ? joinMeshes(meshes) : undefined, points: clouds.length ? joinClouds(clouds) : undefined, curves: curves.length ? joinCurves(curves) : undefined, instances: instances.length ? joinInstances(instances) : undefined });
}

/** A geometry moved by a matrix: the elements of its parts, and its instances as wholes */
export function movedGeo(g: Geo, m: Mat4): Geo {
  return new Geo({
    mesh: g.mesh && joinMeshes([{ mesh: g.mesh, m }]),
    points: g.points && joinClouds([{ points: g.points, m }]),
    curves: g.curves && joinCurves([{ curves: g.curves, m }]),
    instances: g.instances && joinInstances([{ instances: g.instances, m }])
  });
}

/** An instance's value of an attribute on each element of what the instance shows */
function spread(attrs: Attrs, own: Attrs, i: number, size: (d: Domain) => number, domain: Domain): Attrs {
  let out = attrs;
  for (const [name, a] of own) {
    if (name === '.reference_index' || name === 'instance_transform' || attrs.has(name)) continue;
    if (out === attrs) out = new Map(attrs);
    const w = WIDTH[a.t];
    const n = size(domain);
    const row = rowOf(a.t, n);
    for (let e = 0; e < n; e++) for (let k = 0; k < w; k++) row[e * w + k] = at(a.a, i * w + k);
    out.set(name, { t: a.t, domain, a: row, ...(a.as ? { as: a.as } : {}) });
  }
  return out;
}

/** A geometry with its instances made real: what each shows, moved by its matrix, joined to the parts after them */
export function realized(g: Geo, shown: (ref: InstanceRef) => Geo): Geo {
  if (!g.instances) return g;
  const meshes: { mesh: GeoMesh; m?: Mat4 }[] = [];
  const clouds: { points: Cloud; m?: Mat4 }[] = [];
  const curves: { curves: Curves; m?: Mat4 }[] = [];
  const walk = (geo: Geo, m: Mat4 | undefined, depth: number): void => {
    if (geo.mesh) meshes.push({ mesh: geo.mesh, m });
    if (geo.points) clouds.push({ points: geo.points, m });
    if (geo.curves) curves.push({ curves: geo.curves, m });
    const inst = geo.instances;
    if (!inst || depth > 32) return;
    const made = inst.refs.map((r) => shown(r));
    const { index, transforms } = inst;
    const plain = [...inst.attrs.keys()].every((k) => k === '.reference_index' || k === 'instance_transform' || k.startsWith('.a_'));
    for (let i = 0; i < inst.n; i++) {
      const ref = made[at(index, i)];
      if (!ref) continue;
      const own = Array.from({ length: 16 }, (_, k) => at(transforms, i * 16 + k));
      const to = m ? mul(m, own) : own;
      if (plain) walk(ref, to, depth + 1);
      else
        walk(
          new Geo({
            mesh: ref.mesh && new GeoMesh(ref.mesh.me, spread(ref.mesh.attrs, inst.attrs, i, meshSize(ref.mesh.me), 'POINT')),
            points: ref.points && new Cloud(ref.points.n, spread(ref.points.attrs, inst.attrs, i, () => ref.points?.n ?? 0, 'POINT')),
            curves: ref.curves,
            instances: ref.instances
          }),
          to,
          depth + 1
        );
    }
  };
  walk(g, undefined, 0);
  return new Geo({ mesh: meshes.length ? joinMeshes(meshes) : undefined, points: clouds.length ? joinClouds(clouds) : undefined, curves: curves.length ? joinCurves(curves) : undefined });
}

/** For each vertex of a mesh, how many edges or faces or corners it has is not kept: these give which elements meet */
function edgeOfCorners(me: MeshData): Int32Array {
  const byKey = new Map<number, number>();
  for (let e = 0; e < me.edges.length / 2; e++) byKey.set(edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1)), e);
  const out = new Int32Array(me.loopCount).fill(-1);
  for (let f = 0; f < me.faceCount; f++) {
    const s = at(me.loopStart, f);
    const n = at(me.loopTotal, f);
    for (let i = 0; i < n; i++) out[s + i] = byKey.get(edgeKey(at(me.loopVert, s + i), at(me.loopVert, s + ((i + 1) % n)))) ?? -1;
  }
  return out;
}

/** An attribute's values on another domain of the mesh: the mean of what meets each element; a flag is on where all
 * that make the element up are (a face's corners), or any that touch it (a vertex's faces) */
export function adapted(me: MeshData, a: Attr, to: Domain): Row {
  const from = a.domain;
  if (from === to) return a.a;
  const w = WIDTH[a.t];
  const sizes = meshSize(me);
  const n = sizes(to);
  // Each pair: an element of the target and one of the source that goes into it
  const pairs: [number, number][] = [];
  const corners = me.loopCount;
  const faceOf = from === 'FACE' || to === 'FACE' ? me.loopFaces() : undefined;
  const edgeOf = from === 'EDGE' || to === 'EDGE' ? edgeOfCorners(me) : undefined;
  const el = (d: Domain, c: number): number => (d === 'CORNER' ? c : d === 'POINT' ? at(me.loopVert, c) : d === 'FACE' ? at(faceOf ?? [], c) : at(edgeOf ?? [], c));
  let all = false;
  if (from === 'POINT' && to === 'EDGE') {
    for (let e = 0; e < n; e++) pairs.push([e, at(me.edges, e * 2)], [e, at(me.edges, e * 2 + 1)]);
    all = true;
  } else if (from === 'EDGE' && to === 'POINT') {
    for (let e = 0; e < me.edges.length / 2; e++) pairs.push([at(me.edges, e * 2), e], [at(me.edges, e * 2 + 1), e]);
  } else if (from === 'EDGE' && to === 'CORNER') {
    // The two edges of the face that meet at the corner
    for (let f = 0; f < me.faceCount; f++) {
      const s = at(me.loopStart, f);
      const k = at(me.loopTotal, f);
      for (let i = 0; i < k; i++) pairs.push([s + i, at(edgeOf ?? [], s + i)], [s + i, at(edgeOf ?? [], s + ((i + k - 1) % k))]);
    }
    all = true;
  } else {
    for (let c = 0; c < corners; c++) pairs.push([el(to, c), el(from, c)]);
    all = to === 'FACE' || (to === 'EDGE' && from !== 'FACE') || to === 'CORNER';
  }
  const sum = new Float64Array(n * w);
  const count = new Int32Array(n);
  const flags = a.t === 'BOOLEAN';
  if (flags && all) sum.fill(1);
  for (const [t, s] of pairs) {
    if (t < 0 || s < 0) continue;
    count[t] = at(count, t) + 1;
    if (flags) sum[t] = all ? Math.min(at(sum, t), at(a.a, s)) : Math.max(at(sum, t), at(a.a, s));
    else for (let k = 0; k < w; k++) sum[t * w + k] = at(sum, t * w + k) + at(a.a, s * w + k);
  }
  const out = rowOf(a.t, n);
  for (let i = 0; i < n; i++) {
    const c = at(count, i);
    if (flags) out[i] = c ? at(sum, i) : 0;
    else for (let k = 0; k < w; k++) out[i * w + k] = c ? (a.t === 'INT' ? Math.round(at(sum, i * w + k) / c) : f32(at(sum, i * w + k) / c)) : 0;
  }
  return out;
}
