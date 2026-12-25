// Points and instances: scattering points on faces, putting an instance on each point, and moving instances
import { at, axisAngleToQuat, decompose, f32, mul, mulQuat, quatToMat, translation, type Mat4, type Quat, type Vec3 } from '../../math';
import { MeshData } from '../../mesh';
import { triangulate } from '../../polyfill';
import { attributeField, ctxOf, full, pick, POSITION, selected, type Field } from '../field';
import { hash2, hash3, unit } from '../hash';
import type { NodeCall, NodeFn } from '../node';
import { adapted, joinInstances } from '../ops';
import { Cloud, Geo, GeoMesh, Instances, rowOf, sizeOf, WIDTH, type Attr, type Attrs, type Comp, type Domain, type InstanceRef } from '../set';
import { composed } from './geometry';
import { blank, changed, taken } from './util';

/** The rotation that points Z along a vector with Y up, as Vector.to_track_quat('Z', 'Y') gives it */
export function trackZ(v: Vec3): Quat {
  const l = f32(Math.hypot(v[0], v[1], v[2]));
  if (l === 0) return [1, 0, 0, 0];
  const flat = Math.abs(v[0]) + Math.abs(v[1]) < f32(1e-4);
  const nor: Vec3 = flat ? [1, v[0], 0] : [-v[1], v[0], 0];
  const long = Math.hypot(nor[0], nor[1]);
  const q = axisAngleToQuat([nor[0] / long, nor[1] / long, 0], Math.acos(Math.min(1, Math.max(-1, f32(v[2] / l)))));
  const m = quatToMat(q);
  const a = -0.5 * Math.atan2(-at(m, 8), -at(m, 9));
  const k = f32(f32(Math.sin(a)) / l);
  return mulQuat([Math.cos(a), v[0] * k, v[1] * k, v[2] * k], q);
}

/** The attributes of a mesh's corners, mixed at points inside its triangles: each point has three corners and their shares */
function mixed(mesh: GeoMesh, corners: Int32Array, shares: Float32Array): Attrs {
  const n = corners.length / 3;
  const out: Attrs = new Map();
  for (const [name, a] of mesh.attrs) {
    if (name.startsWith('.a_') && a.domain === 'EDGE') continue;
    const onCorners: Attr = a.domain === 'CORNER' ? a : { ...a, domain: 'CORNER', a: adapted(mesh.me, a, 'CORNER') };
    const w = WIDTH[a.t];
    const row = rowOf(a.t, n);
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < w; k++) {
        let sum = 0;
        for (let j = 0; j < 3; j++) sum += at(onCorners.a, at(corners, i * 3 + j) * w + k) * at(shares, i * 3 + j);
        row[i * w + k] = a.t === 'BOOLEAN' ? Number(sum >= 0.5) : a.t === 'INT' ? Math.round(sum) : sum;
      }
    }
    out.set(name, { t: a.t, domain: 'POINT', a: row, ...(a.as === 'FLOAT2' ? { as: a.as } : {}) });
  }
  return out;
}

/** Points scattered on the faces of a mesh: so many for each unit of area, more or fewer where the density field says */
function distribute(c: NodeCall): { points: Geo; normal: string; rotation: string } {
  const [normalName, rotationName] = [c.anonymous(), c.anonymous()];
  const mesh = c.geo('Mesh').mesh;
  if (!mesh) return { points: new Geo(), normal: normalName, rotation: rotationName };
  const me = mesh.me;
  const comp: Comp = { k: 'MESH', mesh };
  const poisson = c.prop('distribute_method') === 'POISSON';
  const seed = c.int('Seed');
  const sel = c.field('Selection').at(ctxOf(comp, 'FACE'));
  const cornerCtx = ctxOf(comp, 'CORNER');
  const density = poisson ? c.field('Density Factor').at(cornerCtx) : c.field('Density').at(cornerCtx);
  const most = poisson ? c.num('Density Max') : 1;
  const corners: number[] = [];
  const shares: number[] = [];
  const co: number[] = [];
  const normals: number[] = [];
  const ids: number[] = [];
  let tri = 0;
  for (let f = 0; f < me.faceCount; f++) {
    const cut = triangulate(me, f);
    for (let t = 0; t < cut.length; t += 3, tri++) {
      if (!pick(sel, f)) continue;
      const [l0, l1, l2] = [at(cut, t), at(cut, t + 1), at(cut, t + 2)];
      const [a, b, d] = [me.vert(at(me.loopVert, l0)), me.vert(at(me.loopVert, l1)), me.vert(at(me.loopVert, l2))];
      const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const [vx, vy, vz] = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
      const n: Vec3 = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
      const twice = Math.hypot(n[0], n[1], n[2]);
      const mean = (Math.max(0, pick(density, l0)) + Math.max(0, pick(density, l1)) + Math.max(0, pick(density, l2))) / 3;
      const expected = (twice / 2) * mean * most;
      // The whole part for sure, and one more as often as the rest says
      const count = Math.floor(expected) + Number(unit(hash3(seed, tri, 0x51ed)) < expected - Math.floor(expected));
      for (let p = 0; p < count; p++) {
        let u = unit(hash3(seed, tri, p * 2 + 1));
        let v = unit(hash3(seed ^ 0x9e3779b9, tri, p * 2 + 2));
        if (u + v > 1) [u, v] = [1 - u, 1 - v];
        const w = 1 - u - v;
        corners.push(l0, l1, l2);
        shares.push(w, u, v);
        co.push(a[0] + ux * u + vx * v, a[1] + uy * u + vy * v, a[2] + uz * u + vz * v);
        normals.push(twice ? n[0] / twice : 0, twice ? n[1] / twice : 0, twice ? n[2] / twice : 1);
        ids.push(hash2(tri, p) | 0);
      }
    }
  }
  let which: Int32Array = Int32Array.from({ length: ids.length }, (_, i) => i);
  if (poisson) which = spaced(co, c.num('Distance Min'), which);
  const n = which.length;
  const part = (from: number[], w: number): Float32Array => {
    const out = new Float32Array(n * w);
    for (let i = 0; i < n; i++) for (let k = 0; k < w; k++) out[i * w + k] = at(from, at(which, i) * w + k);
    return out;
  };
  const cornersOf = Int32Array.from(part(corners, 3));
  const attrs = mixed(mesh, cornersOf, part(shares, 3));
  attrs.set('position', { t: 'VECTOR', domain: 'POINT', a: part(co, 3) });
  attrs.set('id', { t: 'INT', domain: 'POINT', a: Int32Array.from(which, (i) => at(ids, i)) });
  const nor = part(normals, 3);
  attrs.set(normalName, { t: 'VECTOR', domain: 'POINT', a: nor });
  const rot = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) rot.set(trackZ([at(nor, i * 3), at(nor, i * 3 + 1), at(nor, i * 3 + 2)]), i * 4);
  attrs.set(rotationName, { t: 'ROTATION', domain: 'POINT', a: rot });
  return { points: new Geo({ points: new Cloud(n, attrs) }), normal: normalName, rotation: rotationName };
}

