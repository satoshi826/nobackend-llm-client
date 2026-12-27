// Points and instances: scattering points on faces, putting an instance on each point, and moving instances
import { at, axisAngleToQuat, decompose, det3, eulerToMat, f32, invert, matToEuler, mul, mulQuat, normalize, quatToMat, scale, scaling, transformPoint, translation, type Mat4, type Quat, type Vec3 } from '../../math';
import { toLinear, toSrgb } from '../../colors';
import { MeshData } from '../../mesh';
import { triangulate } from '../../polyfill';
import { attributeField, attrOn, ctxOf, full, ID, pick, POSITION, selected, type Field } from '../field';
import { bitsOf, draws, hash2, hash3, unit } from '../hash';
import type { NodeCall, NodeFn } from '../node';
import { adapted, asVectors, joinInstances, rounded } from '../ops';
import { attrsOf, Cloud, Geo, GeoMesh, Instances, rowOf, WIDTH, type Attr, type Attrs, type Comp, type Domain, type InstanceRef, type Row } from '../set';
import { composed } from './geometry';
import { normals } from './input';
import { blank, changed, everywhere, taken } from './util';

/** The rotation that points Z along a vector with Y up; straight up it is half a turn */
function trackZ(v: Vec3): Quat {
  const l = f32(Math.hypot(v[0], v[1], v[2]));
  if (l === 0) return [1, 0, 0, 0];
  const flat = Math.abs(v[0]) + Math.abs(v[1]) < f32(1e-4);
  const nor: Vec3 = flat ? [1, v[0], 0] : [-v[1], v[0], 0];
  const long = Math.hypot(nor[0], nor[1]);
  const q = axisAngleToQuat([nor[0] / long, nor[1] / long, 0], Math.acos(Math.min(1, Math.max(-1, f32(v[2] / l)))));
  const m = quatToMat(q);
  const a = at(m, 8) || at(m, 9) ? -0.5 * Math.atan2(at(m, 8), at(m, 9)) : Math.PI / 2;
  const k = f32(f32(Math.sin(a)) / l);
  return mulQuat([Math.cos(a), v[0] * k, v[1] * k, v[2] * k], q);
}

/** Colors kept as bytes, mixed as those bytes and cut to whole ones */
function asBytes(a: Attr, mix: (bytes: Attr) => Row): Row {
  const mean = mix({ ...a, a: Float32Array.from(a.a, (x, i) => Math.round((i % 4 === 3 ? x : toSrgb(x)) * 255)) });
  return Float32Array.from(mean, (x, i) => (i % 4 === 3 ? Math.floor(x) / 255 : toLinear(Math.floor(x) / 255)));
}
/** A mesh's attributes at points inside its triangles: each point has three corners and their shares. Those of edges stay behind */
function mixed({ me, attrs }: GeoMesh, corners: Int32Array, shares: Float32Array): Attrs {
  const n = corners.length / 3;
  const mix = ({ t, a }: Attr): Row => {
    const w = WIDTH[t];
    const row = rowOf(t, n);
    for (let i = 0; i < n * w; i++) {
      const p = Math.floor(i / w) * 3;
      let sum = 0;
      for (let j = p; j < p + 3; j++) sum = f32(sum + f32(at(a, at(corners, j) * w + (i % w)) * at(shares, j)));
      row[i] = t === 'BOOLEAN' ? Number(sum >= 0.5) : t === 'INT' ? rounded(sum) : sum;
    }
    return row;
  };
  const out: Attrs = new Map();
  const first = Int32Array.from({ length: n }, (_, i) => at(corners, i * 3));
  for (const [name, a] of attrs) {
    if (a.domain === 'EDGE') continue;
    const onCorners: Attr = { ...a, domain: 'CORNER', a: adapted(me, a, 'CORNER') };
    // A face's value is the same at its corners, and taken as it is
    if (a.domain === 'FACE') taken(new Map([[name, onCorners]]), 'CORNER', first, 'POINT').forEach((v) => out.set(name, v));
    else out.set(name, { ...a, domain: 'POINT', a: a.t === 'ROTATION' ? asVectors(onCorners, mix) : a.as === 'BYTE_COLOR' ? asBytes(onCorners, mix) : mix(onCorners) });
  }
  return out;
}

