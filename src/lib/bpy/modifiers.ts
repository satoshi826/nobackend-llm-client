// The modifier stack: modifiers.new adds one to an object, the stack is evaluated in order when the mesh is asked for
// with modifiers (export with export_apply, modifier_apply, evaluated_get, the main file's glTF). Each supported type
// is a function from a mesh to a mesh; its settings are Blender's (modifier-rna.json, read from Blender 5.3), and a
// setting it does not support fails when it is set to anything but Blender's default
import { carry } from './carry';
import RNA from './modifier-rna.json';
import { MeshData } from './mesh';
import { doing } from './doing';
import { det3, invert, mul } from './math';
import { BpyError, Mesh as MeshID, numbered, unsupported, type Material, type Mesh, type Modifier, type Obj } from './scene';
import { isBlenderModifier } from './rna';
import { mirror } from './mod-mirror';
import { array } from './mod-array';
import { solidify } from './mod-solidify';
import { boolean } from './mod-boolean';
import { bevelModifier } from './bevel';
import { decimate } from './decimate';
import { skin } from './mod-skin';
import { subsurf } from './mod-subsurf';
import { displace, edgeSplit, simpleDeform, smooth, triangulateModifier, weldModifier } from './mod-other';
import { weightedNormal } from './mod-weighted';
import { remesh } from './remesh';
import { shaped, type ShapeKey } from './shapes';
import { screw } from './screw';
import { deform } from './skin';

export interface PropRna {
  t: 'bool' | 'int' | 'float' | 'str' | 'enum' | 'ptr';
  d: unknown;
  items?: string[];
  flag?: boolean;
  min?: number;
  max?: number;
  fixed?: string;
}

const KINDS = new Set(['bool', 'int', 'float', 'str', 'enum', 'ptr']);
const isProp = (p: { t: string }): p is PropRna => KINDS.has(p.t);
const rna: Record<string, Record<string, { t: string }>> = RNA;
/** Each type's settings as Blender 5.3 has them, with its defaults */
export const MODIFIER_RNA: Record<string, Record<string, PropRna> | undefined> = Object.fromEntries(
  Object.entries(rna).map(([type, props]) => [type, Object.fromEntries(Object.entries(props).filter((e): e is [string, PropRna] => isProp(e[1])))])
);

/** What evaluating a modifier needs besides the mesh: the evaluated mesh of another object in this one's space */
export interface EvalContext {
  /** Another object's evaluated mesh, moved into the space of the object being evaluated, with its slots (null for no mesh) */
  meshOf(other: Obj): MeshData | null;
  /** The materials of the object being evaluated, slot by slot, at this mesh of its stack */
  slotsOf(me: MeshData): (Material | null)[];
}

export interface ModifierType {
  /** Settings that must keep Blender's default, each with what to do instead */
  fixed: Record<string, string>;
  /** It moves the vertices and nothing else, so it takes the mesh with its groups and colors on it */
  moves?: true;
  /** It gives new corners colors in Blender's own way, so it takes no color attribute, or one of a single color */
  colors?: 'none' | 'single';
  /** It takes no mesh with vertices in groups */
  groups?: 'none';
  apply(me: MeshData, s: Settings, ctx: EvalContext, o: Obj): MeshData;
}

/** A modifier's settings, read by name */
export class Settings {
  private readonly map: Map<string, unknown>;
  constructor(map: Map<string, unknown>) {
    this.map = map;
  }
  num(k: string): number {
    const v = this.map.get(k);
    return typeof v === 'number' ? v : 0;
  }
  bool(k: string): boolean {
    return this.map.get(k) === true;
  }
  str(k: string): string {
    const v = this.map.get(k);
    return typeof v === 'string' ? v : '';
  }
  nums(k: string): number[] {
    const v = this.map.get(k);
    return Array.isArray(v) ? v.map((x) => (typeof x === 'number' ? x : 0)) : [];
  }
  bools(k: string): boolean[] {
    const v = this.map.get(k);
    return Array.isArray(v) ? v.map((x) => x === true) : [];
  }
  get(k: string): unknown {
    return this.map.get(k);
  }
}