/** The points that are left when none may be nearer than a distance to one before it */
function spaced(co: number[], distance: number, which: Int32Array): Int32Array {
  if (distance <= 0) return which;
  const cell = distance;
  const grid = new Map<string, number[]>();
  const kept: number[] = [];
  for (const i of which) {
    const [x, y, z] = [at(co, i * 3), at(co, i * 3 + 1), at(co, i * 3 + 2)];
    const [cx, cy, cz] = [Math.floor(x / cell), Math.floor(y / cell), Math.floor(z / cell)];
    let near = false;
    for (let dx = -1; dx <= 1 && !near; dx++) for (let dy = -1; dy <= 1 && !near; dy++) for (let dz = -1; dz <= 1 && !near; dz++) for (const j of grid.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) if (Math.hypot(x - at(co, j * 3), y - at(co, j * 3 + 1), z - at(co, j * 3 + 2)) < distance) near = true;
    if (near) continue;
    kept.push(i);
    const key = `${cx},${cy},${cz}`;
    grid.set(key, [...(grid.get(key) ?? []), i]);
  }
  return Int32Array.from(kept);
}

/** The rows of a matrix for each of n elements, from a place, a rotation and a scale each */
function matrices(n: number, place: (i: number, k: number) => number, rotation: (i: number, k: number) => number, scale: (i: number, k: number) => number): Float32Array {
  const out = new Float32Array(n * 16);
  for (let i = 0; i < n; i++) out.set(composed([place(i, 0), place(i, 1), place(i, 2)], [rotation(i, 0), rotation(i, 1), rotation(i, 2), rotation(i, 3)], [scale(i, 0), scale(i, 1), scale(i, 2)]), i * 16);
  return out;
}