/** Points scattered on the faces of a mesh: so many for each unit of area, more or fewer where the density field says */
function distribute(c: NodeCall, { mesh, points }: Geo, normalName: string, rotationName: string): Geo {
  if (!mesh) return new Geo({ points });
  const me = mesh.me;
  const comp: Comp = { k: 'MESH', mesh };
  const poisson = c.prop('distribute_method') === 'POISSON';
  const seed = c.int('Seed');
  const cornerCtx = ctxOf(comp, 'CORNER');
  const sel = c.field('Selection').at(cornerCtx);
  // With a distance between them, points are scattered as densely as they may be and then thinned out
  const share = c.field(poisson ? 'Density Factor' : 'Density').at(cornerCtx);
  const wanted = (l: number): number => (pick(sel, l) ? Math.max(0, pick(share, l)) : 0);
  const most = poisson ? c.num('Density Max') : 0;
  // The normals a render shades with, mixed inside each triangle, or the triangle's own
  const shading = c.on('use_legacy_normal') ? undefined : normals(true).at(cornerCtx);
  const corners: number[] = [];
  const shares: number[] = [];
  const co: number[] = [];
  const directions: number[] = [];
  const ids: number[] = [];
  const stays: boolean[] = [];
  let tri = 0;
  for (let f = 0; f < me.faceCount; f++) {
    const cut = triangulate(me, f);
    for (let t = 0; t < cut.length; t += 3, tri++) {
      const [l0, l1, l2] = [at(cut, t), at(cut, t + 1), at(cut, t + 2)];
      const [a, b, d] = [me.vert(at(me.loopVert, l0)), me.vert(at(me.loopVert, l1)), me.vert(at(me.loopVert, l2))];
      const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const [vx, vy, vz] = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
      const n: Vec3 = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
      const twice = Math.hypot(n[0], n[1], n[2]);
      const density = poisson ? most : (wanted(l0) + wanted(l1) + wanted(l2)) / 3;
      const expected = f32(f32(twice / 2) * f32(density));
      const draw = draws(hash2(tri, Math.imul(seed, 5383843)));
      // The whole part for sure, and one more as often as the rest says
      const count = Math.floor(expected) + Number(draw() < f32(expected - Math.floor(expected)));
      for (let p = 0; p < count; p++) {
        let [u, v] = [draw(), draw()];
        if (f32(u + v) > 1) [u, v] = [f32(1 - u), f32(1 - v)];
        const w = f32(f32(1 - u) - v);
        corners.push(l0, l1, l2);
        shares.push(u, v, w);
        for (let k = 0; k < 3; k++) co.push(at(a, k) * u + at(b, k) * v + at(d, k) * w);
        const mix = (k: number): number => (shading ? pick(shading, l0, k) * u + pick(shading, l1, k) * v + pick(shading, l2, k) * w : at(n, k));
        directions.push(...normalize([mix(0), mix(1), mix(2)]));
        const hash = hash3(bitsOf(u), bitsOf(v), bitsOf(w));
        ids.push(hash2(hash, tri) | 0);
        stays.push(!poisson || unit(hash) < wanted(l0) * u + wanted(l1) * v + wanted(l2) * w);
      }
    }
  }
  const near = tooNear(co, poisson ? c.num('Distance Min') : 0);
  const which = thinned(ids.map((_, i) => i), (i) => !near.has(i) && stays[i] === true);
  const n = which.length;
  const part = (from: number[], w: number): Float32Array => {
    const out = new Float32Array(n * w);
    for (let i = 0; i < n; i++) for (let k = 0; k < w; k++) out[i * w + k] = at(from, at(which, i) * w + k);
    return out;
  };
  const cornersOf = Int32Array.from(part(corners, 3));
  const attrs = mixed(mesh, cornersOf, part(shares, 3));
  attrs.set('position', { t: 'VECTOR', domain: 'POINT', a: part(co, 3) });
  attrs.set('radius', { t: 'VALUE', domain: 'POINT', a: new Float32Array(n).fill(0.05) });
  attrs.set('id', { t: 'INT', domain: 'POINT', a: Int32Array.from(which, (i) => at(ids, i)) });
  const nor = part(directions, 3);
  attrs.set(normalName, { t: 'VECTOR', domain: 'POINT', a: nor });
  const rot = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) rot.set(trackZ([at(nor, i * 3), at(nor, i * 3 + 1), at(nor, i * 3 + 2)]), i * 4);
  attrs.set(rotationName, { t: 'ROTATION', domain: 'POINT', a: rot });
  return new Geo({ points: new Cloud(n, attrs) });
}

