// bpy.ops.object
import type { Session } from '../api';
import { hang, skinTo } from '../armature';
import { moveBone, newBone } from '../bones';
import { movedSplines, MOVES } from '../curve-modifiers';
import { at, det3, f32, f32v, identity, invert, mul, scaling, translation, type Mat4, type Vec3 } from '../math';
import { shownBy } from '../instances';
import { MeshData } from '../mesh';
import { transformLattice } from '../lattice';
import { meshSplines } from '../mesh-splines';
import { transformMeta } from '../metaball';
import { switchMode } from '../mode';
import { addModifier, applyModifier, evalContext, evaluatedCurve, evaluatedMesh, MODIFIER_NAMES, newModifier, removeModifiers, NODES, isSmoothByAngle } from '../modifiers';
import { rotationOf } from '../placed';
import { titled } from '../rna';
import { Armature, BpyError, Camera, copyInto, Curve, dataType, EMPTY_TYPES, Lattice, Light, Mesh, MetaBall, Obj, ShaderNode, TextCurve, unsupported, type Modifier, type ObjectType } from '../scene';
import { addShape, removeShape } from '../shapes';
import { placeHandles } from '../spline';
import { parentMatrix, parentPlace } from '../stands';
import { shownMesh } from '../structs/object';
import { letters } from '../text';
import { voxelRemesh } from '../voxel-remesh';
import { OpArgs } from './args';
import { convertMeta } from './metaball';
import { scaleCurve } from './move';
import { activeObject, addObject, CANCELLED, FINISHED, HIDDEN, INCORRECT, PASS_THROUGH, pollFailed, type OpFn } from './operator';

/** What modifier_add may add, in the order in which its error lists them */
const ADDABLE: Partial<Record<ObjectType, string>> = {
  MESH: 'DATA_TRANSFER MESH_CACHE MESH_SEQUENCE_CACHE NORMAL_EDIT WEIGHTED_NORMAL UV_PROJECT UV_WARP VERTEX_WEIGHT_EDIT VERTEX_WEIGHT_MIX VERTEX_WEIGHT_PROXIMITY ARRAY BEVEL BOOLEAN BUILD DECIMATE EDGE_SPLIT NODES MASK MIRROR MULTIRES REMESH SCREW SKIN SOLIDIFY SUBSURF TRIANGULATE VOLUME_TO_MESH WELD WIREFRAME ARMATURE CAST CURVE DISPLACE HOOK LAPLACIANDEFORM LATTICE MESH_DEFORM SHRINKWRAP SIMPLE_DEFORM SMOOTH CORRECTIVE_SMOOTH LAPLACIANSMOOTH SURFACE_DEFORM WARP WAVE CLOTH COLLISION DYNAMIC_PAINT EXPLODE FLUID OCEAN PARTICLE_INSTANCE PARTICLE_SYSTEM SOFT_BODY',
  CURVE: 'MESH_CACHE MESH_SEQUENCE_CACHE ARRAY BEVEL BUILD DECIMATE EDGE_SPLIT NODES MIRROR REMESH SCREW SOLIDIFY SUBSURF TRIANGULATE WELD ARMATURE CAST CURVE HOOK LATTICE MESH_DEFORM SHRINKWRAP SIMPLE_DEFORM SMOOTH WARP WAVE SOFT_BODY',
  LATTICE: 'MESH_CACHE ARMATURE CAST CURVE HOOK LATTICE MESH_DEFORM SHRINKWRAP SIMPLE_DEFORM WARP WAVE SOFT_BODY',
  EMPTY: 'NODES'
};
/** The modes mode_set takes besides object mode */
const MODES: Partial<Record<ObjectType, string[]>> = {
  MESH: ['EDIT', 'SCULPT', 'VERTEX_PAINT', 'WEIGHT_PAINT', 'TEXTURE_PAINT'], ARMATURE: ['EDIT', 'POSE'], CURVE: ['EDIT'], FONT: ['EDIT'], META: ['EDIT'], LATTICE: ['EDIT']
};

/** What an operator does to every selected mesh object */
function selectedMeshes(s: Session, run: (o: Obj, me: Mesh) => void): string[] {
  const all = s.blend.selectedObjects().flatMap((o) => (o.data instanceof Mesh ? [{ o, me: o.data }] : []));
  for (const { o, me } of all) run(o, me);
  return all.length ? FINISHED : CANCELLED;
}

/** Shades an object's mesh flat or smooth, which takes its Smooth by Angle modifier away */
function shade(o: Obj, me: MeshData, flat: boolean): void {
  me.sharpFace.fill(Number(flat));
  o.modifiers = o.modifiers.filter((m) => !isSmoothByAngle(m));
}