/** Blender's type of the modifier bpy.ops.object.shade_auto_smooth adds: here it is the only one of geometry nodes */
export const SMOOTH_BY_ANGLE = 'NODES';

const VG = 'Vertex groups only move a mesh with its armature here: leave it empty.';
export const MODIFIERS = new Map<string, ModifierType>([
  ['MIRROR', { fixed: { use_bisect_axis: 'Cut the mesh with bmesh.ops.bisect_plane first.', use_bisect_flip_axis: 'Cut the mesh with bmesh.ops.bisect_plane first.', mirror_object: 'Mirror about the object\'s own origin: place the object there.', use_mirror_u: 'Leave UVs as they are.', use_mirror_v: 'Leave UVs as they are.', use_mirror_udim: 'Leave UVs as they are.', mirror_offset_u: 'Leave UVs as they are.', mirror_offset_v: 'Leave UVs as they are.', offset_u: 'Leave UVs as they are.', offset_v: 'Leave UVs as they are.' }, apply: mirror }],
  ['ARRAY', { fixed: { fit_type: 'Set count instead.', use_object_offset: 'Use constant or relative offsets.', offset_object: 'Use constant or relative offsets.', start_cap: 'Join the cap objects with bpy.ops.object.join after applying.', end_cap: 'Join the cap objects with bpy.ops.object.join after applying.', use_merge_vertices_cap: 'Merge the ends with a Weld modifier.', offset_u: 'Leave UVs as they are.', offset_v: 'Leave UVs as they are.', curve: 'Set count instead.' }, apply: array }],
  ['SOLIDIFY', { fixed: { solidify_mode: 'Use the EXTRUDE mode.', thickness_clamp: 'Leave it 0.', use_thickness_angle_clamp: 'Leave it off.', use_quality_normals: 'Leave it off.', use_rim_only: 'Leave it off.', use_flat_faces: 'Leave it off.', vertex_group: VG, shell_vertex_group: VG, rim_vertex_group: VG, edge_crease_inner: 'Leave it 0.', edge_crease_outer: 'Leave it 0.', edge_crease_rim: 'Leave it 0.', bevel_convex: 'Leave it 0.' }, apply: solidify }],
  ['BOOLEAN', { fixed: { use_self: 'Leave it off.', use_hole_tolerant: 'Leave it off.', debug_options: 'Leave it empty.' }, colors: 'single', apply: boolean }],
  ['BEVEL', { fixed: { affect: 'Bevel edges.', vertex_group: VG, offset_type: 'Use OFFSET.', profile_type: 'Use SUPERELLIPSE.', profile: 'Leave it 0.5.', mark_seam: 'Leave it off.', mark_sharp: 'Leave it off.', face_strength_mode: 'Leave it FSTR_NONE.', miter_outer: 'Leave it MITER_SHARP.', miter_inner: 'Leave it MITER_SHARP.', vmesh_method: 'Leave it ADJ.' }, colors: 'single', apply: bevelModifier }],
  ['TRIANGULATE', { fixed: {}, apply: triangulateModifier }],
  ['WELD', { fixed: { vertex_group: VG, mode: 'Use ALL.', loose_edges: 'Leave it off.' }, apply: weldModifier }],
  ['DISPLACE', { fixed: { vertex_group: VG, texture_coords_object: 'Use LOCAL or GLOBAL texture_coords.' }, apply: displace }],
  ['SIMPLE_DEFORM', { fixed: { origin: 'Place the object at the deform origin.', vertex_group: VG, lock_x: 'Leave it off.', lock_y: 'Leave it off.', lock_z: 'Leave it off.' }, apply: simpleDeform }],
  ['SMOOTH', { fixed: { vertex_group: VG }, apply: smooth }],
  ['SUBSURF', { fixed: { use_custom_normals: 'Leave it off.', use_adaptive_subdivision: 'Leave it off.' }, apply: subsurf }],
  ['REMESH', { fixed: { mode: 'Use VOXEL with voxel_size.', adaptivity: 'Leave it 0; a larger voxel_size gives fewer faces.' }, apply: remesh }],
  ['DECIMATE', { fixed: { decimate_type: 'Use COLLAPSE with ratio.', vertex_group: VG, use_symmetry: 'Leave it off, and put a Mirror modifier after it on half of the mesh.' }, apply: decimate }],
  ['WEIGHTED_NORMAL', { fixed: {}, moves: true, apply: weightedNormal }],
  ['EDGE_SPLIT', { fixed: {}, apply: edgeSplit }],
  [SMOOTH_BY_ANGLE, {
    fixed: {},
    apply(me, s) {
      me.smoothByAngle(s.num('angle'));
      return me;
    }
  }],
  ['SKIN', { fixed: { branch_smoothing: 'Leave it 0; a Subdivision Surface modifier after the skin rounds the branches.' }, groups: 'none', apply: skin }],
  ['ARMATURE', { fixed: { use_bone_envelopes: 'Give the vertices to groups named after the bones.', use_deform_preserve_volume: 'Leave it off: glTF has no such skinning.', use_multi_modifier: 'Use one Armature modifier.', vertex_group: VG, invert_vertex_group: VG }, moves: true, apply: deform }],
  ['SCREW', { fixed: { object: 'Turn about the object\'s own axis.', use_object_screw_offset: 'Leave it off.', use_stretch_u: 'Leave it off.', use_stretch_v: 'Leave it off.' }, colors: 'none', groups: 'none', apply: screw }]
]);