/** The points nearer than a distance to one before them that stays */
function tooNear(co: number[], distance: number): Set<number> {
  const out = new Set<number>();
  if (distance <= 0) return out;
  const grid = new Map<string, number[]>();
  for (let i = 0; i < co.length / 3; i++) {
    const [x, y, z] = [at(co, i * 3), at(co, i * 3 + 1), at(co, i * 3 + 2)];
    const [cx, cy, cz] = [Math.floor(x / distance), Math.floor(y / distance), Math.floor(z / distance)];
    for (let dx = -1; dx <= 1 && !out.has(i); dx++) for (let dy = -1; dy <= 1 && !out.has(i); dy++) for (let dz = -1; dz <= 1 && !out.has(i); dz++) for (const j of grid.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) if (Math.hypot(x - at(co, j * 3), y - at(co, j * 3 + 1), z - at(co, j * 3 + 2)) <= distance) out.add(i);
    const key = `${cx},${cy},${cz}`;
    if (!out.has(i)) grid.set(key, [...(grid.get(key) ?? []), i]);
  }
  return out;
}
/** A list without some of it, in Blender's order: from the end on, the last takes the place of each that goes */
function thinned(list: number[], stays: (i: number) => boolean): number[] {
  const out = [...list];
  for (let i = out.length - 1; i >= 0; i--) {
    if (stays(at(out, i))) continue;
    out[i] = at(out, out.length - 1);
    out.pop();
  }
  return out;
}

/** The rows of a matrix for each of n elements, from a place, a rotation and a scale each */
function matrices(n: number, place: (i: number, k: number) => number, rotation: (i: number, k: number) => number, scale: (i: number, k: number) => number): Float32Array {
  const out = new Float32Array(n * 16);
  for (let i = 0; i < n; i++) out.set(composed([place(i, 0), place(i, 1), place(i, 2)], [rotation(i, 0), rotation(i, 1), rotation(i, 2), rotation(i, 3)], [scale(i, 0), scale(i, 1), scale(i, 2)]), i * 16);
  return out;
}