/** The active object that has shape keys, or may */
function shapedObject(s: Session, op: string): { o: Obj; me: Mesh } {
  const o = s.blend.viewLayer.active;
  if (o?.data instanceof Curve) throw unsupported('Shape keys on a curve or text', "Make it a mesh first: bpy.ops.object.convert(target='MESH').");
  if (!(o?.data instanceof Mesh) || o.mode === 'EDIT') throw pollFailed(op);
  return { o, me: o.data };
}

/** The object's mesh as one no other object uses: a copy when others do */
/** Applies a modifier to a curve, which takes those that move its points, or have no edges there to work on */
function applyToCurve(s: Session, o: Obj, own: Curve, m: Modifier, single: boolean): string[] {
  if (!single && s.blend.users(own) > 1) throw new BpyError('RuntimeError', 'Error: Modifiers cannot be applied to multi-user data');
  if (own instanceof TextCurve) throw new BpyError('RuntimeError', 'Error: Cannot apply modifier for this object type');
  if (!MOVES.has(m.type) && m.type !== 'SMOOTH') throw new BpyError('RuntimeError', 'Error: Cannot apply constructive modifiers on curve. Convert curve to mesh in order to apply');
  const c = s.blend.users(own) > 1 ? copyInto(own, s.blend.newCurve(own.name)) : own;
  o.data = c;
  if (o.modifiers[0] !== m) s.messages.push('Info: Applied modifier was not first, result may not be as expected');
  if (MOVES.has(m.type)) c.splines = movedSplines([c.splines], (points) => applyModifier(points, m, o, evalContext(o))).flat();
  c.splines.forEach(placeHandles);
  s.messages.push('Info: Applied modifier only changed CV points, not tessellated/bevel vertices');
  o.modifiers = o.modifiers.filter((x) => x !== m);
  return FINISHED;
}

function ownMesh(s: Session, o: Obj, me: Mesh): Mesh {
  if (s.blend.users(me) <= 1) return me;
  const copy = s.blend.newMesh(me.name);
  copy.data = me.data.copy();
  copy.materials = [...me.materials];
  o.data = copy;
  return copy;
}

/** A modifier's operator works on the active object */
const activeOnly = (a: OpArgs): void => a.onlyDefault('use_selected_objects', false, 'Call it for each object, made active first (view_layer.objects.active = obj).');

/** Texts become curves of their letters' outlines, whoever else has them; a curve is one already */
function toCurves(s: Session): string[] {
  const data = s.blend.selectedObjects().map((o) => o.data);
  for (const o of s.blend.selectedObjects()) {
    if (!(o.data instanceof Mesh)) continue;
    // The mesh stays in bpy.data; its materials and modifiers do not go over
    const splines = meshSplines(evaluatedMesh(o, o.data));
    if (!splines.length) continue;
    const curve = s.blend.newCurve(o.name);
    curve.dimensions = '3D';
    curve.splines = splines;
    o.data = curve;
    o.modifiers = [];
  }
  for (const text of new Set(data)) if (text instanceof TextCurve) outline(s, text, s.blend.selectedObjects().find((o) => o.data === text));
  return FINISHED;
}

/** Makes a text a curve of its letters' outlines, which has no font */
function outline(s: Session, text: TextCurve, o?: Obj): void {
  const curve = new Curve();
  for (const k of Object.keys(curve)) if (k !== 'name') Reflect.set(curve, k, Reflect.get(text, k));
  curve.splines = letters(text, o).flat();
  const { name } = text;
  s.blend.add(curve, name);
  s.blend.remap(text, curve);
  s.blend.remove(text);
  s.blend.rename(curve, name);
}

/** What a modifier does nothing without */
const WORKS_BY: Record<string, string> = { ARMATURE: 'object', BOOLEAN: 'object', CURVE: 'object', HOOK: 'object', LATTICE: 'object', NODES: 'node_group', SHRINKWRAP: 'target' };
const isUnset = (m: Modifier): boolean => {
  const { type, settings } = m;
  const key = type === 'BOOLEAN' && settings.get('operand_type') === 'COLLECTION' ? 'collection' : WORKS_BY[type];
  return key !== undefined && !settings.get(key) && !isSmoothByAngle(m);
};