/** Blender's names for a new modifier of a type */
export const MODIFIER_NAMES: Record<string, string> = {
  MIRROR: 'Mirror', ARRAY: 'Array', SOLIDIFY: 'Solidify', SUBSURF: 'Subdivision', BEVEL: 'Bevel', BOOLEAN: 'Boolean', REMESH: 'Remesh', SHRINKWRAP: 'Shrinkwrap',
  DECIMATE: 'Decimate', DISPLACE: 'Displace', SCREW: 'Screw', SIMPLE_DEFORM: 'SimpleDeform', SKIN: 'Skin', TRIANGULATE: 'Triangulate', WELD: 'Weld', WIREFRAME: 'Wireframe',
  CAST: 'Cast', CURVE: 'Curve', LATTICE: 'Lattice', SMOOTH: 'Smooth', EDGE_SPLIT: 'EdgeSplit', ARMATURE: 'Armature', NODES: 'GeometryNodes', WEIGHTED_NORMAL: 'WeightedNormal'
};

export function newModifier(o: Obj, name: string, type: string): Modifier {
  const types = [...MODIFIERS.keys()].filter((k) => k !== SMOOTH_BY_ANGLE);
  if (!types.includes(type)) {
    if (!isBlenderModifier(type)) throw new BpyError('TypeError', `ObjectModifiers.new(): error with argument 2, "type" -  enum "${type}" not found in (${types.map((k) => `'${k}'`).join(', ')}, and others not supported here)`);
    throw unsupported(`Modifier '${type}'`, `Supported: ${types.join(', ')}; otherwise build the shape with bmesh.`);
  }
  return addModifier(o, name, type);
}

/** Smooth by Angle stays last: others go in before it */
export function addModifier(o: Obj, name: string, type: string): Modifier {
  const n = numbered(name, (x) => o.modifiers.some((m) => m.name === x));
  const defaults = Object.entries(MODIFIER_RNA[type] ?? {}).map(([k, p]): [string, unknown] => [k, Array.isArray(p.d) ? p.d.slice() : p.d]);
  const mod: Modifier = { name: n, type, showViewport: true, showRender: true, settings: new Map(defaults) };
  if (type === 'SKIN' && o.data instanceof MeshID) o.data.data.skin ??= Array.from({ length: o.data.data.vertCount }, (_, v) => ({ radius: [0.25, 0.25], root: v === 0 }));
  o.modifiers.splice(o.modifiers.at(-1)?.type === SMOOTH_BY_ANGLE ? -1 : o.modifiers.length, 0, mod);
  return mod;
}

