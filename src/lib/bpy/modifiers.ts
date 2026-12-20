// The modifier stack: modifiers.new adds one to an object, the stack is evaluated in order when the mesh is asked for
// with modifiers (export with export_apply, modifier_apply, the round trip's saved geometry). Each type is a function
// from a mesh to a mesh; a type not in MODIFIERS fails at modifiers.new
import type { MeshData } from './mesh';
import { unsupported, type Mesh, type Modifier, type Obj } from './scene';

export interface ModifierType {
  /** Blender's defaults for its settings */
  defaults: Record<string, unknown>;
  apply(me: MeshData, mod: Modifier, o: Obj): MeshData;
}

/** The types supported so far: none yet; Mirror, Array, Solidify, Subsurf, Bevel and Boolean come in later stages */
export const MODIFIERS = new Map<string, ModifierType>();

/** Blender's names for a new modifier of a type */
export const MODIFIER_NAMES: Record<string, string> = {
  MIRROR: 'Mirror', ARRAY: 'Array', SOLIDIFY: 'Solidify', SUBSURF: 'Subdivision', BEVEL: 'Bevel', BOOLEAN: 'Boolean', REMESH: 'Remesh', SHRINKWRAP: 'Shrinkwrap',
  DECIMATE: 'Decimate', DISPLACE: 'Displace', SCREW: 'Screw', SIMPLE_DEFORM: 'SimpleDeform', SKIN: 'Skin', TRIANGULATE: 'Triangulate', WELD: 'Weld', WIREFRAME: 'Wireframe',
  CAST: 'Cast', CURVE: 'Curve', LATTICE: 'Lattice', SMOOTH: 'Smooth', EDGE_SPLIT: 'EdgeSplit', ARMATURE: 'Armature', NODES: 'GeometryNodes', WEIGHTED_NORMAL: 'WeightedNormal'
};

export function newModifier(o: Obj, name: string, type: string): Modifier {
  const t = MODIFIERS.get(type);
  if (!t) {
    if (!(type in MODIFIER_NAMES)) throw unsupported(`Modifier type '${type}'`, 'Check the type name: Blender\'s are upper case, such as MIRROR or BEVEL.');
    throw unsupported(`Modifier '${type}'`, 'Build the shape with bmesh or mesh operators instead (bmesh.ops, from_pydata).');
  }
  const taken = new Set(o.modifiers.map((m) => m.name));
  let n = name;
  for (let i = 1; taken.has(n); i++) n = `${name}.${String(i).padStart(3, '0')}`;
  const mod: Modifier = { name: n, type, showViewport: true, showRender: true, settings: new Map(Object.entries(t.defaults)) };
  o.modifiers.push(mod);
  return mod;
}

/** The object's mesh with its stack applied (the viewport's modifiers, as the exporter evaluates them) */
export function evaluatedMesh(o: Obj, me: Mesh, upTo?: Modifier): MeshData {
  let data = me.data.copy();
  for (const mod of o.modifiers) {
    if (mod.showViewport) {
      const t = MODIFIERS.get(mod.type);
      if (t) data = t.apply(data, mod, o);
    }
    if (mod === upTo) break;
  }
  return data;
}
