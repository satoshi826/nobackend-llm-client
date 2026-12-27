// The modifier stack: modifiers.new adds one to an object, the stack is evaluated in order when the mesh is asked for
// with modifiers (export with export_apply, modifier_apply, evaluated_get, the main file's glTF). Each supported type
// is a function from a mesh to a mesh; its settings are Blender's (modifier-rna.json, read from Blender 5.3), and a
// setting it does not support fails when it is set to anything but Blender's default
import { carry } from './carry';
import { UvLayer } from './columns';
import { curveToMesh, shapesOf } from './curve-mesh';
import { CURVE_MODIFIERS, movedSplines, MOVES, onSpline } from './curve-modifiers';
import { objectGeo } from './geometry/scene';
import { Geo, meshIn } from './geometry/set';
import type { Env } from './geometry/tree';
import RNA from './modifier-rna.json';
import { MeshData } from './mesh';
import { doing } from './doing';
import { evalNotes } from './eval-notes';
import { det3, invert, mul } from './math';
import { BpyError, copyInto, Curve, ID, Lattice, Mesh as MeshID, numbered, unsupported, type Material, type Mesh, type Modifier, type Obj } from './scene';
import { isBlenderModifier } from './rna';
import { meshDeform, surfaceDeform } from './mod-bound';
import { mask } from './mod-mask';
import { mirror } from './mod-mirror';
import { curveModifier } from './mod-curve';
import { cast } from './mod-cast';
import { hook } from './mod-hook';
import { warp } from './mod-warp';
import { wave } from './mod-wave';
import { laplacianSmooth } from './mod-laplacian';
import { correctiveSmooth } from './mod-corrective';
import { besideOf, keepBeside, nodesModifier } from './mod-nodes';
import { latticeModifier } from './mod-lattice';
import { array } from './mod-array';
import { solidify } from './mod-solidify';
import { boolean } from './mod-boolean';
import { bevelModifier } from './bevel';
import { decimate } from './decimate';
import { skin } from './mod-skin';
import { shrinkwrap } from './mod-shrinkwrap';
import { subsurf } from './mod-subsurf';
import { multires } from './mod-multires';
import { displace, edgeSplit, simpleDeform, smooth, triangulateModifier, weldModifier } from './mod-other';
import { build } from './mod-build';
import { dataTransfer } from './mod-data-transfer';
import { uvWarp } from './mod-uv-warp';
import { normalEdit } from './mod-normal-edit';
import { weightEdit, weightMix, weightProximity } from './mod-weight';
import { weightedNormal } from './mod-weighted';
import { wireframe } from './mod-wireframe';
import { remesh } from './remesh';
import { shaped, type ShapeKey } from './shapes';
import { screw } from './screw';
import { defaultSettings, settingsRna } from './settings';
import { deform } from './skin';

export const MODIFIER_RNA = settingsRna(RNA);

/** What evaluating a modifier needs besides the mesh: the evaluated mesh of another object in this one's space */
export interface EvalContext {
  /** Another object's evaluated mesh, moved into the space of the object being evaluated, with its slots (null for no mesh) */
  meshOf(other: Obj): MeshData | null;
  /** The same in its own space */
  ownMeshOf(other: Obj): MeshData | null;
  /** Another object's lattice, as its modifiers leave the points */
  latticeOf(other: Obj, lt: Lattice): MeshData;
  /** The materials of the object being evaluated, slot by slot, at this mesh of its stack */
  slotsOf(me: MeshData): (Material | null)[];
  /** What geometry nodes read of the scene, and another object's geometry whole, in its own space */
  env: Env;
  /** What the geometry nodes above left beside the mesh: instances, points, curves */
  beside?: Geo;
  /** What the last Armature modifier made, and where the vertices were before it */
  skinned?: { out: MeshData; co: ArrayLike<number> };
}

export interface ModifierType {
  /** Settings that must keep Blender's default, each with what to do instead */
  fixed: Record<string, string>;
  /** It takes the mesh with its groups and colors on it, and leaves them there; others take a mesh that carries them */
  whole?: true;
  /** It gives new corners colors in Blender's own way, so it takes no color attribute, or one of a single color */
  colors?: 'none' | 'single';
  /** It takes no mesh with vertices in groups */
  groups?: 'none';
  /** given: the mesh as it came. For one that is not whole, me has its groups and attributes as layers of its corners */
  apply(me: MeshData, s: Settings, ctx: EvalContext, o: Obj, given: MeshData): MeshData;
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
  /** These settings with some of them otherwise */
  with(more: Record<string, unknown>): Settings {
    return new Settings(new Map([...this.map, ...Object.entries(more)]));
  }
}

