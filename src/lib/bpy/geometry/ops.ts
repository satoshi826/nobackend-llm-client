// Joining, moving and realizing geometry, and an attribute's values from one domain of a mesh on another
import { at, axisAngleToQuat, eulerToQuat, f32, matToEuler, mul, normalize, quatToMat, scale, slerp, type Mat4, type Quat, type Vec3 } from '../math';
import { toLinear, toSrgb } from '../colors';
import { edgeKey, MeshData } from '../mesh';
import type { Collection, Material, Obj } from '../scene';
import { hash2 } from './hash';
import { matRotation, mixedMatrices, sheared } from './nodes/matrices';
import { Cloud, Curves, Geo, GeoMesh, Instances, rowOf, WIDTH, type Attr, type Attrs, type Domain, type InstanceRef, type Kind, type Row } from './set';

export { matRotation };

const PLAIN = ['VALUE', 'INT', 'BOOLEAN', 'VECTOR', 'RGBA'];
/** Whether a link between sockets of two types gives anything: without a way from one to the other it is as if it were not there */
export const joinable = (from: string, to: string): boolean => from === to || (PLAIN.includes(from) && PLAIN.includes(to)) || ['VALUE ROTATION', 'VECTOR ROTATION', 'ROTATION VECTOR', 'ROTATION MATRIX', 'MATRIX ROTATION'].includes(`${from} ${to}`);

/** What an element has of an attribute its part lacks, where that is not zero */
const STARTS: Record<string, number[] | undefined> = { resolution: [12], radius: [1], nurbs_order: [4], nurbs_weight: [1], custom_normal: [0, 0, 1], curve_type: [1] };

const LUMA = [0.2126, 0.7152, 0.0722] as const;
/** A row of values of one kind as another, as a link between two sockets of those kinds turns them; as: Blender's type of
 * them. Where Blender has no way between the two, all have the start value */
export function converted(a: Row, from: Kind, to: Kind, as?: Attr['as']): Row {
  if (from === to) return a;
  const one = from === 'VALUE' || from === 'INT' || from === 'BOOLEAN';
  const [w, wide] = [WIDTH[from], WIDTH[to]];
  const n = a.length / w;
  const out = blank(to, n);
  if (from === 'MENU' || to === 'MENU') return out;
  for (let i = 0; i < n; i++) {
    const get = (k: number): number => at(a, i * w + k);
    const x = get(0);
    const quat = (): Quat => [x, get(1), get(2), get(3)];
    switch (to) {
      case 'VALUE':
      case 'INT':
      case 'BOOLEAN': {
        const v = one ? x : from === 'VECTOR' ? (as === 'FLOAT2' ? f32(f32(x + get(1)) / 2) : f32(f32(f32(x + get(1)) + get(2)) / 3)) : from === 'RGBA' ? f32(LUMA[0] * x + LUMA[1] * get(1) + LUMA[2] * get(2)) : 0;
        out[i] = to === 'BOOLEAN' ? Number(from === 'VECTOR' ? x !== 0 || get(1) !== 0 || get(2) !== 0 : v > 0) : v;
        break;
      }
      case 'VECTOR':
        if (from !== 'MATRIX') out.set(from === 'ROTATION' ? matToEuler(quatToMat(quat())) : one ? [x, x, x] : [x, get(1), get(2)], i * wide);
        break;
      case 'RGBA':
        if (one || from === 'VECTOR') out.set(one ? [x, x, x, 1] : [x, get(1), get(2), 1], i * wide);
        break;
      case 'ROTATION':
        if (from === 'VALUE' || from === 'VECTOR') out.set(eulerToQuat(one ? [x, x, x] : [x, get(1), get(2)]), i * wide);
        if (from === 'MATRIX') out.set(matRotation(Array.from(a.subarray(i * w, (i + 1) * w))), i * wide);
        break;
      case 'MATRIX':
        if (from === 'ROTATION') out.set(quatToMat(quat()), i * wide);
    }
  }
  return out;
}
/** The start value of a kind: a rotation that turns nothing, else zeros */
export function blank(t: Kind, n: number): Row {
  const a = rowOf(t, n);
  if (t === 'ROTATION') for (let i = 0; i < n; i++) a[i * 4] = 1;
  return a;
}