function instanceOnPoints(c: NodeCall): Geo {
  const points = c.geo('Points');
  const instance = c.geo('Instance');
  const pick1 = c.field('Pick Instance');
  const parts: Instances[] = [];
  for (const comp of points.comps) {
    if (comp.k === 'INSTANCES') continue;
    const ctx = ctxOf(comp, 'POINT');
    const which = selected(c.field('Selection'), comp, 'POINT');
    const [pos, rot, scale, picks, index] = [POSITION.at(ctx), c.field('Rotation').at(ctx), c.field('Scale').at(ctx), pick1.at(ctx), c.field('Instance Index').at(ctx)];
    const n = which.length;
    const transforms = matrices(n, (i, k) => pick(pos, at(which, i), k), (i, k) => pick(rot, at(which, i), k), (i, k) => pick(scale, at(which, i), k));
    // Picked: each point shows one of the instances of the geometry, by its index; else all show the geometry whole
    const from = instance.instances;
    const refs: InstanceRef[] = [{ geometry: instance }, ...(from?.refs ?? [])];
    const ref = new Int32Array(n);
    if (from?.n) {
      for (let i = 0; i < n; i++) {
        const p = at(which, i);
        if (!pick(picks, p)) continue;
        const j = ((pick(index, p) % from.n) + from.n) % from.n;
        ref[i] = at(from.index, j) + 1;
        // The picked instance keeps its own matrix under the point's
        transforms.set(mul(Array.from(transforms.subarray(i * 16, i * 16 + 16)), Array.from({ length: 16 }, (_, k) => at(from.transforms, j * 16 + k))), i * 16);
      }
    }
    const attrs = taken(comp.k === 'MESH' ? comp.mesh.attrs : comp.k === 'CURVE' ? comp.curves.attrs : comp.points.attrs, 'POINT', which, 'INSTANCE');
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
const origin = (m: Mat4): Vec3 => [at(m, 3), at(m, 7), at(m, 11)];

/** Points of some elements of a part: where a field says, with the attributes of those elements */
function pointsFrom(comp: Comp, domain: Domain, c: NodeCall): Cloud {
  const which = selected(c.field('Selection'), comp, domain);
  const ctx = ctxOf(comp, domain);
  const pos = (c.linked('Position') ? c.field('Position') : POSITION).at(ctx);
  const radius = c.field('Radius').at(ctx);
  const from = comp.k === 'MESH' ? comp.mesh.attrs : comp.k === 'INSTANCES' ? comp.instances.attrs : comp.k === 'CURVE' ? comp.curves.attrs : comp.points.attrs;
  const attrs = taken(from, domain, which, 'POINT');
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
    let made: ReturnType<typeof distribute> | undefined;
    const get = () => (made ??= distribute(c));
    return { Points: () => get().points, Normal: () => attributeField(get().normal, 'VECTOR'), Rotation: () => attributeField(get().rotation, 'ROTATION') };
  },
  GeometryNodeInstanceOnPoints: (c) => ({ Instances: () => instanceOnPoints(c) }),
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
        const back: Vec3 = [-pivot[0], -pivot[1], -pivot[2]];
        if (get(2, 0)) {
          // About the pivot in the instance's own space, with its scale left as it is
          const { t, r: own, s } = decompose(m);
          const turned = mul(mul(mul(quatToMat(own), translation(pivot)), r), translation(back));
          return mul(mul(translation(t), turned), [s[0], 0, 0, 0, 0, s[1], 0, 0, 0, 0, s[2], 0, 0, 0, 0, 1]);
        }
        const o = origin(m);
        const about: Vec3 = [o[0] + pivot[0], o[1] + pivot[1], o[2] + pivot[2]];
        return mul(mul(mul(translation(about), r), translation([-about[0], -about[1], -about[2]])), m);
      })
  }),
  GeometryNodeScaleInstances: (c) => ({
    Instances: () =>
      movedInstances(c, [c.field('Scale'), c.field('Center'), c.field('Local Space')], (m, get) => {
        const s: Mat4 = [get(0, 0), 0, 0, 0, 0, get(0, 1), 0, 0, 0, 0, get(0, 2), 0, 0, 0, 0, 1];
        const center: Vec3 = [get(1, 0), get(1, 1), get(1, 2)];
        const back: Vec3 = [-center[0], -center[1], -center[2]];
        if (get(2, 0)) return mul(mul(mul(m, translation(center)), s), translation(back));
        const o = origin(m);
        const about: Vec3 = [o[0] + center[0], o[1] + center[1], o[2] + center[2]];
        return mul(mul(mul(translation(about), s), translation([-about[0], -about[1], -about[2]])), m);
      })
  }),
  GeometryNodeInstancesToPoints: (c) => ({
    Points: () => {
      const inst = c.geo('Instances').instances;
      return inst ? new Geo({ points: pointsFrom({ k: 'INSTANCES', instances: inst }, 'INSTANCE', c) }) : new Geo();
    }
  }),
  GeometryNodeMeshToPoints: (c) => ({
    Points: () => {
      const g = c.geo('Mesh');
      return g.mesh ? g.with({ mesh: undefined, points: pointsFrom({ k: 'MESH', mesh: g.mesh }, MODES[c.prop('mode')] ?? 'POINT', c) }) : g;
    }
  }),
  GeometryNodePoints: (c) => ({
    Points: () => {
      const n = Math.max(0, c.int('Count'));
      const cloud = new Cloud(n, new Map([['position', { t: 'VECTOR', domain: 'POINT', a: blank('VECTOR', n) }]]));
      const ctx = ctxOf({ k: 'POINTCLOUD', points: cloud }, 'POINT');
      cloud.attrs.set('radius', { t: 'VALUE', domain: 'POINT', a: full(c.field('Radius').at(ctx), n) });
      cloud.attrs.set('position', { t: 'VECTOR', domain: 'POINT', a: full(c.field('Position').at(ctx), n) });
      return new Geo({ points: cloud });
    }
  }),
  GeometryNodePointsToVertices: (c) => ({
    Mesh: () => {
      const g = c.geo('Points');
      if (!g.points) return g;
      const comp: Comp = { k: 'POINTCLOUD', points: g.points };
      const which = selected(c.field('Selection'), comp, 'POINT');
      const attrs = taken(g.points.attrs, 'POINT', which);
      const me = new MeshData();
      me.co = attrs.get('position')?.a ?? new Float32Array(sizeOf(comp, 'POINT') * 3);
      attrs.delete('position');
      return g.with({ points: undefined, mesh: new GeoMesh(me, attrs) });
    }
  })
};