/** Blender's type of a modifier of geometry nodes. The one bpy.ops.object.shade_auto_smooth adds is of it: Smooth by Angle, which has an angle in place of a group */
export const NODES = 'NODES';
export const isSmoothByAngle = (m: Modifier): boolean => m.type === NODES && m.settings.has('angle');

export const MODIFIERS = new Map<string, ModifierType>([
  ['MIRROR', { fixed: { use_mirror_udim: 'Leave it off; flip the UVs with use_mirror_u or use_mirror_v.' }, apply: mirror }],
  ['ARRAY', { fixed: {}, apply: array }],
  ['SOLIDIFY', { fixed: { solidify_mode: 'Use the EXTRUDE mode.', use_thickness_angle_clamp: 'Leave it off.', bevel_convex: 'Leave it 0.' }, apply: solidify }],
  ['BOOLEAN', { fixed: { use_self: 'Leave it off.', use_hole_tolerant: 'Leave it off.', debug_options: 'Leave it empty.' }, colors: 'single', apply: boolean }],
  ['BEVEL', { fixed: { profile_type: 'Use SUPERELLIPSE.', face_strength_mode: 'Leave it FSTR_NONE.', miter_outer: 'Leave it MITER_SHARP.', miter_inner: 'Leave it MITER_SHARP.', vmesh_method: 'Leave it ADJ.' }, colors: 'single', apply: bevelModifier }],
  ['TRIANGULATE', { fixed: {}, apply: triangulateModifier }],
  ['WELD', { fixed: {}, whole: true, apply: weldModifier }],
  ['DISPLACE', { fixed: {}, whole: true, apply: displace }],
  ['SIMPLE_DEFORM', { fixed: {}, whole: true, apply: simpleDeform }],
  ['SMOOTH', { fixed: {}, whole: true, apply: smooth }],
  ['SUBSURF', { fixed: { use_custom_normals: 'Leave it off.', use_adaptive_subdivision: 'Leave it off.' }, apply: subsurf }],
  ['SHRINKWRAP', { fixed: { subsurf_levels: 'Put a Subdivision Surface modifier before it.' }, whole: true, apply: shrinkwrap }],
  ['REMESH', { fixed: { mode: 'Use VOXEL with voxel_size.', adaptivity: 'Leave it 0; a larger voxel_size gives fewer faces.' }, apply: remesh }],
  ['DECIMATE', { fixed: { use_symmetry: 'Leave it off, and put a Mirror modifier after it on half of the mesh.' }, apply: decimate }],
  ['WEIGHTED_NORMAL', { fixed: {}, whole: true, apply: weightedNormal }],
  ['EDGE_SPLIT', { fixed: {}, apply: edgeSplit }],
  [NODES, { fixed: {}, whole: true, apply: nodesModifier }],
  ['SKIN', { fixed: { branch_smoothing: 'Leave it 0; a Subdivision Surface modifier after the skin rounds the branches.' }, groups: 'none', apply: skin }],
  ['ARMATURE', { fixed: {}, whole: true, apply: deform }],
  ['WIREFRAME', { fixed: {}, apply: wireframe }],
  ['MASK', { fixed: { mode: 'Use VERTEX_GROUP with a group of the vertices to keep.', armature: 'Use VERTEX_GROUP with a group of the vertices to keep.' }, whole: true, apply: mask }],
  ['SCREW', { fixed: {}, colors: 'none', groups: 'none', apply: screw }],
  ['CURVE', { fixed: {}, whole: true, apply: curveModifier }],
  ['CAST', { fixed: {}, whole: true, apply: cast }],
  ['HOOK', { fixed: {}, whole: true, apply: hook }],
  ['WARP', { fixed: {}, whole: true, apply: warp }],
  ['WAVE', { fixed: {}, whole: true, apply: wave }],
  ['LAPLACIANSMOOTH', { fixed: {}, whole: true, apply: laplacianSmooth }],
  ['CORRECTIVE_SMOOTH', { fixed: {}, whole: true, apply: correctiveSmooth }],
  ['LATTICE', { fixed: {}, whole: true, apply: latticeModifier }],
  ['MULTIRES', { fixed: { use_custom_normals: 'Leave it off.' }, apply: multires }],
  ['VERTEX_WEIGHT_EDIT', { fixed: { mask_texture: 'Mask with mask_vertex_group.' }, whole: true, apply: weightEdit }],
  ['VERTEX_WEIGHT_MIX', { fixed: { mask_texture: 'Mask with mask_vertex_group.' }, whole: true, apply: weightMix }],
  ['VERTEX_WEIGHT_PROXIMITY', { fixed: { mask_texture: 'Mask with mask_vertex_group.' }, whole: true, apply: weightProximity }],
  ['DATA_TRANSFER', { fixed: { use_edge_data: 'Leave it off, and mark the edges of the mesh itself.', use_poly_data: 'Leave it off, and shade the faces of the mesh itself.', islands_precision: 'Leave it 0.', ray_radius: 'Leave it 0.' }, whole: true, apply: dataTransfer }],
  ['SURFACE_DEFORM', { fixed: {}, whole: true, apply: surfaceDeform }],
  ['MESH_DEFORM', { fixed: { use_dynamic_bind: 'Leave it off.' }, whole: true, apply: meshDeform }],
  ['UV_WARP', { fixed: {}, whole: true, apply: uvWarp }],
  ['BUILD', { fixed: { use_random_order: 'Leave it off: the faces come in the order of the mesh.' }, apply: build }],
  ['NORMAL_EDIT', { fixed: {}, whole: true, apply: normalEdit }]
]);

