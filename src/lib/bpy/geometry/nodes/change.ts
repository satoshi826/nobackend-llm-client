// The nodes that change what is on a geometry's parts and leave the parts as they are: materials, attributes and
// instances' matrices; and the box around a geometry
import { at, type Vec3 } from '../../math';
import { Material } from '../../scene';
import { Drawn } from '../curve-eval';
import { constant, ctxOf, each, pick, reading, type Field } from '../field';
import type { NodeCall, NodeFn } from '../node';
import { adapted } from '../ops';
import { attrsOf, Geo, GeoMesh, writeAttr, type Attr } from '../set';
import { cube } from './mesh';
import { changed, everywhere, store } from './util';

const materialOf = (c: NodeCall, id: string): Material | null => {
  const m = c.thing(id);
  return m instanceof Material ? m : null;
};

/** What no geometry is without */
const KEPT = ['position', '.reference_index', 'instance_transform'];
/** Whether Remove Named Attribute takes a name: one star in a pattern stands for anything, and one with more takes none */
function takes(pattern: string, wild: boolean): (name: string) => boolean {
  const [start = '', end, ...more] = wild ? pattern.split('*') : [pattern];
  if (more.length || !pattern) return () => false;
  return end === undefined ? (name) => name === pattern : (name) => name.length >= start.length + end.length && name.startsWith(start) && name.endsWith(end);
}
function removed(c: NodeCall): Geo {
  const mode = c.text('Pattern Mode');
  if (!mode) return c.geo('Geometry');
  const takesName = takes(c.text('Name'), mode === 'Wildcard');
  // A name that starts with a dot is an attribute only the nodes see
  const goes = (name: string): boolean => takesName(name) && !KEPT.includes(name) && !name.startsWith('.');
  const strip = (g: Geo): Geo =>
    changed(g, (comp) => {
      const attrs = attrsOf(comp);
      for (const name of attrs.keys()) if (goes(name)) attrs.delete(name);
      if (comp.k === 'MESH') {
        const { me } = comp.mesh;
        if (goes('material_index')) me.materialIndex = new Int32Array(me.faceCount);
        if (goes('sharp_face')) me.sharpFace = new Uint8Array(me.faceCount);
        if (goes('sharp_edge')) me.sharpEdge = new Uint8Array(me.edges.length / 2);
      }
      // Curves of no type are Catmull-Rom ones
      if (comp.k === 'CURVE' && goes('curve_type')) attrs.set('curve_type', { t: 'INT', domain: 'CURVE', a: new Int32Array(comp.curves.curveCount), as: 'INT8' });
    });
  return changed(everywhere(c, c.geo('Geometry'), strip), (comp) => {
    if (comp.k === 'INSTANCES') for (const name of comp.instances.attrs.keys()) if (goes(name)) comp.instances.attrs.delete(name);
  });
}

/** How large a point without a radius is */
const RADIUS = 0.01;
/** The box around a geometry's own points, not what its instances show; none: it has no points */
function bounds(g: Geo, radius: boolean): [Vec3, Vec3] | undefined {
  const [min, max]: [Vec3, Vec3] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
  const take = (co: ArrayLike<number>, r: (i: number) => number): void => {
    for (let i = 0; i < co.length; i++) {
      const k = i % 3;
      min[k] = Math.min(at(min, k), at(co, i) - r(Math.floor(i / 3)));
      max[k] = Math.max(at(max, k), at(co, i) + r(Math.floor(i / 3)));
    }
  };
  const sizes = (a: Attr | undefined) => (i: number): number => (radius ? (a ? at(a.a, i) : RADIUS) : 0);
  if (g.mesh) take(g.mesh.me.co, () => 0);
  if (g.points) take(g.points.attrs.get('position')?.a ?? [], sizes(g.points.attrs.get('radius')));
  if (g.curves) {
    const d = new Drawn(g.curves);
    const r = g.curves.attrs.get('radius');
    take(d.co, sizes(r && d.mix.of(r)));
  }
  return max[0] >= min[0] ? [min, max] : undefined;
}
function box(min: Vec3, max: Vec3): Geo {
  const { me, uv } = cube([max[0] - min[0], max[1] - min[1], max[2] - min[2]], [2, 2, 2]);
  me.co = me.co.map((x, i) => x + (at(min, i % 3) + at(max, i % 3)) / 2);
  return new Geo({ mesh: new GeoMesh(me, new Map([['uv_map', { t: 'VECTOR', domain: 'CORNER', a: uv, as: 'FLOAT2' }]])) });
}