function instanceOnPoints(c: NodeCall, points: Geo): Geo {
  const instance = c.geo('Instance');
  const pick1 = c.field('Pick Instance');
  const parts: Instances[] = [];
  for (const comp of points.comps) {
    const ctx = ctxOf(comp, 'POINT');
    const which = selected(c.field('Selection'), comp, 'POINT');
    const [pos, rot, scale, picks, index] = [POSITION.at(ctx), c.field('Rotation').at(ctx), c.field('Scale').at(ctx), pick1.at(ctx), (c.linked('Instance Index') ? c.field('Instance Index') : ID).at(ctx)];
    const n = which.length;
    const transforms = matrices(n, (i, k) => pick(pos, at(which, i), k), (i, k) => pick(rot, at(which, i), k), (i, k) => pick(scale, at(which, i), k));
    // Picked: each point shows one of the instances of the geometry, by its index; else all show the geometry whole
    const from = instance.instances;
    const refs: InstanceRef[] = [{ geometry: instance }, { geometry: new Geo() }, ...(from?.refs ?? [])];
    const ref = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const p = at(which, i);
      if (!pick(picks, p)) continue;
      // None to pick from: the point shows nothing
      ref[i] = 1;
      if (from?.n) {
        const j = ((pick(index, p) % from.n) + from.n) % from.n;
        ref[i] = at(from.index, j) + 2;
        // The picked instance keeps its own matrix under the point's
        transforms.set(mul(Array.from(transforms.subarray(i * 16, i * 16 + 16)), Array.from({ length: 16 }, (_, k) => at(from.transforms, j * 16 + k))), i * 16);
      }
    }
    const attrs = taken(attrsOf(comp), 'POINT', which, 'INSTANCE');
    attrs.delete('position');
    attrs.delete('radius');
    attrs.set('.reference_index', { t: 'INT', domain: 'INSTANCE', a: ref });
    attrs.set('instance_transform', { t: 'MATRIX', domain: 'INSTANCE', a: transforms });
    parts.push(new Instances(refs, n, attrs));
  }
  if (!parts.length) return new Geo();
  const [only] = parts;
  if (parts.length === 1 && only) return new Geo({ instances: unusedDropped(only) });
  return new Geo({ instances: unusedDropped(joinAll(parts)) });
}
const joinAll = (parts: Instances[]): Instances => joinInstances(parts.map((instances) => ({ instances })));
/** The same instances with only the references some instance shows */
function unusedDropped(inst: Instances): Instances {
  const usedRefs = [...new Set(inst.index)].sort((a, b) => a - b);
  if (usedRefs.length === inst.refs.length) return inst;
  const to = new Map(usedRefs.map((r, i) => [r, i]));
  const attrs = new Map(inst.attrs);
  attrs.set('.reference_index', { t: 'INT', domain: 'INSTANCE', a: Int32Array.from(inst.index, (r) => to.get(r) ?? 0) });
  return new Instances(usedRefs.flatMap((r) => inst.refs[r] ?? []), inst.n, attrs);
}

/** Each selected instance's matrix replaced by what a function makes of it */
function movedInstances(c: NodeCall, fields: Field[], move: (m: Mat4, get: (j: number, k: number) => number) => Mat4): Geo {
  return changed(
    c.geo('Instances'),
    (comp) => {
      if (comp.k !== 'INSTANCES') return;
      const ctx = ctxOf(comp, 'INSTANCE');
      const sel = c.field('Selection').at(ctx);
      const vs = fields.map((f) => f.at(ctx));
      const t = Float32Array.from(comp.instances.transforms);
      for (let i = 0; i < ctx.n; i++) {
        if (!pick(sel, i)) continue;
        t.set(move(Array.from(t.subarray(i * 16, i * 16 + 16)), (j, k) => { const v = vs[j]; return v ? pick(v, i, k) : 0; }), i * 16);
      }
      comp.instances.attrs.set('instance_transform', { t: 'MATRIX', domain: 'INSTANCE', a: t });
    },
    ['INSTANCES']
  );
}
/** A turn or a scale about a point */
const about = (p: Vec3, m: Mat4): Mat4 => mul(mul(translation(p), m), translation([-p[0], -p[1], -p[2]]));

/** Points of some elements of a part: where a field says, with the attributes of those elements */
function pointsFrom(comp: Comp, domain: Domain, c: NodeCall): Cloud {
  const which = selected(c.field('Selection'), comp, domain);
  const ctx = ctxOf(comp, domain);
  const pos = (c.linked('Position') ? c.field('Position') : POSITION).at(ctx);
  const radius = c.field('Radius').at(ctx);
  // A mesh's attributes come along from every domain
  const all = new Map([...attrsOf(comp).keys()].flatMap((name) => { const a = attrOn(ctx, name); return a ? [[name, a] as const] : []; }));
  const attrs = taken(all, domain, which, 'POINT');
  attrs.delete('.reference_index');
  attrs.delete('instance_transform');
  const n = which.length;
  const co = new Float32Array(n * 3);
  const r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) co[i * 3 + k] = pick(pos, at(which, i), k);
    r[i] = pick(radius, at(which, i));
  }
  attrs.set('position', { t: 'VECTOR', domain: 'POINT', a: co });
  attrs.set('radius', { t: 'VALUE', domain: 'POINT', a: r });
  return new Cloud(n, attrs);
}
const MODES: Record<string, Domain | undefined> = { VERTICES: 'POINT', EDGES: 'EDGE', FACES: 'FACE', CORNERS: 'CORNER' };