/** Blender's names for a new modifier of a type */
export const MODIFIER_NAMES: Record<string, string> = {
  MIRROR: 'Mirror', ARRAY: 'Array', SOLIDIFY: 'Solidify', SUBSURF: 'Subdivision', BEVEL: 'Bevel', BOOLEAN: 'Boolean', REMESH: 'Remesh', SHRINKWRAP: 'Shrinkwrap',
  DECIMATE: 'Decimate', DISPLACE: 'Displace', SCREW: 'Screw', SIMPLE_DEFORM: 'SimpleDeform', SKIN: 'Skin', TRIANGULATE: 'Triangulate', WELD: 'Weld', WIREFRAME: 'Wireframe',
  CAST: 'Cast', CURVE: 'Curve', LATTICE: 'Lattice', SMOOTH: 'Smooth', EDGE_SPLIT: 'EdgeSplit', ARMATURE: 'Armature', NODES: 'GeometryNodes', WEIGHTED_NORMAL: 'WeightedNormal',
  MASK: 'Mask', HOOK: 'Hook', WARP: 'Warp', WAVE: 'Wave', LAPLACIANSMOOTH: 'LaplacianSmooth', CORRECTIVE_SMOOTH: 'CorrectiveSmooth', DATA_TRANSFER: 'DataTransfer', NORMAL_EDIT: 'NormalEdit', UV_WARP: 'UVWarp',
  BUILD: 'Build', VERTEX_WEIGHT_EDIT: 'VertexWeightEdit', VERTEX_WEIGHT_MIX: 'VertexWeightMix', VERTEX_WEIGHT_PROXIMITY: 'VertexWeightProximity', SURFACE_DEFORM: 'SurfaceDeform', MESH_DEFORM: 'MeshDeform', OCEAN: 'Ocean', MULTIRES: 'Multires'
};

export function newModifier(o: Obj, name: string, type: string): Modifier {
  const types = [...MODIFIERS.keys()];
  if (!types.includes(type)) {
    if (!isBlenderModifier(type)) throw new BpyError('TypeError', `ObjectModifiers.new(): error with argument 2, "type" -  enum "${type}" not found in (${types.map((k) => `'${k}'`).join(', ')}, and others not supported here)`);
    throw unsupported(`Modifier '${type}'`, `Supported: ${types.join(', ')}; otherwise build the shape with bmesh.`);
  }
  if (o.data instanceof Lattice && !MOVES.has(type)) throw unsupported(`Modifier '${type}' on a lattice`, `Blender has none there either, but those that only move points: ${[...MOVES].join(', ')}.`);
  if (o.data instanceof Curve && !CURVE_MODIFIERS.has(type)) throw unsupported(`Modifier '${type}' on a ${o.type} object`, "Blender has none there either: convert it to a mesh first, bpy.ops.object.convert(target='MESH').");
  return addModifier(o, name, type);
}