export const OBJECT_OPS: Record<string, OpFn> = {
  'object.select_all': (s, a) => {
    const action = a.enum('action', ['TOGGLE', 'SELECT', 'DESELECT', 'INVERT'], 'TOGGLE');
    const b = s.blend;
    const objs = b.visibleObjects();
    if (!objs.length) return PASS_THROUGH;
    const sel = b.viewLayer.selected;
    const mode = action === 'TOGGLE' ? (objs.some((o) => sel.has(o)) ? 'DESELECT' : 'SELECT') : action;
    for (const o of objs) {
      if (mode === 'SELECT') sel.add(o);
      else if (mode === 'DESELECT') sel.delete(o);
      else if (sel.has(o)) sel.delete(o);
      else sel.add(o);
    }
    return FINISHED;
  },
  'object.delete': (s, a) => {
    a.bool('use_global', false);
    a.bool('confirm', true);
    const objs = s.blend.selectedObjects();
    for (const o of objs) s.blend.remove(o);
    return objs.length ? FINISHED : CANCELLED;
  },
  'object.shade_smooth': (s, a) => {
    const keep = a.bool('keep_sharp_edges', true);
    return selectedMeshes(s, (o, { data }) => {
      shade(o, data, false);
      if (!keep) data.sharpEdge.fill(0);
    });
  },
  'object.shade_smooth_by_angle': (s, a) => {
    const angle = f32(a.num('angle', Math.PI / 6, 0, Math.PI));
    const keep = a.bool('keep_sharp_edges', true);
    return selectedMeshes(s, (_o, { data }) => data.sharpenByAngle(angle, keep));
  },
  'object.shade_auto_smooth': (s, a) => {
    const on = a.bool('use_auto_smooth', true);
    const angle = f32(a.num('angle', Math.PI / 6, 0, Math.PI));
    if (s.blend.selectedObjects().some((o) => o.data instanceof Curve)) throw unsupported('bpy.ops.object.shade_auto_smooth on a curve or text', "Make it a mesh first: bpy.ops.object.convert(target='MESH').");
    selectedMeshes(s, (o, { data }) => {
      const had = o.modifiers;
      shade(o, data, false);
      if (!on) return;
      o.modifiers = had;
      (had.find(isSmoothByAngle) ?? addModifier(o, 'Smooth by Angle', NODES)).settings.set('angle', angle);
    });
    return FINISHED;
  },
  'object.shade_flat': (s, a) => {
    const keep = a.bool('keep_sharp_edges', true);
    return selectedMeshes(s, (o, { data }) => {
      shade(o, data, true);
      if (!keep) data.sharpEdge.fill(0);
    });
  },
  'object.transform_apply': (s, a) => {
    const loc = a.bool('location', true);
    const rot = a.bool('rotation', true);
    const scl = a.bool('scale', true);
    const properties = a.bool('properties', true);
    a.onlyDefault('isolate_users', false, 'Leave isolate_users out.');
    // A camera and a light keep their transform, but for the scale of an area light
    const objs = s.blend.selectedObjects().filter((o) => !(o.data instanceof Camera) && (!(o.data instanceof Light) || o.data.type === 'AREA'));
    // Shared data would be changed for every user: Blender refuses
    for (const o of objs) {
      const { name, data } = o;
      if ((data instanceof Mesh || data instanceof Curve || data instanceof MetaBall || data instanceof Lattice || data instanceof Armature) && s.blend.users(data) > 1) throw new BpyError('RuntimeError', `Error: Cannot apply to a multi user: Object "${name}", ${dataType(data)} "${data.name}", aborting`);
      if (data instanceof Light && (loc || rot)) throw new BpyError('RuntimeError', `Error: Area Lights can only have scale applied: "${name}"`);
      if (data instanceof TextCurve && (loc || rot)) throw new BpyError('RuntimeError', `Error: Text objects can only have their scale applied: "${name}"`);
      if (data instanceof Curve && data.dimensions === '2D' && (loc || rot)) throw new BpyError('RuntimeError', `Error: Rotation/Location cannot apply to a 2D curve: Object "${name}", Curve "${data.name}", aborting`);
    }
    for (const o of objs) {
      const before = o.matrixBasis;
      const onBones = s.blend.objects.filter((c) => c.parent === o && c.parentType === 'BONE').map((c) => ({ c, world: c.matrixWorld }));
      const keepLoc: Vec3 = loc ? [0, 0, 0] : [...o.location];
      const R = rot ? identity() : rotationOf(o);
      const S = scl ? identity() : scaling(o.scale);
      const after = mul(mul(translation(keepLoc), R), S);
      const delta = mul(invert(after), before);
      if (o.data instanceof Mesh) {
        o.data.data.transform(delta);
        if (det3(delta) < 0) o.data.data.flipFaces();
      } else if (o.data instanceof Curve) scaleCurve(o.data, delta, properties);
      else if (o.data instanceof MetaBall) transformMeta(o.data, delta, properties);
      else if (o.data instanceof Lattice) transformLattice(o.data, delta);
      else if (o.data instanceof Armature) for (const bone of o.data.bones) moveBone(bone, delta, true, true);
      else if (o.data instanceof Light && scl) Object.assign(o.data, { size: f32(o.data.size * o.scale[0]), sizeY: f32(o.data.sizeY * o.scale[1]) });
      else if (!o.data && scl) o.emptyDisplaySize = f32(o.emptyDisplaySize * Math.max(...o.scale.map(Math.abs)));
      // Children keep their world placement
      for (const c of s.blend.objects) if (c.parent === o && c.parentType === 'OBJECT') c.matrixParentInverse = mul(delta, c.matrixParentInverse).map(f32);
      if (loc) o.location = [0, 0, 0];
      if (rot) {
        o.rotationEuler = [0, 0, 0];
        o.rotationQuaternion = [1, 0, 0, 0];
        o.rotationAxisAngle = [0, 0, 1, 0];
      }
      if (scl) o.scale = [1, 1, 1];
      for (const { c, world } of onBones) c.matrixParentInverse = mul(mul(invert(parentPlace(c)), world), invert(c.matrixBasis)).map(f32);
    }
    return objs.length ? FINISHED : CANCELLED;
  },
  'object.join': (s, a) => {
    const b = s.blend;
    const active = b.viewLayer.active;
    if (!active || !['MESH', 'CURVE', 'ARMATURE'].includes(active.type)) throw pollFailed(a.op);
    if (b.mode === 'EDIT') throw new BpyError('RuntimeError', 'Error: This data does not support joining in edit mode');
    const kind = active.type.toLowerCase();
    if (!b.viewLayer.selected.has(active)) {
      s.messages.push(`Warning: Active object is not a selected ${kind}`);
      return CANCELLED;
    }
    const others = b.selectedObjects().filter((o) => o !== active && o.type === active.type);
    const target = active.data;
    if (!(target instanceof Mesh)) {
      if (others.length) throw unsupported(`Joining ${kind}s`, target instanceof Armature ? 'Make all the bones in one armature: rig.data.edit_bones.new(name) in its edit mode.' : 'Make all the splines in one curve: curve.splines.new(type).');
      return FINISHED;
    }
    if (!others.length) {
      s.messages.push('Warning: No mesh data to join');
      return CANCELLED;
    }
    const colors = [active, ...others].flatMap((o) => (o.data instanceof Mesh ? o.data.data.colors : []));
    const split = colors.find((c) => colors.some((d) => d.name === c.name && d.domain !== c.domain));
    if (split) throw unsupported(`Joining meshes whose color attribute "${split.name}" is on vertices in one and on corners in another`, 'Give them the same domain.');
    // The active mesh is changed in place: other users of it see the join too
    const inv = invert(active.matrixWorld);
    const keyed = target.data.shapes.length > 0;
    // One slot for each material of all. A mesh without any has an empty one among them, where its faces go unless a script gave them numbers, which they keep
    const slotsOf = (o: Obj) => Array.from({ length: Math.max(1, o.slotCount) }, (_, i) => o.slotMaterialAt(i));
    const mats = [...new Set([active, ...others].flatMap(slotsOf))];
    const numbers = (o: Obj, of: MeshData) => {
      const to = slotsOf(o).map((m) => mats.indexOf(m));
      return o.slotCount || !of.materialIndex.some(Boolean) ? of.materialIndex.map((m) => at(to, Math.min(m, to.length - 1))) : of.materialIndex.slice();
    };
    target.data.materialIndex.set(numbers(active, target.data));
    if (active.slotCount || mats.some(Boolean)) {
      target.materials = mats;
      Object.assign(active, { slotLink: [], slotMaterial: [] });
    }
    for (const o of others) {
      if (!(o.data instanceof Mesh)) continue;
      const m = mul(inv, o.matrixWorld);
      // A mirrored object's faces keep their order of vertices, as in Blender: they end up facing the other way
      const first = target.data.faceCount;
      target.data.append(o.data.data, m);
      target.data.materialIndex.set(numbers(o, o.data.data), first);
      for (const c of b.objects) if (c.parent === o) {
        const w = c.matrixWorld;
        hang(c, active);
        c.matrixWorld = w;
      }
      b.remove(o);
    }
    if (!keyed) b.nameKeys(target);
    return FINISHED;
  },
  'object.modifier_add': (s, a) => {
    const o = activeObject(s, a.op);
    if (o.hideViewport) throw pollFailed(a.op, HIDDEN);
    const addable = ADDABLE[o.type === 'FONT' ? 'CURVE' : o.type]?.split(' ') ?? [];
    const type = a.enum('type', addable, 'SUBSURF');
    activeOnly(a);
    if (!addable.includes(type)) {
      s.messages.push(`Warning: Modifiers cannot be added to object '${o.name}'`);
      return CANCELLED;
    }
    if (!(o.data instanceof Mesh || o.data instanceof Curve)) throw unsupported(`Modifier '${type}' on an object of type ${o.type}`, 'Meshes, curves and texts have modifiers here.');
    newModifier(o, MODIFIER_NAMES[type] ?? type, type);
    return FINISHED;
  },
  'node.new_geometry_nodes_modifier': (s, a) => {
    a.done();
    const o = s.blend.viewLayer.active;
    if (!o || !(o.data instanceof Mesh || o.data instanceof Curve)) throw pollFailed('node.new_geometry_nodes_modifier');
    // A group that passes the geometry on, as Blender's window starts one
    const g = Object.assign(s.blend.newNodeGroup('Geometry Nodes'), { idname: 'GeometryNodeTree', isModifier: true, next: 2 });
    g.sockets = [{ n: 'Geometry', id: 'Socket_1', t: 'GEOMETRY', out: true, props: new Map() }, { n: 'Geometry', id: 'Socket_0', t: 'GEOMETRY', out: false, props: new Map() }];
    const [from, to] = [new ShaderNode('Group Input', 'NodeGroupInput'), new ShaderNode('Group Output', 'NodeGroupOutput')];
    from.location = [-340, 0];
    to.location = [200, 0];
    from.group = to.group = g;
    g.nodes = [from, to];
    g.links = [{ from, fromSocket: 'Socket_0', to, toSocket: 'Socket_1' }];
    newModifier(o, MODIFIER_NAMES.NODES ?? '', NODES).settings.set('node_group', g);
    return FINISHED;
  },
  'object.modifier_remove': (s, a) => {
    const name = a.str('modifier', '');
    a.bool('report', false);
    activeOnly(a);
    const o = activeObject(s, a.op, INCORRECT);
    const m = o.modifiers.find((x) => x.name === name);
    if (!m) return CANCELLED;
    removeModifiers(o, (x) => x === m);
    return FINISHED;
  },
  'object.modifier_move_up': (s, a) => moveModifier(s, a, (i) => i - 1),
  'object.modifier_move_down': (s, a) => moveModifier(s, a, (i) => i + 1),
  'object.modifier_move_to_index': (s, a) => {
    const to = a.int('index', 0, 0);
    return moveModifier(s, a, () => to);
  },
  'object.modifier_apply': (s, a) => {
    const name = a.str('modifier', '');
    a.bool('report', false);
    a.bool('merge_customdata', true);
    const single = a.bool('single_user', false);
    a.bool('all_keyframes', false);
    activeOnly(a);
    if (s.blend.mode === 'EDIT') throw new BpyError('RuntimeError', 'Operator bpy.ops.object.modifier_apply.poll() This modifier operation is not allowed from Edit mode');
    const o = activeObject(s, a.op, INCORRECT);
    if (!o.data) throw pollFailed(a.op, 'Modifiers cannot be applied on empty object type');
    const m = o.modifiers.find((x) => x.name === name);
    if (!m || !(o.data instanceof Mesh || o.data instanceof Curve)) return CANCELLED;
    if (isUnset(m)) throw new BpyError('RuntimeError', 'Error: Modifier is disabled, skipping apply');
    if (o.data instanceof Curve) return applyToCurve(s, o, o.data, m, single);
    if (o.data.data.shapes.length) throw new BpyError('RuntimeError', 'Error: Modifier cannot be applied to a mesh with shape keys');
    if (!single && s.blend.users(o.data) > 1) throw new BpyError('RuntimeError', 'Error: Modifiers cannot be applied to multi-user data');
    const me = ownMesh(s, o, o.data);
    if (o.modifiers[0] !== m) s.messages.push('Info: Applied modifier was not first, result may not be as expected');
    bake(me, selecting(me.data.copy(), DESELECTS.has(m.type), (data) => applyModifier(data, m, o, evalContext(o))));
    o.modifiers = o.modifiers.filter((x) => x !== m);
    return FINISHED;
  },
  'object.shape_key_add': (s, a) => {
    const { o, me } = shapedObject(s, a.op);
    const fromMix = a.bool('from_mix', true);
    const count = me.data.shapes.length;
    addShape(s.blend, me, count ? `Key ${count}` : 'Basis', fromMix);
    o.activeShape = count;
    return FINISHED;
  },
  'object.shape_key_remove': (s, a) => {
    const { o, me } = shapedObject(s, a.op);
    const all = a.bool('all', false);
    if (a.bool('apply_mix', false)) throw unsupported('shape_key_remove(apply_mix=True)', "Apply the keys with bpy.ops.object.convert(target='MESH').");
    const key = me.data.shapes[o.activeShape];
    if (!key) return CANCELLED;
    if (all) me.data.shapes = [];
    else removeShape(me.data, key);
    o.activeShape = Math.max(0, all ? 0 : o.activeShape - 1);
    return FINISHED;
  },
  'object.shape_key_clear': (s, a) => {
    const { me } = shapedObject(s, a.op);
    for (const k of me.data.shapes) k.value = Math.min(k.sliderMax, Math.max(k.sliderMin, 0));
    return FINISHED;
  },
  'object.voxel_remesh': (s) => {
    const me = s.blend.viewLayer.active?.data;
    if (!(me instanceof Mesh)) throw pollFailed('object.voxel_remesh');
    if (s.blend.mode === 'EDIT') throw new BpyError('RuntimeError', 'Operator bpy.ops.object.voxel_remesh.poll() The remesher cannot run from edit mode');
    if (!(me.remesh.size > 0)) throw new BpyError('RuntimeError', 'Error: Voxel remesher cannot run with a voxel size of 0.0');
    if (!me.data.faceCount) return CANCELLED;
    me.data = voxelRemesh(me.data, me.remesh);
    return FINISHED;
  },
  'object.convert': (s, a) => {
    const target = a.enum('target', ['CURVE', 'CURVES', 'MESH', 'GPENCIL', 'POINTCLOUD', 'GREASEPENCIL'], 'MESH', ['MESH', 'CURVE']);
    a.onlyDefault('keep_original', false, 'Copy the object first (obj.copy()) to keep it.');
    for (const k of ['merge_customdata', 'thickness', 'faces', 'offset']) a.any(k);
    if (target === 'CURVE') return toCurves(s);
    const curves = s.blend.selectedObjects().filter((o) => o.data instanceof Curve);
    for (const o of curves) {
      const curve = o.data;
      // Not one whose curve another has made a mesh of already
      if (curve instanceof Curve) {
        const data = evaluatedCurve(o, curve);
        data.deselect();
        // Under the curve's name, but for a line of its own; the curve stays in bpy.data
        const line = data.vertCount && !data.faceCount && !o.modifiers.some((m) => m.showViewport);
        const me = s.blend.newMesh(line ? 'Mesh' : curve.name);
        me.data = data;
        me.materials = [...curve.materials];
        for (const user of s.blend.objects) if (user.data === curve) user.data = me;
        if (curve instanceof TextCurve) outline(s, curve, o);
      }
      o.modifiers = [];
    }
    convertMeta(s);
    return selectedMeshes(s, (o, me) => {
      if (!o.modifiers.length && !me.data.shapes.length) return;
      const deselects = o.modifiers.some((m) => m.showViewport && DESELECTS.has(m.type));
      bake(ownMesh(s, o, me), selecting(me.data.copy(), deselects, (data) => evaluatedMesh(o, Object.assign(new Mesh(), { data }))));
      o.modifiers = [];
    });
  },
  'object.mode_set': (s, a) => {
    const o = activeObject(s, a.op);
    if (o.hideViewport) throw pollFailed(a.op, HIDDEN);
    const mode = a.enum('mode', ['OBJECT', ...(MODES[o.type] ?? [])], 'OBJECT', ['OBJECT', 'EDIT', 'POSE']);
    const toggle = a.bool('toggle', false);
    const want = toggle && mode === o.mode ? 'OBJECT' : mode === 'EDIT' || mode === 'POSE' ? mode : 'OBJECT';
    if (want === 'EDIT' && !(o.data instanceof Armature || o.data instanceof Mesh)) throw unsupported(`Edit mode on a ${o.type.toLowerCase()} object`, 'Edit mode works on meshes and armatures here.');
    switchMode(s.blend, o, want);
    return FINISHED;
  },
  'object.editmode_toggle': (s) => {
    const o = s.blend.viewLayer.active;
    if (!(o?.data instanceof Armature || o?.data instanceof Mesh)) throw pollFailed('object.editmode_toggle');
    switchMode(s.blend, o, o.mode === 'EDIT' ? 'OBJECT' : 'EDIT');
    return FINISHED;
  },
  'object.parent_set': (s, a) => {
    const type = a.enum('type', ['OBJECT', 'ARMATURE', 'ARMATURE_NAME', 'ARMATURE_AUTO', 'ARMATURE_ENVELOPE', 'BONE', 'BONE_RELATIVE', 'CURVE', 'FOLLOW', 'PATH_CONST', 'LATTICE', 'VERTEX', 'VERTEX_TRI'], 'OBJECT', ['OBJECT', 'ARMATURE', 'ARMATURE_NAME', 'ARMATURE_AUTO', 'BONE']);
    a.onlyDefault('xmirror', false, 'Leave xmirror out.');
    const keep = a.bool('keep_transform', false);
    const parent = s.blend.viewLayer.active;
    if (!parent) throw pollFailed('object.parent_set');
    const armature = parent.data instanceof Armature ? parent.data : undefined;
    const bone = type === 'BONE' ? armature?.bones.find((b) => b.id === armature.active) : undefined;
    if (type === 'BONE' && !bone) throw new BpyError('RuntimeError', 'Error: No active bone');
    const children = s.blend.selectedObjects().filter((o) => o !== parent);
    // Not Blender's: it hangs them on the active object as they are, and nothing moves
    if (type.startsWith('ARMATURE') && !armature) s.messages.push(`Warning: parent_set(type='${type}') moves nothing: the active object, ${parent.name}, is no armature. Set view_layer.objects.active = rig first.`);
    for (const o of children) {
      const world = o.matrixWorld;
      hang(o, parent, bone?.name);
      if (keep) {
        o.matrixBasis = world;
        o.settleParent();
      }
      if (!armature || !type.startsWith('ARMATURE') || !(o.data instanceof Mesh)) continue;
      const left = skinTo(o, o.data, parent, armature, type === 'ARMATURE_AUTO' ? 'AUTO' : type === 'ARMATURE_NAME' ? 'NAME' : 'NONE');
      if (left) s.messages.push(`Warning: no bone moves ${left} of the ${o.data.data.vertCount} vertices of ${o.name}: their part of the mesh sees no bone. Give them to a bone's group: obj.vertex_groups[bone].add(vertices, 1.0, 'REPLACE').`);
    }
    return FINISHED;
  },
  'object.parent_clear': (s, a) => {
    const type = a.enum('type', ['CLEAR', 'CLEAR_KEEP_TRANSFORM', 'CLEAR_INVERSE'], 'CLEAR');
    for (const o of s.blend.selectedObjects()) {
      const world = o.matrixWorld;
      if (type === 'CLEAR_INVERSE') o.matrixParentInverse = identity();
      else o.setParent(null);
      if (type === 'CLEAR_KEEP_TRANSFORM') o.matrixBasis = world;
    }
    return FINISHED;
  },
  'object.add': (s, a) => {
    const type = a.enum('type', ['MESH', 'CURVE', 'SURFACE', 'META', 'FONT', 'CURVES', 'POINTCLOUD', 'VOLUME', 'GREASEPENCIL', 'ARMATURE', 'LATTICE', 'EMPTY', 'LIGHT', 'LIGHT_PROBE', 'CAMERA', 'SPEAKER'], 'EMPTY', ['EMPTY', 'LATTICE']);
    const radius = f32(a.num('radius', 1, 0));
    a.any('scale');
    const done = addObject(s, titled(type), type === 'LATTICE' ? s.blend.newLattice('Lattice') : null, a);
    const o = s.blend.viewLayer.active;
    // The radius is the size of an empty as it is drawn, and the scale of a lattice
    if (o && type === 'LATTICE') o.scale = f32v([radius, radius, radius]);
    else if (o) o.emptyDisplaySize = radius;
    return done;
  },
  'object.armature_add': (s, a) => {
    const armature = s.blend.newArmature('Armature');
    const bone = newBone((armature.active = ++armature.last), 'Bone');
    bone.tail = [0, 0, f32(a.num('radius', 1, 0))];
    armature.bones = [bone];
    return addObject(s, 'Armature', armature, a);
  },
  'object.camera_add': (s, a) => {
    a.bool('enter_editmode', false);
    return addObject(s, 'Camera', s.blend.newCamera('Camera'), a);
  },
  'object.light_add': (s, a) => {
    const type = a.enum('type', ['POINT', 'SUN', 'SPOT', 'AREA'], 'POINT');
    const size = f32(a.num('radius', 1));
    const l = s.blend.newLight(titled(type), type);
    if (type === 'AREA') Object.assign(l, { size, sizeY: size });
    if (type === 'SUN') l.energy = 1;
    return addObject(s, titled(type), l, a);
  },
  'object.text_add': (s, a) => {
    const text = s.blend.newCurve('Text', 'FONT');
    if (text instanceof TextCurve) text.size = f32(a.num('size', 1, 0));
    return addObject(s, 'Text', text, a);
  },
  'object.empty_add': (s, a) => {
    const emptyDisplayType = a.enum('type', EMPTY_TYPES, 'PLAIN_AXES');
    const emptyDisplaySize = f32(a.num('radius', 1));
    const done = addObject(s, 'Empty', null, a);
    if (s.blend.viewLayer.active) Object.assign(s.blend.viewLayer.active, { emptyDisplayType, emptyDisplaySize });
    return done;
  },
  'object.collection_instance_add': (s, a) => {
    const name = a.str('collection', '') || a.str('name', '');
    const c = s.blend.collections.find((x) => x.name === name);
    if (!c) throw new BpyError('TypeError', `Converting py args to operator properties:  enum "${name}" not found in (${s.blend.collections.map((x) => `'${x.name}'`).join(', ')})`);
    const done = addObject(s, c.name, null, a);
    if (s.blend.viewLayer.active) Object.assign(s.blend.viewLayer.active, { instanceType: 'COLLECTION', instanceCollection: c });
    return done;
  },
  'object.duplicates_make_real': (s, a) => {
    const b = s.blend;
    const onBase = a.bool('use_base_parent', false);
    const asBefore = a.bool('use_hierarchy', false);
    for (const o of b.selectedObjects()) {
      const all = shownBy(o, b.sceneObjects(), (x) => shownMesh(b, x));
      const made = new Map(all.map((x) => [x, b.newObject(x.of.name, null)]));
      const world = new Map<Obj, Mat4>();
      for (const [x, to] of made) {
        const { of } = x;
        copyInto(of, to);
        const above = asBefore ? all.find((y) => y.of === of.parent && y.group === x.group) : undefined;
        const base = asBefore && x.by ? made.get(x.by) : undefined;
        const parent = (above && made.get(above)) ?? (onBase ? (base ?? o) : null);
        Object.assign(to, { parent, instanceType: 'NONE', ...(!above && { parentType: 'OBJECT' }) });
        world.set(to, x.at);
        for (const c of b.usersCollection(o)) b.link(c, to);
        b.viewLayer.selected.add(to);
      }
      // Parents first: a place is told from the one it hangs on
      const put = (to: Obj): void => {
        const at = world.get(to);
        if (!at) return;
        world.delete(to);
        if (to.parent) put(to.parent);
        to.matrixBasis = to.parent ? mul(invert(parentMatrix(to)), at) : at;
      };
      for (const to of made.values()) put(to);
      o.instanceType = 'NONE';
      b.viewLayer.selected.delete(o);
    }
    return FINISHED;
  }
};

