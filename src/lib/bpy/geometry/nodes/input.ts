// The nodes that read the geometry a field is worked out on, and the scene
import { at, decompose, f32, identity, invert, mul } from '../../math';
import { Collection, Material, Obj } from '../../scene';
import { attrOn, attributeField, constant, flag, Field, ID, INDEX, number, POSITION, reading } from '../field';
import { Thing, type NodeFn } from '../node';
import { movedGeo } from '../ops';
import { Geo, rowOf, type Kind } from '../set';
import { instancesOf } from '../shown';

const DATA: Record<string, Kind | undefined> = { FLOAT: 'VALUE', INT: 'INT', BOOLEAN: 'BOOLEAN', FLOAT_VECTOR: 'VECTOR', FLOAT_COLOR: 'RGBA', QUATERNION: 'ROTATION', FLOAT4X4: 'MATRIX', FLOAT2: 'VECTOR', INT8: 'INT', BYTE_COLOR: 'RGBA', RGBA: 'RGBA', VECTOR: 'VECTOR' };
/** The kind of values a node's data_type setting asks for */
export const dataKind = (type: string): Kind => DATA[type] ?? 'VALUE';

/** The normal of each element: a vertex's, a face's, a corner's as it is shaded */
export const NORMAL = reading('VECTOR', (ctx) => {
  const c = ctx.comp;
  if (c?.k !== 'MESH') return undefined;
  const me = c.mesh.me;
  const all = ctx.domain === 'POINT' ? me.vertexNormals() : ctx.domain === 'FACE' ? me.faceNormals() : ctx.domain === 'CORNER' ? me.cornerNormals() : undefined;
  if (!all) return undefined;
  const out = new Float32Array(ctx.n * 3);
  all.forEach((n, i) => out.set(n, i * 3));
  return out;
});

const settingField = (t: Kind, name: string, out: string): NodeFn => (c) => {
  const v = c.node.props.get(name);
  return { [out]: constant(t, Array.isArray(v) ? v.map(Number) : [Number(v)]) };
};

const matrixField = (m: number[]): Field => constant('MATRIX', m);
const rotationOf = (m: number[]): Field => constant('ROTATION', decompose(m).r);