/** Those that know the vertices the object has itself: a new one goes before what makes others */
const MESH_FIRST = new Set(['HOOK', 'MULTIRES']);
/** Those that leave the vertices as many as they were */
const MOVERS = new Set([...MOVES, 'CORRECTIVE_SMOOTH', 'DISPLACE', 'LAPLACIANDEFORM', 'LAPLACIANSMOOTH', 'MESH_CACHE', 'MESH_DEFORM', 'SMOOTH', 'SURFACE_DEFORM']);
/** Smooth by Angle stays last: others go in before it */
export function addModifier(o: Obj, name: string, type: string): Modifier {
  const n = numbered(name || (MODIFIER_NAMES[type] ?? type), (x) => o.modifiers.some((m) => m.name === x));
  const mod: Modifier = { name: n, type, showViewport: true, showRender: true, onSpline: false, settings: defaultSettings(MODIFIER_RNA[type]) };
  if (type === 'SKIN' && o.data instanceof MeshID) o.data.data.skin ??= Array.from({ length: o.data.data.vertCount }, (_, v) => ({ radius: [0.25, 0.25], root: v === 0 }));
  const made = MESH_FIRST.has(type) ? o.modifiers.findIndex((m) => !MOVERS.has(m.type)) : -1;
  const end = ((last) => last !== undefined && isSmoothByAngle(last))(o.modifiers.at(-1)) ? o.modifiers.length - 1 : o.modifiers.length;
  o.modifiers.splice(made < 0 ? end : made, 0, mod);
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
  // From a file: a script can set neither
  const kept = (what: string) => evalNotes.add(`Warning: this bpy does not work out ${what} of "${o.name}": it is kept in the .blend file, and shows in Blender.`);
  if (!t) {
    kept(`the modifier "${mod.name}" (${mod.type})`);
    return data;
  }
  const other = Object.keys(t.fixed).filter((k) => mod.settings.has(k) && (mod.settings.get(k) instanceof ID || JSON.stringify(mod.settings.get(k)) !== JSON.stringify(MODIFIER_RNA[mod.type]?.[k]?.d)));
  if (other.length) kept(`${other.join(', ')} of the modifier "${mod.name}" (${mod.type})`);
  const refuse = (what: string, then: string) => unsupported(`The ${MODIFIER_NAMES[mod.type]} modifier on a mesh with ${what}`, `Apply the modifier first (bpy.ops.object.modifier_apply), then ${then}.`);
  if (t.colors && data.colors.some((c) => t.colors === 'none' || c.v.some((x, i) => x !== c.v[i % 4]))) throw refuse('several vertex colors', 'add the colors');
  if (t.groups && data.groups.some((g) => g.w.some((w) => w >= 0))) throw refuse('vertex groups', 'make the groups');
  const { me, restore } = t.whole ? { me: data, restore: (out: MeshData) => out } : carry(data);
  me.slots = data.slots;
  const out = restore(t.apply(me, new Settings(mod.settings), ctx, o, data));
  out.slots ??= data.slots;
  return out;
}

/** One of a file that bpy cannot work out stands in the way of nothing else: the mesh goes on as it came */
function attempted(data: MeshData, mod: Modifier, o: Obj, ctx: EvalContext): MeshData {
  try {
    return applyModifier(data, mod, o, ctx);
  } catch (e) {
    if (!mod.fromFile || !(e instanceof BpyError) || e.pyType !== 'NotImplementedError') throw e;
    evalNotes.add(`Warning: the modifier "${mod.name}" of "${o.name}" is not worked out here: it is kept in the .blend file, and shows in Blender. ${e.message}`);
    return data;
  }
}