export const POINT_NODES: Record<string, NodeFn> = {
  GeometryNodeDistributePointsOnFaces: (c) => {
    const [normal, rotation] = [c.anonymous(), c.anonymous()];
    return { Points: () => everywhere(c, c.geo('Mesh'), (g) => distribute(c, g, normal, rotation)), Normal: attributeField(normal, 'VECTOR'), Rotation: attributeField(rotation, 'ROTATION') };
  },
  GeometryNodeInstanceOnPoints: (c) => ({ Instances: () => everywhere(c, c.geo('Points'), (g) => instanceOnPoints(c, g)) }),
  GeometryNodeTranslateInstances: (c) => ({
    Instances: () => {
      const local = c.field('Local Space');
      return movedInstances(c, [c.field('Translation'), local], (m, get) => {
        const t = translation([get(0, 0), get(0, 1), get(0, 2)]);
        return get(1, 0) ? mul(m, t) : mul(t, m);
      });
    }
  }),
  GeometryNodeRotateInstances: (c) => ({
    Instances: () =>
      movedInstances(c, [c.field('Rotation'), c.field('Pivot Point'), c.field('Local Space')], (m, get) => {
        const r = quatToMat([get(0, 0), get(0, 1), get(0, 2), get(0, 3)]);
        const pivot: Vec3 = [get(1, 0), get(1, 1), get(1, 2)];
        if (!get(2, 0)) return mul(about(pivot, r), m);
        // About the pivot and the axes of the instance's own space, with its scale left as it is. Where a scale mirrors
        // them, each of the three Euler angles goes the other way round
        const own = quatToMat(decompose(m).r);
        const turn = det3(m) < 0 ? eulerToMat(scale(matToEuler(r), -1)) : r;
        return mul(about(transformPoint(m, pivot), mul(mul(own, turn), invert(own))), m);
      })
  }),
  GeometryNodeScaleInstances: (c) => ({
    Instances: () =>
      movedInstances(c, [c.field('Scale'), c.field('Center'), c.field('Local Space')], (m, get) => {
        const s = about([get(1, 0), get(1, 1), get(1, 2)], scaling([get(0, 0), get(0, 1), get(0, 2)]));
        return get(2, 0) ? mul(m, s) : mul(s, m);
      })
  }),
  GeometryNodeInstancesToPoints: (c) => ({
    Points: () => {
      const inst = c.geo('Instances').instances;
      return inst ? new Geo({ points: pointsFrom({ k: 'INSTANCES', instances: inst }, 'INSTANCE', c) }) : new Geo();
    }
  }),
  GeometryNodeMeshToPoints: (c) => ({
    Points: () => everywhere(c, c.geo('Mesh'), ({ mesh }) => new Geo(mesh && { points: pointsFrom({ k: 'MESH', mesh }, MODES[c.prop('mode')] ?? 'POINT', c) }))
  }),
  GeometryNodePoints: (c) => ({
    Geometry: () => {
      const n = Math.max(0, c.int('Count'));
      const cloud = new Cloud(n, new Map([['position', { t: 'VECTOR', domain: 'POINT', a: blank('VECTOR', n) }]]));
      const ctx = ctxOf({ k: 'POINTCLOUD', points: cloud }, 'POINT');
      cloud.attrs.set('radius', { t: 'VALUE', domain: 'POINT', a: full(c.field('Radius').at(ctx), n) });
      cloud.attrs.set('position', { t: 'VECTOR', domain: 'POINT', a: full(c.field('Position').at(ctx), n) });
      return new Geo({ points: cloud });
    }
  }),
  GeometryNodePointsToVertices: (c) => ({
    Mesh: () =>
      everywhere(c, c.geo('Points'), ({ points }) => {
        if (!points) return new Geo();
        const attrs = taken(points.attrs, 'POINT', selected(c.field('Selection'), { k: 'POINTCLOUD', points }, 'POINT'));
        const me = new MeshData();
        me.co = attrs.get('position')?.a ?? new Float32Array();
        attrs.delete('position');
        attrs.delete('radius');
        return new Geo({ mesh: new GeoMesh(me, attrs) });
      })
  })
};