/** Takes modifiers away; what a skin says of the vertices goes with the last Skin modifier */
export function removeModifiers(o: Obj, gone: (m: Modifier) => boolean): void {
  o.modifiers = o.modifiers.filter((m) => !gone(m));
  if (o.data instanceof MeshID && !o.modifiers.some((m) => m.type === 'SKIN')) o.data.data.skin = undefined;
}

/** The materials an object's evaluated mesh shows, slot by slot */
export function materialSlots(o: Obj, me: MeshData): (Material | null)[] {
  const own = Array.from({ length: o.slotCount }, (_, i) => o.slotMaterialAt(i));
  return me.slots?.map((m, i) => (o.slotLink[i] === 'OBJECT' ? (own[i] ?? null) : m)) ?? own;
}

/** One modifier applied to a mesh */
export const applyModifier = (data: MeshData, mod: Modifier, o: Obj, ctx: EvalContext): MeshData => doing(`the modifier "${mod.name}" of "${o.name}"`, () => modified(data, mod, o, ctx));

function modified(data: MeshData, mod: Modifier, o: Obj, ctx: EvalContext): MeshData {
  const t = MODIFIERS.get(mod.type);
  if (!t) return data;
  const refuse = (what: string, then: string) => unsupported(`The ${MODIFIER_NAMES[mod.type]} modifier on a mesh with ${what}`, `Apply the modifier first (bpy.ops.object.modifier_apply), then ${then}.`);
  if (t.colors && data.colors.some((c) => t.colors === 'none' || c.v.some((x, i) => x !== c.v[i % 4]))) throw refuse('several vertex colors', 'add the colors');
  if (t.groups && data.groups.some((g) => g.w.some((w) => w >= 0))) throw refuse('vertex groups', 'make the groups');
  if (t.moves) return t.apply(data, new Settings(mod.settings), ctx, o);
  const { me, restore } = carry(data);
  me.slots = data.slots;
  const out = restore(t.apply(me, new Settings(mod.settings), ctx, o));
  out.slots ??= data.slots;
  return out;
}

/** Evaluating for an object: other objects' meshes come evaluated, moved into its space */
export function evalContext(self: Obj, busy = new Set<Obj>()): EvalContext {
  return {
    slotsOf: (me) => materialSlots(self, me),
    meshOf(other) {
      if (!(other.data instanceof MeshID)) return null;
      if (busy.has(other) || other === self) throw new BpyError('RuntimeError', `Modifier dependency cycle through "${other.name}"`);
      const m = evaluatedMesh(other, other.data, true, new Set([...busy, self]));
      const t = mul(invert(self.matrixWorld), other.matrixWorld);
      m.transform(t);
      if (det3(t) < 0) m.flipFaces();
      m.slots = materialSlots(other, m);
      return m;
    }
  };
}

/** The object's mesh with its stack applied (the viewport's modifiers, as the exporter evaluates them), posed by its armature or not */
export function evaluatedMesh(o: Obj, me: Mesh, posed = true, busy = new Set<Obj>()): MeshData {
  return evaluated(o, shaped(me.data), posed, busy);
}
/** The same with its shape keys as the modifiers leave each: nothing where one ends up with other faces than the rest, which no morph target can do */
export function evaluatedShapes(o: Obj, me: Mesh, posed = true): MeshData | undefined {
  const [first, ...rest] = me.data.shapes;
  const at = (key?: ShapeKey): MeshData => evaluated(o, shaped(me.data, (k) => (k === key ? 1 : 0)), posed);
  const out = at();
  if (!first) return out;
  out.shapes = [{ ...first, co: out.co.slice() }];
  for (const k of rest) {
    const { co, loopVert, loopTotal } = at(k);
    if (co.length !== out.co.length || String(loopVert) !== String(out.loopVert) || String(loopTotal) !== String(out.loopTotal)) return undefined;
    out.shapes.push({ ...k, co });
  }
  return out;
}
/** The same of a mesh as given */
export function evaluated(o: Obj, data: MeshData, posed: boolean, busy = new Set<Obj>()): MeshData {
  const ctx = evalContext(o, busy);
  for (const mod of o.modifiers) if (mod.showViewport && (posed || mod.type !== 'ARMATURE')) data = applyModifier(data, mod, o, ctx);
  return data;
}
