// The nodes that read the geometry a field is worked out on, and the scene
import { add, at, decompose, det3, f32, identity, invert, mul, normalize, UP } from '../../math';
import { Collection, Material, Obj, unsupported } from '../../scene';
import { attrOn, attributeField, constant, flag, Field, ID, INDEX, number, POSITION, reading } from '../field';
import { Thing, type NodeFn } from '../node';
import { matRotation, movedGeo } from '../ops';
import { instanceRotation } from './matrices';
import { Geo, rowOf, type Kind } from '../set';
import { instancesOf } from '../shown';
import { blank } from './util';

const DATA: Record<string, Kind | undefined> = { FLOAT: 'VALUE', INT: 'INT', BOOLEAN: 'BOOLEAN', FLOAT_VECTOR: 'VECTOR', FLOAT_COLOR: 'RGBA', QUATERNION: 'ROTATION', FLOAT4X4: 'MATRIX', FLOAT2: 'VECTOR', INT8: 'INT', BYTE_COLOR: 'RGBA', VALUE: 'VALUE', RGBA: 'RGBA', VECTOR: 'VECTOR', ROTATION: 'ROTATION', MATRIX: 'MATRIX', MENU: 'MENU' };
/** The kind of values a node's data_type setting, or a socket's type, asks for */
export function dataKind(type: string): Kind {
  const kind = DATA[type];
  if (!kind) throw unsupported(`The data type '${type}' in a geometry node tree`, 'Use FLOAT, INT, BOOLEAN, a vector, a color, a rotation or a matrix.');
  return kind;
}

/** The normal of each element: a vertex's, a face's, an edge's between its vertices, a corner's as it is shaded or, true
 * ones, its face's */
export const normals = (shaded: boolean): Field =>
  reading('VECTOR', (ctx) => {
    const c = ctx.comp;
    if (c?.k !== 'MESH') return undefined;
    const me = c.mesh.me;
    const [verts, faces] = [me.vertexNormals(), me.faceNormals()];
    const all = ctx.domain === 'FACE' ? faces : ctx.domain === 'POINT' ? verts : ctx.domain === 'CORNER' ? (shaded ? me.cornerNormals() : Array.from(me.loopFaces(), (f) => faces[f] ?? UP)) : Array.from({ length: ctx.n }, (_, e) => normalize(add(verts[at(me.edges, e * 2)] ?? UP, verts[at(me.edges, e * 2 + 1)] ?? UP)));
    return Float32Array.from(all.flat());
  });

/** Names in Blender's order: whatever their case, with the numbers in them by size, and a dot before all else */
function byName(a: string, b: string): number {
  const [x, y] = [a, b].map((name): string[] => name.toLowerCase().replaceAll('.', '\0').match(/\d+|\D/g) ?? []);
  for (const [i, p] of (x ?? []).entries()) {
    const q = y?.[i];
    if (q === undefined) return 1;
    if (p !== q) return Number(p) - Number(q) || (Number(p) === Number(q) ? p.length - q.length : p < q ? -1 : 1);
  }
  return (x?.length ?? 0) - (y?.length ?? 0) || (a < b ? -1 : 1);
}

const settingField = (t: Kind, name: string, out: string): NodeFn => (c) => {
  const v = c.node.props.get(name);
  return { [out]: constant(t, Array.isArray(v) ? v.map(Number) : [Number(v)]) };
};

const matrixField = (m: number[]): Field => constant('MATRIX', m);
const rotationOf = (m: number[]): Field => constant('ROTATION', matRotation(det3(m) < 0 ? m.map((x) => -x) : m));

export const INPUT_NODES: Record<string, NodeFn> = {
  GeometryNodeInputPosition: () => ({ Position: POSITION }),
  GeometryNodeInputIndex: () => ({ Index: INDEX }),
  GeometryNodeInputID: () => ({ ID }),
  GeometryNodeInputNormal: (c) => {
    if (!c.on('legacy_corner_normals')) return { Normal: normals(true), 'True Normal': normals(false) };
    // The setting changes only what the corners of a mesh get
    const old = new Field('VECTOR', (ctx) => {
      if (ctx.comp?.k === 'MESH' && ctx.domain === 'CORNER') throw unsupported('The geometry node Normal with legacy_corner_normals, on the corners of a mesh', 'Leave it off.');
      return normals(true).at(ctx);
    });
    return { Normal: old, 'True Normal': normals(false) };
  },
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
  GeometryNodeInputSceneTime: (c) => {
    const { time } = c.env;
    if (!time) throw unsupported('The geometry node Scene Time', 'A glTF file holds no geometry that changes by the frame: give the group an input for the time and set it on the modifier.');
    return { Seconds: number(time.frame / time.fps), Frame: number(time.frame) };
  },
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
      // Each object, and each collection in it, as an instance of its own, by their names
      const refs = [...col.children.map((collection) => ({ collection, name: collection.name })), ...col.objects.map((object) => ({ object, name: object.name }))].sort((a, b) => byName(a.name, b.name));
      const reset = c.bool('Reset Children');
      const transforms = new Float32Array(refs.length * 16);
      refs.forEach((r, i) => transforms.set(reset ? identity() : 'object' in r ? mul(base, c.env.matrixOf(r.object)) : base, i * 16));
      return new Geo({ instances: instancesOf(refs, Int32Array.from(refs, (_, i) => i), transforms) });
    }
  }),
  GeometryNodeInputInstanceRotation: () => ({
    Rotation: reading('ROTATION', (ctx) => {
      const c = ctx.comp;
      const out = blank('ROTATION', ctx.n);
      if (c?.k !== 'INSTANCES') return out;
      for (let i = 0; i < ctx.n; i++) out.set(instanceRotation(Array.from({ length: 16 }, (_, k) => at(c.instances.transforms, i * 16 + k))), i * 4);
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