/** Evaluating for an object: other objects' meshes come evaluated, moved into its space */
export function evalContext(self: Obj, busy = new Set<Obj>()): EvalContext {
  const ctx: EvalContext = {
    env: {
      self,
      geometryOf(other) {
        // A curve that makes a surface, and a text, are their mesh; a bare curve is a curve
        const made = other.data instanceof Curve ? evaluatedCurve(other, other.data, new Set([...busy, self])) : undefined;
        if (made && (made.vertCount || besideOf(made))) return (besideOf(made) ?? new Geo()).with(made.vertCount ? { mesh: meshIn(made, materialSlots(other, made)) } : {});
        let whole: MeshData | undefined;
        const geo = objectGeo(other, (x) => (whole = ctx.ownMeshOf(x) ?? new MeshData()), materialSlots);
        const beside = whole && besideOf(whole);
        return beside ? beside.with({ mesh: geo.mesh }) : geo;
      },
      matrixOf: (other) => other.matrixWorld,
      objectsOf: (c) => c.allObjects()
    },
    slotsOf: (me) => materialSlots(self, me),
    ownMeshOf(other) {
      if (!(other.data instanceof MeshID)) return null;
      if (busy.has(other) || other === self) throw new BpyError('RuntimeError', `Modifier dependency cycle through "${other.name}"`);
      return evaluatedMesh(other, other.data, true, new Set([...busy, self]));
    },
    latticeOf(other, lt) {
      if (busy.has(other) || other === self) throw new BpyError('RuntimeError', `Modifier dependency cycle through "${other.name}"`);
      return evaluatedLattice(other, lt, new Set([...busy, self]));
    },
    meshOf(other) {
      const m = this.ownMeshOf(other);
      if (!m) return null;
      const t = mul(invert(self.matrixWorld), other.matrixWorld);
      m.transform(t);
      if (det3(t) < 0) m.flipFaces();
      m.slots = materialSlots(other, m);
      return m;
    }
  };
  return ctx;
}

/** The mesh a curve or text object shows: what the curve makes, its points moved by what works on them, then the other modifiers. Geometry nodes are given the mesh where the curve makes a surface, as in Blender, and the curve itself where it makes none and nothing above asks for a mesh */
export function evaluatedCurve(o: Obj, c: Curve, busy = new Set<Obj>()): MeshData {
  const mods = o.modifiers.filter((m) => m.showViewport && CURVE_MODIFIERS.has(m.type));
  if (!mods.length) return curveToMesh(c, shapesOf(c, o));
  if (busy.has(o)) throw new BpyError('RuntimeError', `Modifier dependency cycle through "${o.name}"`);
  const ctx = evalContext(o, busy);
  const first = onSpline(mods);
  const shapes = first.length ? movedSplines(shapesOf(c, o), (points) => first.reduce((data, mod) => attempted(data, mod, o, ctx), points)) : shapesOf(c, o);
  const made = curveToMesh(c, shapes);
  // A line has a UV map too for what makes faces of it
  if (first.length < mods.length && !made.uvLayers.length) made.uvLayers = [new UvLayer('UVMap', [])];
  let data = made;
  const moved = first.length ? copyInto(c, new Curve()) : c;
  if (first.length) moved.splines = shapes.flat();
  for (const mod of mods) {
    if (first.includes(mod)) continue;
    if (mod.type === NODES && data === made && !made.faceCount) {
      ctx.beside = objectGeo(o, () => new MeshData(), materialSlots, moved);
      data = new MeshData();
    }
    data = attempted(data, mod, o, ctx);
  }
  if (ctx.beside) keepBeside(data, ctx.beside, ctx.env);
  return data;
}

/** The object's mesh with its stack applied (the viewport's modifiers, as the exporter evaluates them), posed by its armature or not */
export function evaluatedMesh(o: Obj, me: Mesh, posed = true, busy = new Set<Obj>()): MeshData {
  return evaluated(o, shaped(me.data), posed, busy);
}
/** Where the modifiers of a lattice object put its points: a vertex for each */
export function evaluatedLattice(o: Obj, lt: Lattice, busy: Set<Obj>): MeshData {
  const points = lt.data.copy();
  lt.points.forEach((p, i) => points.setVert(i, p.coDeform));
  return evaluated(o, points, true, busy);
}
/** The mesh one of an object's modifiers gets */
export function givenTo(o: Obj, me: Mesh, mod: Modifier): MeshData {
  const ctx = evalContext(o);
  return o.modifiers.slice(0, o.modifiers.indexOf(mod)).reduce((data, m) => (m.showViewport ? attempted(data, m, o, ctx) : data), shaped(me.data));
}
/** What an object with a surface of its own shows */
export const evaluatedSurface = (o: Obj, d: Mesh | Curve, posed = true): MeshData => (d instanceof Curve ? evaluatedCurve(o, d) : evaluatedMesh(o, d, posed));
/** A mesh object's with its shape keys as the modifiers leave each: nothing where one ends up with other faces than the rest, which no morph target can do */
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
  for (const mod of o.modifiers) if (mod.showViewport && (posed || mod.type !== 'ARMATURE')) data = attempted(data, mod, o, ctx);
  if (ctx.beside) keepBeside(data, ctx.beside, ctx.env);
  return data;
}