export const OWN_TRANSFORM = reading('MATRIX', ({ comp }) => (comp?.k === 'INSTANCES' ? comp.instances.transforms : undefined));

export const CHANGE_NODES: Record<string, NodeFn> = {
  GeometryNodeSetMaterialIndex: (c) => ({ Geometry: () => everywhere(c, c.geo('Geometry'), (g) => changed(g, (comp) => {
    const index = each('INT', [c.field('Material Index')], (get, put) => put(0, Math.max(0, get(0))));
    store(comp, 'material_index', 'INT', 'FACE', index, c.field('Selection'));
  }, ['MESH'])) }),
  GeometryNodeReplaceMaterial: (c) => ({
    Geometry: () => {
      const [old, now] = [materialOf(c, 'Old'), materialOf(c, 'New')];
      return everywhere(c, c.geo('Geometry'), (g) =>
        changed(g, (comp) => {
          if (comp.k === 'MESH') comp.mesh.me.slots = comp.mesh.me.slots?.map((m) => (m === old ? now : m));
        }, ['MESH'])
      );
    }
  }),
  GeometryNodeMaterialSelection: (c) => {
    const material = materialOf(c, 'Material');
    return {
      Selection: reading('BOOLEAN', ({ comp, domain }) => {
        if (comp?.k !== 'MESH') return undefined;
        const { me } = comp.mesh;
        return adapted(me, { t: 'BOOLEAN', domain: 'FACE', a: Uint8Array.from(me.materialIndex, (i) => Number(me.slots?.[i] === material)) }, domain);
      })
    };
  },
  GeometryNodeRemoveAttribute: (c) => ({ Geometry: () => removed(c) }),
  GeometryNodeInstanceTransform: () => ({ Transform: OWN_TRANSFORM }),
  GeometryNodeSetInstanceTransform: (c) => ({
    Instances: () =>
      changed(c.geo('Instances'), (comp) => {
        const ctx = ctxOf(comp, 'INSTANCE');
        const [sel, to] = [c.field('Selection').at(ctx), (c.linked('Transform') ? c.field('Transform') : OWN_TRANSFORM).at(ctx)];
        if (comp.k !== 'INSTANCES') return;
        const a = comp.instances.transforms.slice();
        for (let i = 0; i < ctx.n; i++) if (pick(sel, i)) for (let k = 0; k < 16; k++) a[i * 16 + k] = pick(to, i, k);
        writeAttr(comp, 'instance_transform', { t: 'MATRIX', domain: 'INSTANCE', a });
      }, ['INSTANCES'])
  }),
  GeometryNodeBoundBox: (c) => {
    const radius = c.bool('Use Radius');
    const own = (k: 0 | 1) => (): Field => constant('VECTOR', bounds(c.geo('Geometry'), radius)?.[k] ?? [0, 0, 0]);
    return {
      'Bounding Box': () => everywhere(c, c.geo('Geometry'), (g) => {
        const b = bounds(g, radius);
        return b ? box(...b) : new Geo();
      }),
      Min: own(0),
      Max: own(1)
    };
  },
  GeometryNodeInputInstanceBounds: (c) => {
    const radius = c.bool('Use Radius');
    const side = (k: 0 | 1): Field =>
      reading('VECTOR', ({ comp }) => {
        if (comp?.k !== 'INSTANCES') return undefined;
        const all = comp.instances.refs.map((r) => bounds(c.shown(r), radius)?.[k] ?? [0, 0, 0]);
        return Float32Array.from(Array.from(comp.instances.index, (i) => all[i] ?? [0, 0, 0]).flat());
      });
    return { Min: side(0), Max: side(1) };
  }
};