/** Blender's types of attributes from the least to the most: what parts have in different types is joined in the most */
const TYPES = ['BOOLEAN', 'INT8', 'INT', 'VALUE', 'FLOAT2', 'VECTOR', 'BYTE_COLOR', 'ROTATION', 'RGBA', 'MATRIX'];
const typeRank = (a: Attr): number => TYPES.indexOf(!a.as || a.as === 'GROUP' ? a.t : a.as);
/** The same for domains */
const DOMAINS: Domain[] = ['INSTANCE', 'CURVE', 'FACE', 'EDGE', 'POINT', 'CORNER'];

interface Part {
  attrs: Attrs;
  size: (d: Domain) => number;
  adapt: (a: Attr, to: Domain) => Row;
}
/** The type and the domain that hold what two attributes of a name have */
const wider = (a: Attr, b: Attr): Attr => ({ ...(typeRank(b) > typeRank(a) ? b : a), domain: DOMAINS.indexOf(b.domain) > DOMAINS.indexOf(a.domain) ? b.domain : a.domain });
/** The attributes of several parts in a row: each by its name, with zeros where a part lacks it */
function joinAttrs(parts: Part[]): Attrs {
  const kinds: Attrs = new Map();
  for (const p of parts) for (const [name, a] of p.attrs) kinds.set(name, wider(kinds.get(name) ?? a, a));
  const out: Attrs = new Map();
  for (const [name, kind] of kinds) {
    const { t, domain } = kind;
    const w = WIDTH[t];
    const row = blank(t, parts.reduce((n, p) => n + p.size(domain), 0));
    const start = STARTS[name];
    let from = 0;
    for (const p of parts) {
      const have = p.attrs.get(name);
      const n = p.size(domain);
      if (have) row.set(converted(p.adapt(have, domain), have.t, t, have.as).subarray(0, n * w), from * w);
      else if (start) for (let i = 0; i < n; i++) row.set(start, (from + i) * w);
      from += n;
    }
    out.set(name, { ...kind, a: row });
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

const cloudPart = (p: Cloud, attrs = p.attrs): Part => ({ attrs, size: () => p.n, adapt: (a) => a.a });
const instancePart = (n: number, attrs: Attrs): Part => ({ attrs, size: () => n, adapt: (a) => a.a });
const curvePart = (c: Curves, attrs = c.attrs): Part => ({ attrs, size: (d) => (d === 'POINT' ? c.pointCount : d === 'CURVE' ? c.curveCount : 0), adapt: (a, to) => adaptedCurve(c, a, to) });
const meshPart = ({ me, attrs }: GeoMesh): Part => ({ attrs, size: meshSize(me), adapt: (a, to) => adapted(me, a, to) });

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
    // A mesh without slots has an empty one for its faces
    const map = (me.slots?.length || !me.faceCount ? (me.slots ?? []) : [null]).map((mat) => {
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
    v += me.vertCount;
    e += me.edges.length / 2;
    l += me.loopCount;
    f += me.faceCount;
  }
  const me = new MeshData();
  Object.assign(me, { co, edges, loopStart, loopTotal, loopVert, materialIndex, sharpFace, sharpEdge });
  me.slots = slots;
  return new GeoMesh(me, joinAttrs(parts.map((p) => meshPart(p.mesh))));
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
  return new Cloud(parts.reduce((n, p) => n + p.points.n, 0), joinAttrs(parts.map((p) => cloudPart(p.points, withPlaces(p.points.attrs, p.m, ['position'])))));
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
  // Ids kept on whole curves are lost: Blender has them on the points
  const attrs = (p: (typeof parts)[number]): Attrs => new Map([...withPlaces(p.curves.attrs, p.m, ['position', 'handle_left', 'handle_right'])].map(([name, a]) => [name, name === 'id' && a.domain === 'CURVE' ? { ...a, domain: 'POINT', a: rowOf(a.t, p.curves.pointCount) } : a]));
  return new Curves(offsets, joinAttrs(parts.map((p) => curvePart(p.curves, attrs(p)))));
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
      return instancePart(instances.n, attrs);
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

/** What an instance gives to all that it shows, to any depth: its attributes, a value each, and what its elements' ids start from */
interface Above {
  attrs: Attrs;
  id: number;
}
/** A part's attributes with those of the instances above it, on a domain: what it has itself stays, in a type and on a
 * domain that hold both */
function spread({ attrs, size, adapt }: Part, above: Attrs, domain: Domain): Attrs {
  if (!above.size) return attrs;
  const out = new Map(attrs);
  for (const [name, a] of above) {
    if (name === 'id') continue;
    const own = attrs.get(name);
    if (own) {
      const kind = wider(own, { ...a, domain });
      out.set(name, { ...kind, a: converted(adapt(own, kind.domain), own.t, kind.t, own.as) });
      continue;
    }
    const row = rowOf(a.t, size(domain));
    for (let i = 0; i < row.length; i += a.a.length) row.set(a.a, i);
    out.set(name, { ...a, domain, a: row });
  }
  return out;
}
/** Parts made real with their ids: where any has some, each element's comes from the ids or numbers of the instances
 * above it and its own */
function withIds<P>(parts: Real<P>[]): Real<P>[] {
  if (!parts.some((p) => p.attrs.has('id') || p.above.attrs.has('id'))) return parts;
  return parts.map((p) => {
    const own = p.attrs.get('id')?.a;
    return { ...p, attrs: new Map(p.attrs).set('id', { t: 'INT', domain: 'POINT', a: Int32Array.from({ length: p.n }, (_, i) => hash2(p.above.id, own ? at(own, i) : i)) }) };
  });
}
/** A collection's objects as Realize Instances takes them: those of the collections in it before its own */
function insideFirst(g: Geo, collection: Collection): Geo {
  const { instances: from } = g;
  if (!from || !collection.children.length) return g;
  const deep = (c: Collection): Obj[] => [...c.children.flatMap(deep), ...c.objects];
  const order = deep(collection);
  const place = (i: number): number => {
    const ref = from.refs[at(from.index, i)];
    return ref && 'object' in ref ? order.indexOf(ref.object) : 0;
  };
  const which = Array.from({ length: from.n }, (_, i) => i).sort((a, b) => place(a) - place(b));
  return g.with({ instances: new Instances(from.refs, from.n, taken(from.attrs, 'INSTANCE', which)) });
}
type Real<P> = P & { m?: Mat4; attrs: Attrs; n: number; above: Above };

/** A geometry with its instances made real: what each shows, moved by its matrix, joined to the parts after them.
 * levels: how deep each instance is made real, where not all are to the end; what is below stays instances */
export function realized(g: Geo, shown: (ref: InstanceRef) => Geo, levels?: ArrayLike<number>, toPoints = false): Geo {
  if (!g.instances) return g;
  const meshes: Real<{ mesh: GeoMesh }>[] = [];
  const clouds: Real<{ points: Cloud }>[] = [];
  const curves: Real<{ curves: Curves }>[] = [];
  const kept: { instances: Instances; m?: Mat4 }[] = [];
  const walk = (geo: Geo, m: Mat4 | undefined, above: Above, left: (i: number) => number, depth: number): void => {
    if (geo.mesh) meshes.push({ mesh: geo.mesh, m, attrs: spread(meshPart(geo.mesh), above.attrs, 'POINT'), n: geo.mesh.me.vertCount, above });
    if (geo.points) clouds.push({ points: geo.points, m, attrs: spread(cloudPart(geo.points), above.attrs, 'POINT'), n: geo.points.n, above });
    const inst = geo.instances;
    if (inst && depth <= 32) {
      // Those that stay come before what is inside the others
      const stay = Array.from({ length: inst.n }, (_, i) => i).filter((i) => left(i) <= 0);
      kept.push({ instances: new Instances(stay.length ? inst.refs : [], stay.length, spread(instancePart(stay.length, taken(inst.attrs, 'INSTANCE', stay)), above.attrs, 'INSTANCE')), m });
      const made = inst.refs.map((r) => ('collection' in r ? insideFirst(shown(r), r.collection) : shown(r)));
      const { index, transforms } = inst;
      const ids = inst.attrs.get('id')?.a;
      for (let i = 0; i < inst.n; i++) {
        const ref = made[at(index, i)];
        if (!ref || left(i) <= 0) continue;
        const own = Array.from(transforms.subarray(i * 16, i * 16 + 16));
        const attrs = new Map(above.attrs);
        for (const [name, a] of inst.attrs) if (name !== '.reference_index' && name !== 'instance_transform') attrs.set(name, { ...a, a: a.a.slice(i * WIDTH[a.t], (i + 1) * WIDTH[a.t]) });
        walk(ref, m ? mul(m, own) : own, { attrs, id: hash2(above.id, ids ? at(ids, i) : i) }, () => left(i) - 1, depth + 1);
      }
    }
    // A geometry's curves come after what its instances show, as in Blender
    if (geo.curves) curves.push({ curves: geo.curves, m, attrs: spread(curvePart(geo.curves), above.attrs, toPoints ? 'POINT' : 'CURVE'), n: geo.curves.pointCount, above });
  };
  walk(g, undefined, { attrs: new Map(), id: 0 }, (i) => (levels ? at(levels, i) : Infinity), 0);
  return new Geo({
    mesh: meshes.length ? joinMeshes(withIds(meshes).map(({ mesh, m, attrs }) => ({ mesh: new GeoMesh(mesh.me, attrs), m }))) : undefined,
    points: clouds.length ? joinClouds(withIds(clouds).map(({ points, m, attrs }) => ({ points: new Cloud(points.n, attrs), m }))) : undefined,
    curves: curves.length ? joinCurves(withIds(curves).map((c) => ({ curves: new Curves(c.curves.offsets.slice(), c.attrs), m: c.m }))) : undefined,
    instances: kept.some((k) => k.instances.n) ? joinInstances(kept) : undefined
  });
}

/** The attributes of some elements of a domain, in the order given */
export function taken(attrs: Attrs, domain: Domain, which: ArrayLike<number>, to: Domain = domain): Attrs {
  const out: Attrs = new Map();
  for (const [name, a] of attrs) {
    if (a.domain !== domain) continue;
    const w = WIDTH[a.t];
    const row = rowOf(a.t, which.length);
    for (let i = 0; i < which.length; i++) {
      const from = at(which, i) * w;
      for (let k = 0; k < w; k++) row[i * w + k] = at(a.a, from + k);
    }
    out.set(name, { ...a, domain: to, a: row });
  }
  return out;
}

/** Rotations mixed as Blender mixes them: as vectors, each the rotation's axis, as long as its angle. A rotation and its
 * negative are not the same there, and what comes out is the one that turns less than half around. The fourth number
 * tells what nothing went into, whose rotation is all zeros: a color there is opaque */
export function asVectors(a: Attr, mix: (vectors: Attr) => Row): Row {
  const vectors = new Float32Array(a.a.length);
  for (let i = 0; i < a.a.length; i += 4) {
    const v: Vec3 = [at(a.a, i + 1), at(a.a, i + 2), at(a.a, i + 3)];
    vectors.set(scale(normalize(v), 2 * Math.atan2(Math.hypot(...v), at(a.a, i))), i);
  }
  const mean = mix({ ...a, t: 'RGBA', a: vectors });
  const out = rowOf('ROTATION', mean.length / 4);
  for (let i = 0; i < mean.length; i += 4) {
    const v: Vec3 = [at(mean, i), at(mean, i + 1), at(mean, i + 2)];
    if (at(mean, i + 3)) continue;
    const q = axisAngleToQuat(normalize(v), Math.hypot(...v));
    out.set(q[0] < 0 ? q.map((x) => -x) : q, i);
  }
  return out;
}

/** Colors kept as bytes, mixed as those bytes, which go in as plain numbers, and cut to whole ones */
export function asBytes(a: Attr, mix: (bytes: Attr) => Row): Row {
  const mean = mix({ ...a, as: undefined, a: Float32Array.from(a.a, (x, i) => Math.round((i % 4 === 3 ? x : toSrgb(x)) * 255)) });
  return Float32Array.from(mean, (x, i) => (i % 4 === 3 ? Math.floor(x) / 255 : toLinear(Math.floor(x) / 255)));
}

/** A sum over a number as Blender divides, in 32 bits by way of 1 over the number: a byte that is cut after it may come out one lower */
const over = (sum: number, n: number): number => f32(sum * f32(1 / n));

/** The mean of values of a type that is mixed as something else; between: each is of two, halfway. None for the
 * other types. mix: gives a color of nothing the alpha */
function asParts(a: Attr, mix: (part: Attr, alpha?: number) => Row, between = false): Row | undefined {
  if (a.t === 'ROTATION') return asVectors(a, mix);
  if (a.t === 'MATRIX') return mixedMatrices(a.a, (t, part) => mix({ ...a, t, a: part }), between ? sheared : undefined);
  if (a.as === 'BYTE_COLOR') return asBytes(a, (bytes) => mix(bytes, 255).map((x) => (between ? Math.round(x) : x)));
  return undefined;
}

/** An attribute's values on the points of curves from the curves, or a curve's as the mean of its points' */
export function adaptedCurve({ offsets, curveCount, pointCount }: Pick<Curves, 'offsets' | 'curveCount' | 'pointCount'>, a: Attr, to: Domain): Row {
  if (a.domain === to) return a.a;
  const mean = to === 'CURVE' ? asParts(a, (part) => adaptedCurve({ offsets, curveCount, pointCount }, part, to)) : undefined;
  if (mean) return mean;
  const w = WIDTH[a.t];
  const out = rowOf(a.t, to === 'POINT' ? pointCount : curveCount);
  for (let i = 0; i < curveCount; i++) {
    const [from, end] = [at(offsets, i), at(offsets, i + 1)];
    if (to === 'POINT') for (let p = from; p < end; p++) for (let k = 0; k < w; k++) out[p * w + k] = at(a.a, i * w + k);
    else
      for (let k = 0; k < w; k++) {
        let sum = 0;
        for (let p = from; p < end; p++) sum += at(a.a, p * w + k);
        // A whole number is rounded, not cut off
        out[i * w + k] = end > from ? (a.t === 'INT' ? rounded(sum / (end - from)) : over(sum, end - from)) : 0;
      }
  }
  return out;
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

/** The rotation of each edge: halfway between its vertices' */
function halfway(me: MeshData, a: Row): Row {
  const quat = (v: number): Quat => [at(a, v * 4), at(a, v * 4 + 1), at(a, v * 4 + 2), at(a, v * 4 + 3)];
  return Float32Array.from(Array.from({ length: me.edges.length / 2 }, (_, e) => slerp(quat(at(me.edges, e * 2)), quat(at(me.edges, e * 2 + 1)), 0.5)).flat());
}
/** The nearest whole number, a half away from zero */
export const rounded = (x: number): number => Math.sign(x) * Math.floor(Math.abs(x) + 0.5);

/** An attribute's values on another domain of the mesh: the mean of what meets each element; a flag is on where all
 * that make the element up are (a face's corners), or any that touch it (a vertex's faces) */
export function adapted(me: MeshData, a: Attr, to: Domain): Row {
  const from = a.domain;
  if (from === to) return a.a;
  const between = from === 'POINT' && to === 'EDGE';
  if (between && a.t === 'ROTATION') return halfway(me, a.a);
  // A corner has its vertex's or its face's as it is
  const mean = to !== 'CORNER' || from === 'EDGE' ? asParts(a, (part, alpha) => (alpha ? spreadOver(me, part, to, alpha) : adapted(me, part, to)), between) : undefined;
  return mean ?? spreadOver(me, a, to, 1);
}
/** The same of plain numbers; alpha: that of a color where nothing meets the element */
function spreadOver(me: MeshData, a: Attr, to: Domain, alpha: number): Row {
  const from = a.domain;
  const w = WIDTH[a.t];
  const sizes = meshSize(me);
  const n = sizes(to);
  const corners = me.loopCount;
  const edges = me.edges.length / 2;
  // Each pair: an element of the target and one of the source that goes into it
  const pairs = new Int32Array(2 * Math.max(2 * edges, 2 * corners));
  let size = 0;
  const pair = (t: number, s: number): void => {
    pairs[size++] = t;
    pairs[size++] = s;
  };
  const faceOf = from === 'FACE' || to === 'FACE' ? me.loopFaces() : undefined;
  const edgeOf = from === 'EDGE' || to === 'EDGE' ? edgeOfCorners(me) : undefined;
  const el = (d: Domain, c: number): number => (d === 'CORNER' ? c : d === 'POINT' ? at(me.loopVert, c) : d === 'FACE' ? at(faceOf ?? [], c) : at(edgeOf ?? [], c));
  let all = false;
  if (from === 'POINT' && to === 'EDGE') {
    for (let e = 0; e < n; e++) {
      pair(e, at(me.edges, e * 2));
      pair(e, at(me.edges, e * 2 + 1));
    }
    all = true;
  } else if (from === 'EDGE' && to === 'POINT') {
    for (let e = 0; e < edges; e++) {
      pair(at(me.edges, e * 2), e);
      pair(at(me.edges, e * 2 + 1), e);
    }
  } else if (from === 'EDGE' && to === 'CORNER') {
    // The two edges of the face that meet at the corner
    for (let f = 0; f < me.faceCount; f++) {
      const s = at(me.loopStart, f);
      const k = at(me.loopTotal, f);
      for (let i = 0; i < k; i++) {
        pair(s + i, at(edgeOf ?? [], s + i));
        pair(s + i, at(edgeOf ?? [], s + ((i + k - 1) % k)));
      }
    }
    all = true;
  } else {
    for (let c = 0; c < corners; c++) pair(el(to, c), el(from, c));
    // An edge has the corners at both its ends
    if (from === 'CORNER' && to === 'EDGE') for (let f = 0; f < me.faceCount; f++) {
      const s = at(me.loopStart, f);
      const k = at(me.loopTotal, f);
      for (let i = 0; i < k; i++) pair(at(edgeOf ?? [], s + i), s + ((i + 1) % k));
    }
    all = from === 'CORNER' || to === 'FACE' || to === 'CORNER';
  }
  const sum = new Float64Array(n * w);
  const count = new Int32Array(n);
  const flags = a.t === 'BOOLEAN';
  if (flags && all) sum.fill(1);
  for (let p = 0; p < size; p += 2) {
    const [t, s] = [at(pairs, p), at(pairs, p + 1)];
    if (t < 0 || s < 0) continue;
    count[t] = at(count, t) + 1;
    if (flags) sum[t] = all ? Math.min(at(sum, t), at(a.a, s)) : Math.max(at(sum, t), at(a.a, s));
    else for (let k = 0; k < w; k++) sum[t * w + k] = at(sum, t * w + k) + at(a.a, s * w + k);
  }
  // A vertex with edges but no corners has all of its corners on, as Blender counts it
  if (flags && from === 'CORNER' && to === 'POINT') for (let i = 0; i < me.edges.length; i++) count[at(me.edges, i)] = 1;
  const out = rowOf(a.t, n);
  for (let i = 0; i < n; i++) {
    const c = at(count, i);
    if (flags) out[i] = c ? at(sum, i) : 0;
    else for (let k = 0; k < w; k++) out[i * w + k] = c ? (a.t === 'INT' ? rounded(at(sum, i * w + k) / c) : over(at(sum, i * w + k), c)) : a.t === 'RGBA' && k === 3 ? alpha : 0;
  }
  return out;
}