export const INPUT_NODES: Record<string, NodeFn> = {
  GeometryNodeInputPosition: () => ({ Position: POSITION }),
  GeometryNodeInputIndex: () => ({ Index: INDEX }),
  GeometryNodeInputID: () => ({ ID }),
  GeometryNodeInputNormal: () => ({ Normal: NORMAL, 'True Normal': NORMAL }),
  GeometryNodeInputRadius: () => ({
    Radius: new Field('VALUE', (ctx) => {
      const a = attrOn(ctx, 'radius');
      return a?.t === 'VALUE' ? { t: 'VALUE', n: ctx.n, a: a.a } : { t: 'VALUE', n: 1, a: Float32Array.of(ctx.comp?.k === 'POINTCLOUD' ? 0.05 : 0) };
    })
  }),
  GeometryNodeInputNamedAttribute: (c) => {
    const name = c.text('Name');
    return {
      Attribute: attributeField(name, dataKind(c.prop('data_type'))),
      Exists: new Field('BOOLEAN', (ctx) => ({ t: 'BOOLEAN', n: 1, a: Uint8Array.of(Number(attrOn(ctx, name) !== undefined)) }))
    };
  },
  GeometryNodeInputShadeSmooth: () => ({
    Smooth: reading('BOOLEAN', (ctx) => {
      const sharp = attrOn(ctx, 'sharp_face');
      return sharp ? Uint8Array.from(sharp.a, (x) => Number(!x)) : rowOf('BOOLEAN', ctx.n).fill(1);
    })
  }),
  GeometryNodeInputMaterialIndex: () => ({ 'Material Index': attributeField('material_index', 'INT') }),
  GeometryNodeInputSceneTime: (c) => ({ Seconds: number(c.env.frame / c.env.fps), Frame: number(c.env.frame) }),
  GeometryNodeIsViewport: () => ({ 'Is Viewport': flag(true) }),
  FunctionNodeInputVector: settingField('VECTOR', 'vector', 'Vector'),
  FunctionNodeInputInt: settingField('INT', 'integer', 'Integer'),
  FunctionNodeInputBool: settingField('BOOLEAN', 'boolean', 'Boolean'),
  FunctionNodeInputColor: settingField('RGBA', 'value', 'Color'),
  FunctionNodeInputString: (c) => ({ String: new Thing(c.prop('string')) }),
  GeometryNodeInputMaterial: (c) => {
    const m = c.node.props.get('material');
    return { Material: new Thing(m instanceof Material ? m : null) };
  },
  GeometryNodeInputObject: (c) => {
    const o = c.node.props.get('object');
    return { Object: new Thing(o instanceof Obj ? o : null) };
  },
  GeometryNodeInputCollection: (c) => {
    const o = c.node.props.get('collection');
    return { Collection: new Thing(o instanceof Collection ? o : null) };
  },
  GeometryNodeSelfObject: (c) => ({ 'Self Object': new Thing(c.env.self) }),
  GeometryNodeObjectInfo: (c) => {
    const o = c.thing('Object');
    if (!(o instanceof Obj)) return { Transform: matrixField(identity()), Location: constant('VECTOR', [0, 0, 0]), Rotation: constant('ROTATION', [1, 0, 0, 0]), Scale: constant('VECTOR', [1, 1, 1]), Geometry: new Geo() };
    const relative = c.prop('transform_space') === 'RELATIVE';
    const world = c.env.matrixOf(o);
    const m = relative && c.env.self ? mul(invert(c.env.matrixOf(c.env.self)), world).map(f32) : world;
    const { t, s } = decompose(m);
    return {
      Transform: matrixField(m),
      Location: constant('VECTOR', t),
      Rotation: rotationOf(m),
      Scale: constant('VECTOR', s),
      Geometry: () => {
        if (c.bool('As Instance')) return new Geo({ instances: instancesOf([{ object: o }], Int32Array.of(0), Float32Array.from(relative ? m : identity())) });
        const g = c.env.geometryOf(o);
        return relative ? movedGeo(g, m) : g;
      }
    };
  },
  GeometryNodeCollectionInfo: (c) => ({
    Instances: () => {
      const col = c.thing('Collection');
      if (!(col instanceof Collection)) return new Geo();
      const relative = c.prop('transform_space') === 'RELATIVE';
      const base = relative && c.env.self ? invert(c.env.matrixOf(c.env.self)) : identity();
      if (!c.bool('Separate Children')) return new Geo({ instances: instancesOf([{ collection: col }], Int32Array.of(0), Float32Array.from(base)) });
      // Each object, and each collection in it, as an instance of its own
      const objects = col.objects;
      const reset = c.bool('Reset Children');
      const refs = [...objects.map((object) => ({ object })), ...col.children.map((collection) => ({ collection }))];
      const transforms = new Float32Array(refs.length * 16);
      refs.forEach((r, i) => transforms.set('object' in r && !reset ? mul(base, c.env.matrixOf(r.object)) : base, i * 16));
      return new Geo({ instances: instancesOf(refs, Int32Array.from(refs, (_, i) => i), transforms) });
    }
  }),
  GeometryNodeInputInstanceRotation: () => ({
    Rotation: reading('ROTATION', (ctx) => {
      const c = ctx.comp;
      if (c?.k !== 'INSTANCES') return undefined;
      const out = new Float32Array(ctx.n * 4);
      for (let i = 0; i < ctx.n; i++) out.set(decompose(Array.from({ length: 16 }, (_, k) => at(c.instances.transforms, i * 16 + k))).r, i * 4);
      return out;
    })
  }),
  GeometryNodeInputInstanceScale: () => ({
    Scale: reading('VECTOR', (ctx) => {
      const c = ctx.comp;
      if (c?.k !== 'INSTANCES') return undefined;
      const out = new Float32Array(ctx.n * 3);
      for (let i = 0; i < ctx.n; i++) out.set(decompose(Array.from({ length: 16 }, (_, k) => at(c.instances.transforms, i * 16 + k))).s, i * 3);
      return out;
    })
  })
};