/** Moves the active object's modifier to the index `to` gives for its own */
function moveModifier(s: Session, a: OpArgs, to: (i: number) => number): unknown {
  const name = a.str('modifier', '');
  a.bool('report', false);
  const o = activeObject(s, a.op, INCORRECT);
  const i = o.modifiers.findIndex((x) => x.name === name);
  if (i < 0) return CANCELLED;
  const j = Math.max(0, Math.min(o.modifiers.length - 1, to(i)));
  const [m] = o.modifiers.splice(i, 1);
  if (m) o.modifiers.splice(j, 0, m);
  return FINISHED;
}

/** Modifiers whose mesh has nothing selected, whatever was */
const DESELECTS = new Set(['BEVEL', 'REMESH', 'WIREFRAME']);
/** Makes a mesh from another that is selected where the other was: the selection goes along as attributes do */
function selecting(from: MeshData, deselects: boolean, make: (from: MeshData) => MeshData): MeshData {
  const { select } = from;
  if (select) from.attributes.push({ name: SELECTED.vert, type: 'BOOLEAN', domain: 'POINT', v: select.vert.map(Number) }, { name: SELECTED.face, type: 'BOOLEAN', domain: 'FACE', v: select.face.map(Number) });
  from.select = undefined;
  const out = make(from);
  const attributes = out.attributes;
  out.attributes = attributes.filter((a) => a.name !== SELECTED.vert && a.name !== SELECTED.face);
  if (deselects || select?.vert.every((x) => !x)) {
    out.deselect();
    return out;
  }
  if (!select) return out;
  const on = (name: string, n: number): boolean[] => {
    const v = attributes.find((a) => a.name === name)?.v ?? [];
    return Array.from({ length: n }, (_, i) => !!v[i]);
  };
  const vert = on(SELECTED.vert, out.vertCount);
  const edge = Array.from({ length: out.edges.length / 2 }, (_, e) => !!vert[at(out.edges, e * 2)] && !!vert[at(out.edges, e * 2 + 1)]);
  out.select = { vert, edge, face: on(SELECTED.face, out.faceCount) };
  return out;
}
const SELECTED = { vert: '.select_vert', face: '.select_poly' };

/** Gives a mesh its evaluated data, with the material slots the modifiers gave it */
function bake(me: Mesh, data: MeshData): void {
  if (data.slots) me.materials = data.slots;
  data.slots = undefined;
  me.data = data;
}

