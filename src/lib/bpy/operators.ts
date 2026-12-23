// The operators: bpy.ops and bmesh.ops, each with the arguments Blender gives it
import { hang, setMode, skinTo } from './armature';
import { bevel } from './bevel';
import { bisectPlane } from './bisect';
import { BMEdge, BMesh, BMFace, BMVert, deleteGeom, recalcFaceNormals, removeDoubles, type BMElem, type DeleteContext } from './bmesh';
import type { Session } from './api';
import { moveBone, newBone } from './bones';
import { curveToMesh } from './curve-mesh';
import { editOps, fillLoops, flushSelect } from './edit';
import { duplicate, extrudeFaceRegion } from './extrude';
import { DEFAULT_EXPORT, LIGHTING_MODES } from './gltf';
import { readGltf } from './gltfread';
import { fillHoles } from './holes';
import { convexHull } from './hull';
import { importGltf, leftOut } from './importer';
import { openMain } from './mainfile';
import { at, det3, f32, f32v, identity, invert, mul, normalize, scaling, transformPoint, translation, type Mat4, type Vec3 } from './math';
import type { MeshData } from './mesh';
import { addModifier, applyModifier, evalContext, evaluatedMesh, MODIFIER_NAMES, newModifier, removeModifiers, SMOOTH_BY_ANGLE } from './modifiers';
import OP_ARGS from './op-args.json';
import { createCircle, createCone, createCube, createGrid, createIcosphere, createUvSphere, torusMesh, type Fill } from './primitives';
import { rotationOf } from './placed';
import { exportOp, saveMain } from './roundtrip';
import { Armature, BpyError, Curve, EMPTY_TYPES, ID_TYPES, Mesh, TextCurve, unsupported, type Obj, type ObjectData } from './scene';
import { isBlenderBmeshOp, isBlenderOp } from './rna';
import { spin } from './spin';
import { factorySettings } from './startup';
import { subdivideEdges } from './subdivide';
import { triangulateFaces, type NgonMethod, type QuadMethod } from './triangulate';
import { smartProject } from './uv-smart';
import { voxelRemesh } from './voxel-remesh';
import { bool, enumOf, int, isRecord, matrix, num, str, vec3 } from './values';

export function runOperator(s: Session, op: string, kw: Record<string, unknown>): unknown {
  const fn = OPERATORS[op];
  if (!fn) throw (isBlenderOp(op) ?? KNOWN_OP_MODULES.has(op.split('.')[0] ?? '')) ? unsupported(`bpy.ops.${op}`, opHint(op)) : new BpyError('AttributeError', `Calling operator "bpy.ops.${op}" error, could not be found`);
  checkArgs(op, kw, OP_ARGS.ops);
  if (OBJECT_MODE_ONLY.has(op) && s.blend.mode !== 'OBJECT') throw new BpyError('RuntimeError', `Operator bpy.ops.${op}.poll() failed, context is incorrect`);
  const args = new OpArgs(op, kw, s);
  const said = s.messages.length;
  let result: unknown;
  try {
    result = fn(s, args);
    args.done();
  } catch (e) {
    // A failed operator reports only its error
    s.messages.length = said;
    throw e;
  }
  if (op === 'wm.read_factory_settings' || op === 'wm.read_homefile') s.dirty = false;
  else if (!LEAVES_CLEAN.has(op)) s.touch();
  return result;
}

export function runBmeshOp(s: Session, op: string, kw: Record<string, unknown>): unknown {
  const fn = BMESH_OPS[op];
  if (!fn) throw isBlenderBmeshOp(op) ? unsupported(`bmesh.ops.${op}`, `The supported bmesh.ops are ${Object.keys(BMESH_OPS).join(', ')}.`) : new BpyError('AttributeError', `BMeshOpsModule: operator "${op}" doesn't exist`);
  const bm = s.arg(kw.bm);
  if (!(bm instanceof BMesh)) throw new BpyError('TypeError', `bmesh.ops.${op}: keyword "bm" expected a BMesh`);
  bm.check();
  checkArgs(`bmesh.ops.${op}`, kw, OP_ARGS.bmesh, op, ['bm']);
  const args = new OpArgs(`bmesh.ops.${op}`, kw, s, ['bm']);
  const out = fn(s, bm, args);
  args.done();
  bm.lookup.clear();
  bm.index();
  return out;
}

/** The arguments of one operator call: each is read once by name with its Blender default; done() fails on any left over */
export class OpArgs {
  private left: Set<string>;
  /** The arguments that came as a whole Python float, which a whole number or a boolean does not take */
  private floats: Set<unknown>;
  readonly op: string;
  readonly kw: Record<string, unknown>;
  readonly s: Session;
  constructor(op: string, kw: Record<string, unknown>, s: Session, skip: string[] = []) {
    this.op = op;
    this.kw = kw;
    this.s = s;
    this.left = new Set(Object.keys(kw).filter((k) => !skip.includes(k) && k !== '_floats'));
    this.floats = new Set(Array.isArray(kw._floats) ? kw._floats : []);
  }
  /** How Blender names an argument in the error for its value */
  private what(name: string): string {
    if (this.op.startsWith('bmesh.ops.')) return `${this.op.slice(10)}: keyword "${name}"`;
    const [module = '', op = ''] = this.op.split('.');
    return `Converting py args to operator properties: ${module.toUpperCase()}_OT_${op}.${name}`;
  }
  /** Every argument name the operator looked for: the names it knows */
  private asked = new Set<string>();
  take(name: string): unknown {
    this.left.delete(name);
    this.asked.add(name);
    const v = this.kw[name];
    return v === undefined ? undefined : this.s.arg(v);
  }
  /** An argument that changes nothing this bpy makes (animation, skins): taken whatever it is */
  any(name: string): void {
    this.take(name);
  }
  /** The keyword arguments not taken yet */
  remaining(): string[] {
    return [...this.left];
  }
  has(name: string): boolean {
    return this.kw[name] !== undefined;
  }
  num(name: string, d: number, min = -Infinity, max = Infinity): number {
    const v = this.take(name);
    return v === undefined ? d : Math.min(max, Math.max(min, num(v, this.what(name))));
  }
  int(name: string, d: number, min = -Infinity, max = Infinity): number {
    const v = this.take(name);
    return v === undefined ? d : Math.min(max, Math.max(min, int(v, this.what(name), this.floats.has(name))));
  }
  bool(name: string, d: boolean): boolean {
    const v = this.take(name);
    return v === undefined ? d : bool(v, this.what(name), this.floats.has(name));
  }
  str(name: string, d: string): string {
    const v = this.take(name);
    return v === undefined ? d : str(v, this.what(name));
  }
  vec(name: string, d: Vec3): Vec3 {
    const v = this.take(name);
    return v === undefined ? [...d] : vec3(v, this.what(name));
  }
  matrix(name: string): Mat4 {
    const v = this.take(name);
    return v === undefined ? identity() : matrix(v, this.what(name));
  }
  /** An enum, with the values this supports: another of Blender's values fails as not supported */
  enum<T extends string>(name: string, items: readonly T[], d: T, supported: readonly T[] = items): T {
    const v = this.take(name);
    if (v === undefined) return d;
    const e = enumOf(v, items, this.what(name));
    if (!supported.includes(e)) throw unsupported(`${this.op}(${name}='${e}')`, `Supported: ${supported.map((x) => `'${x}'`).join(', ')}.`);
    return e;
  }
  /** An argument Blender has that this takes only at its default */
  onlyDefault(name: string, d: unknown, hint: string): void {
    const v = this.take(name);
    if (v !== undefined && JSON.stringify(v) !== JSON.stringify(d)) throw unsupported(`${this.op}(${name}=${JSON.stringify(v)})`, hint);
  }
  elems<T>(name: string, cls: new (...a: never[]) => T): T[] {
    const v = this.take(name);
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) throw new BpyError('TypeError', `${this.op}: keyword "${name}" expected a list of elements`);
    return v.filter((x): x is T => x instanceof cls);
  }
  geom(name: string): BMElem[] {
    const v = this.take(name);
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is BMElem => x instanceof BMVert || x instanceof BMEdge || x instanceof BMFace);
  }
  done(): void {
    const [k] = this.left;
    if (k !== undefined) {
      // Not Blender's: the nearest name it knows, so the next try is right
      const near = nearestName(k, [...this.asked]);
      const hint = near ? ` Did you mean "${near}"?` : '';
      if (this.op.startsWith('bmesh.ops.')) throw new BpyError('TypeError', `${this.op}: keyword "${k}" is invalid for this operator.${hint}`);
      throw new BpyError('TypeError', `Converting py args to operator properties:: keyword "${k}" unrecognized.${hint}`);
    }
  }
}

/**
 * Fails on an argument the operator does not have before it acts, as Blender does, naming the one most likely meant
 * (op-args.json holds Blender's names, written by scripts/bpy-diff/op-args.py)
 */
function checkArgs(what: string, kw: Record<string, unknown>, table: Record<string, string[]>, key = what, skip: string[] = []): void {
  const known = table[key];
  if (!known) return;
  for (const k of Object.keys(kw)) {
    if (k.startsWith('_') || skip.includes(k) || known.includes(k)) continue;
    const near = nearestName(k, known);
    const hint = near ? ` Did you mean "${near}"?` : '';
    if (what.startsWith('bmesh.ops.')) throw new BpyError('TypeError', `${what}: keyword "${k}" is invalid for this operator.${hint}`);
    throw new BpyError('TypeError', `Converting py args to operator properties:: keyword "${k}" unrecognized.${hint}`);
  }
}

/** The known name closest to a wrong one: one holds the other, they share a word, or few letters differ */
export function nearestName(wrong: string, known: string[]): string | undefined {
  const words = (x: string): string[] => x.toLowerCase().split('_').filter(Boolean);
  const same = (a: string, b: string): boolean => a === b || (a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a)));
  let best: { name: string; score: number } | undefined;
  for (const name of known) {
    const ws = words(name);
    const shared = words(wrong).filter((w) => ws.some((v) => same(w, v))).length;
    const d = editDistance(wrong, name);
    const score = (wrong.includes(name) || name.includes(wrong) ? 3 : 0) + shared * 2 + (d <= Math.max(2, wrong.length / 4) ? 3 - d / 2 : 0);
    if (score > 0 && (!best || score > best.score)) best = { name, score };
  }
  return best?.name;
}

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(at(row, j) + 1, at(next, j - 1) + 1, at(row, j - 1) + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return at(row, b.length);
}

// bpy.ops ---------------------------------------------------------------------------------------------------------
const KNOWN_OP_MODULES = new Set(['object', 'mesh', 'wm', 'export_scene', 'import_scene', 'transform', 'uv', 'curve', 'material', 'scene', 'view3d', 'node', 'render', 'collection', 'outliner', 'world', 'screen', 'ed', 'file', 'sculpt', 'paint', 'anim', 'armature', 'pose', 'image', 'texture', 'geometry', 'cycles']);

function opHint(op: string): string {
  if (op.startsWith('object.skin_') || op === 'transform.skin_resize') return 'Set mesh.skin_vertices[0].data[i].radius and .use_root on the vertices.';
  if (op.startsWith('mesh.')) return 'Edit meshes with bmesh instead (bmesh.new(), bm.from_mesh(obj.data), bmesh.ops, bm.to_mesh(obj.data)).';
  if (op.startsWith('pose.')) return 'Set the pose on the bones: rig.pose.bones[name].rotation_euler, location and scale.';
  if (op.startsWith('armature.')) return 'Make and change the bones in edit mode: bones = rig.data.edit_bones; b = bones.new(name); b.head, b.tail, b.parent.';
  if (op.startsWith('object.vertex_group_')) return "Fill the groups yourself: g = obj.vertex_groups.new(name='…'); g.add([v.index for v in obj.data.vertices if …], 1.0, 'REPLACE').";
  if (op.startsWith('uv.')) return "Use bpy.ops.uv.smart_project in edit mode, keep the primitive's own UVs, or set them per corner through bmesh (bm.loops.layers.uv).";
  if (op.startsWith('transform.')) return 'Set obj.location, obj.rotation_euler and obj.scale instead, or move vertices with bmesh.ops.translate.';
  if (op === 'object.quadriflow_remesh') return 'Use bpy.ops.object.voxel_remesh() with obj.data.remesh_voxel_size.';
  return 'Use bpy.data and bmesh to do the same.';
}

/** Operators Blender runs in object mode only */
const OBJECT_MODE_ONLY = new Set(['object.select_all', 'object.shade_smooth', 'object.shade_flat', 'object.shade_smooth_by_angle', 'object.shade_auto_smooth', 'object.transform_apply']);

/** Shading an object smooth or flat takes its Smooth by Angle modifier away */
function dropAutoSmooth(o: Obj): void {
  o.modifiers = o.modifiers.filter((m) => m.type !== SMOOTH_BY_ANGLE);
}

type OpFn = (s: Session, a: OpArgs) => unknown;
/** Operators that change nothing of bpy.data, or set whether it is saved themselves */
const LEAVES_CLEAN = new Set(['export_scene.gltf', 'wm.save_mainfile', 'wm.save_as_mainfile', 'wm.open_mainfile']);
const FINISHED = ['FINISHED'];
const CANCELLED = ['CANCELLED'];

const OPERATORS: Record<string, OpFn> = {
  'wm.read_factory_settings': (s, a) => {
    const empty = a.bool('use_empty', false);
    a.onlyDefault('app_template', '', 'Leave app_template out.');
    s.blend = factorySettings(empty);
    s.mainfile = '';
    return FINISHED;
  },
  'wm.read_homefile': (s, a) => {
    const empty = a.bool('use_empty', false);
    a.bool('use_factory_startup', false);
    a.bool('load_ui', true);
    s.blend = factorySettings(empty);
    s.mainfile = '';
    return FINISHED;
  },
  'object.select_all': (s, a) => {
    const action = a.enum('action', ['TOGGLE', 'SELECT', 'DESELECT', 'INVERT'], 'TOGGLE');
    const b = s.blend;
    const objs = b.sceneObjects().filter((o) => !o.hidden && !o.hideViewport);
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
    let any = false;
    for (const o of s.blend.selectedObjects()) {
      if (!(o.data instanceof Mesh)) continue;
      any = true;
      o.data.data.sharpFace = o.data.data.sharpFace.map(() => false);
      dropAutoSmooth(o);
      if (!keep) o.data.data.sharpEdge = o.data.data.sharpEdge.map(() => false);
    }
    return any ? FINISHED : CANCELLED;
  },
  'object.shade_smooth_by_angle': (s, a) => {
    const angle = f32(a.num('angle', Math.PI / 6, 0, Math.PI));
    const keep = a.bool('keep_sharp_edges', true);
    let any = false;
    for (const o of s.blend.selectedObjects()) {
      if (!(o.data instanceof Mesh)) continue;
      any = true;
      o.data.data.sharpenByAngle(angle, keep);
    }
    return any ? FINISHED : CANCELLED;
  },
  'object.shade_auto_smooth': (s, a) => {
    const on = a.bool('use_auto_smooth', true);
    const angle = f32(a.num('angle', Math.PI / 6, 0, Math.PI));
    for (const o of s.blend.selectedObjects()) {
      if (o.data instanceof Curve) throw unsupported('bpy.ops.object.shade_auto_smooth on a curve or text', "Make it a mesh first: bpy.ops.object.convert(target='MESH').");
      if (!(o.data instanceof Mesh)) continue;
      o.data.data.sharpFace = o.data.data.sharpFace.map(() => false);
      if (!on) dropAutoSmooth(o);
      else (o.modifiers.find((m) => m.type === SMOOTH_BY_ANGLE) ?? addModifier(o, 'Smooth by Angle', SMOOTH_BY_ANGLE)).settings.set('angle', angle);
    }
    return FINISHED;
  },
  'object.shade_flat': (s, a) => {
    a.bool('keep_sharp_edges', true);
    let any = false;
    for (const o of s.blend.selectedObjects()) {
      if (!(o.data instanceof Mesh)) continue;
      any = true;
      o.data.data.sharpFace = o.data.data.sharpFace.map(() => true);
      dropAutoSmooth(o);
    }
    return any ? FINISHED : CANCELLED;
  },
  'object.transform_apply': (s, a) => {
    const loc = a.bool('location', true);
    const rot = a.bool('rotation', true);
    const scl = a.bool('scale', true);
    a.bool('properties', true);
    a.onlyDefault('isolate_users', false, 'Leave isolate_users out.');
    const objs = s.blend.selectedObjects();
    // Shared data would be changed for every user: Blender refuses
    for (const o of objs) {
      const { name, data } = o;
      if ((data instanceof Mesh || data instanceof Curve || data instanceof Armature) && s.blend.users(data) > 1) throw new BpyError('RuntimeError', `Error: Cannot apply to a multi user: Object "${name}", ${ID_TYPES[data.kind]} "${data.name}", aborting`);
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
      } else if (o.data instanceof Curve) scaleCurve(o.data, delta);
      else if (o.data instanceof Armature) for (const bone of o.data.bones) moveBone(bone, delta, true, true);
      // Of a camera, a light or an empty nothing is applied to the data, as in Blender
      // Children keep their world placement
      for (const c of s.blend.objects) if (c.parent === o && c.parentType === 'OBJECT') c.matrixParentInverse = mul(delta, c.matrixParentInverse).map(f32);
      if (loc) o.location = [0, 0, 0];
      if (rot) {
        o.rotationEuler = [0, 0, 0];
        o.rotationQuaternion = [1, 0, 0, 0];
        o.rotationAxisAngle = [0, 0, 1, 0];
      }
      if (scl) o.scale = [1, 1, 1];
      for (const { c, world } of onBones) c.matrixParentInverse = mul(mul(invert(c.parentPlace), world), invert(c.matrixBasis)).map(f32);
    }
    return FINISHED;
  },
  'object.join': (s) => {
    const b = s.blend;
    const active = b.viewLayer.active;
    if (active?.data instanceof Armature) throw unsupported('Joining armatures', 'Make all the bones in one armature: rig.data.edit_bones.new(name) in its edit mode.');
    if (!active || !(active.data instanceof Mesh) || !b.viewLayer.selected.has(active)) throw new BpyError('RuntimeError', 'Operator bpy.ops.object.join.poll() failed, context is incorrect');
    const others = b.selectedObjects().filter((o) => o !== active && o.data instanceof Mesh);
    if (!others.length) throw new BpyError('RuntimeError', 'Error: No mesh objects are selected');
    const target = active.data;
    const colors = [active, ...others].flatMap((o) => (o.data instanceof Mesh ? o.data.data.colors : []));
    const split = colors.find((c) => colors.some((d) => d.name === c.name && d.domain !== c.domain));
    if (split) throw unsupported(`Joining meshes whose color attribute "${split.name}" is on vertices in one and on corners in another`, 'Give them the same domain.');
    // The active mesh is changed in place: other users of it see the join too
    const inv = invert(active.matrixWorld);
    const mats = target.materials;
    for (const o of others) {
      if (!(o.data instanceof Mesh)) continue;
      const map = Array.from({ length: Math.max(o.slotCount, 1) }, (_, i) => {
        const m = o.slotCount ? o.slotMaterialAt(i) : null;
        if (!o.slotCount) return mats.length ? 0 : 0;
        let k = mats.indexOf(m);
        if (k < 0) {
          mats.push(m);
          k = mats.length - 1;
        }
        return k;
      });
      const m = mul(inv, o.matrixWorld);
      // A mirrored object's faces keep their order of vertices, as in Blender: they end up facing the other way
      target.data.append(o.data.data, m, map);
      for (const c of b.objects) if (c.parent === o) {
        const w = c.matrixWorld;
        hang(c, active);
        c.matrixWorld = w;
      }
      b.remove(o);
    }
    return FINISHED;
  },
  'object.modifier_add': (s, a) => {
    const type = a.enum('type', Object.keys(MODIFIER_NAMES), 'SUBSURF');
    a.bool('use_selected_objects', false);
    const o = s.blend.viewLayer.active;
    if (!o || !(o.data instanceof Mesh)) throw new BpyError('RuntimeError', 'Operator bpy.ops.object.modifier_add.poll() failed, context is incorrect');
    newModifier(o, MODIFIER_NAMES[type] ?? type, type);
    return FINISHED;
  },
  'object.modifier_remove': (s, a) => {
    const name = a.str('modifier', '');
    a.bool('report', false);
    a.bool('use_selected_objects', false);
    const o = s.blend.viewLayer.active;
    const m = o?.modifiers.find((x) => x.name === name);
    if (!o || !m) return CANCELLED;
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
    a.bool('use_selected_objects', false);
    const o = s.blend.viewLayer.active;
    const m = o?.modifiers.find((x) => x.name === name);
    if (!o || !m || !(o.data instanceof Mesh)) return CANCELLED;
    if (!m.showViewport) return CANCELLED;
    if (s.blend.users(o.data) > 1) {
      if (!single) {
        s.messages.push('Error: Modifiers cannot be applied to multi-user data');
        throw new BpyError('RuntimeError', 'Error: Modifiers cannot be applied to multi-user data');
      }
      const copy = s.blend.newMesh(o.data.name);
      copy.data = o.data.data.copy();
      copy.materials = [...o.data.materials];
      o.data = copy;
    }
    if (o.modifiers[0] !== m) s.messages.push('Info: Applied modifier was not first, result may not be as expected');
    bake(o.data, applyModifier(o.data.data.copy(), m, o, evalContext(o)));
    o.modifiers = o.modifiers.filter((x) => x !== m);
    return FINISHED;
  },
  'object.voxel_remesh': (s) => {
    const me = s.blend.viewLayer.active?.data;
    if (!(me instanceof Mesh)) throw new BpyError('RuntimeError', 'Operator bpy.ops.object.voxel_remesh.poll() failed, context is incorrect');
    if (s.blend.mode === 'EDIT') throw new BpyError('RuntimeError', 'Operator bpy.ops.object.voxel_remesh.poll() The remesher cannot run from edit mode');
    if (!(me.remesh.size > 0)) throw new BpyError('RuntimeError', 'Error: Voxel remesher cannot run with a voxel size of 0.0');
    if (!me.data.faceCount) return CANCELLED;
    me.data = voxelRemesh(me.data, me.remesh);
    return FINISHED;
  },
  'object.convert': (s, a) => {
    a.enum('target', ['CURVE', 'CURVES', 'MESH', 'GPENCIL', 'POINTCLOUD', 'GREASEPENCIL'], 'MESH', ['MESH']);
    a.onlyDefault('keep_original', false, 'Copy the object first (obj.copy()) to keep it.');
    a.any('merge_customdata');
    a.any('thickness');
    a.any('faces');
    a.any('offset');
    let any = false;
    for (const o of s.blend.selectedObjects()) {
      if (o.data instanceof Curve) {
        // The curve's mesh becomes the object's data, under the curve's name; the curve stays in bpy.data
        const me = s.blend.newMesh(o.data.name);
        me.data = curveToMesh(o.data);
        me.materials = [...o.data.materials];
        o.data = me;
        any = true;
        continue;
      }
      if (!(o.data instanceof Mesh)) continue;
      any = true;
      if (!o.modifiers.length) continue;
      if (s.blend.users(o.data) > 1) {
        const copy = s.blend.newMesh(o.data.name);
        copy.materials = [...o.data.materials];
        bake(copy, evaluatedMesh(o, o.data));
        o.data = copy;
      } else bake(o.data, evaluatedMesh(o, o.data));
      o.modifiers = [];
    }
    return any ? FINISHED : CANCELLED;
  },
  'object.mode_set': (s, a) => {
    const mode = a.enum('mode', ['OBJECT', 'EDIT', 'POSE', 'SCULPT', 'VERTEX_PAINT', 'WEIGHT_PAINT', 'TEXTURE_PAINT', 'PARTICLE_EDIT', 'EDIT_GPENCIL', 'SCULPT_GPENCIL', 'PAINT_GPENCIL', 'WEIGHT_GPENCIL', 'VERTEX_GPENCIL', 'SCULPT_CURVES', 'PAINT_GREASE_PENCIL', 'SCULPT_GREASE_PENCIL', 'WEIGHT_GREASE_PENCIL', 'VERTEX_GREASE_PENCIL'], 'OBJECT', ['OBJECT', 'EDIT', 'POSE']);
    const toggle = a.bool('toggle', false);
    const o = s.blend.viewLayer.active;
    if (!o) throw new BpyError('RuntimeError', 'Operator bpy.ops.object.mode_set.poll() failed, context is incorrect');
    const want = toggle && mode === o.mode ? 'OBJECT' : mode === 'EDIT' || mode === 'POSE' ? mode : 'OBJECT';
    if (want === 'EDIT' && !(o.data instanceof Armature)) {
      if (!(o.data instanceof Mesh)) throw unsupported(`Edit mode on a ${o.type.toLowerCase()} object`, 'Edit mode works on meshes and armatures here.');
      if (o.mode !== 'EDIT') flushSelect(o.data.data);
    }
    if (want === 'POSE' && !(o.data instanceof Armature)) throw new BpyError('TypeError', `Converting py args to operator properties: enum "POSE" not found in ('OBJECT', 'EDIT'): the active object, ${o.name}, is no armature`);
    setMode(s.blend, o, want);
    return FINISHED;
  },
  'object.parent_set': (s, a) => {
    const type = a.enum('type', ['OBJECT', 'ARMATURE', 'ARMATURE_NAME', 'ARMATURE_AUTO', 'ARMATURE_ENVELOPE', 'BONE', 'BONE_RELATIVE', 'CURVE', 'FOLLOW', 'PATH_CONST', 'LATTICE', 'VERTEX', 'VERTEX_TRI'], 'OBJECT', ['OBJECT', 'ARMATURE', 'ARMATURE_NAME', 'ARMATURE_AUTO', 'BONE']);
    a.onlyDefault('xmirror', false, 'Leave xmirror out.');
    const keep = a.bool('keep_transform', false);
    const parent = s.blend.viewLayer.active;
    if (!parent) throw new BpyError('RuntimeError', 'Operator bpy.ops.object.parent_set.poll() failed, context is incorrect');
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
  'object.armature_add': (s, a) => {
    const armature = s.blend.newArmature('Armature');
    const bone = newBone((armature.active = ++armature.last), 'Bone');
    bone.tail = [0, 0, f32(a.num('radius', 1, 0))];
    armature.bones = [bone];
    return addObject(s, 'Armature', armature, a);
  },
  ...Object.fromEntries(
    Object.entries(editOps).map(([name, run]): [string, OpFn] => [
      `mesh.${name}`,
      (s, a) => {
        const o = s.blend.viewLayer.active;
        if (s.blend.mode !== 'EDIT' || !(o?.data instanceof Mesh)) throw new BpyError('RuntimeError', `Operator bpy.ops.mesh.${name}.poll() failed, context is incorrect`);
        const args: Record<string, string | number | boolean> = {};
        if (name === 'select_all') args.action = a.enum('action', ['TOGGLE', 'SELECT', 'DESELECT', 'INVERT'], 'TOGGLE');
        if (name === 'delete') args.type = a.enum('type', ['VERT', 'EDGE', 'FACE', 'EDGE_FACE', 'ONLY_FACE'], 'VERT');
        if (name === 'remove_doubles') {
          args.threshold = a.num('threshold', 0.0001);
          a.bool('use_unselected', false);
          a.bool('use_sharp_edge_from_normals', false);
        }
        if (name === 'subdivide') {
          args.number_cuts = a.int('number_cuts', 1, 1, 100);
          for (const k of ['smoothness', 'fractal']) a.onlyDefault(k, 0, 'Leave it out, and move the vertices afterwards.');
          a.onlyDefault('ngon', true, 'Leave it out.');
          a.enum('quadcorner', ['INNERVERT', 'PATH', 'STRAIGHT_CUT', 'FAN'], 'STRAIGHT_CUT', ['STRAIGHT_CUT']);
          for (const k of ['fractal_along_normal', 'seed']) a.any(k);
        }
        const r = run(o.data.data, args);
        if (r.info) s.messages.push(r.info);
        return [r.result];
      }
    ])
  ),
  // Our own unwrap, not Blender's: the islands and their layout differ from what Blender gives
  'uv.smart_project': (s, a) => {
    const o = s.blend.viewLayer.active;
    if (s.blend.mode !== 'EDIT' || !(o?.data instanceof Mesh)) throw new BpyError('RuntimeError', 'Operator bpy.ops.uv.smart_project.poll() failed, context is incorrect');
    const angleLimit = a.num('angle_limit', (66 * Math.PI) / 180, 0, Math.PI / 2);
    a.enum('margin_method', ['SCALED', 'ADD', 'FRACTION'], 'SCALED');
    a.enum('rotate_method', ['AXIS_ALIGNED', 'AXIS_ALIGNED_X', 'AXIS_ALIGNED_Y'], 'AXIS_ALIGNED_Y');
    const margin = a.num('island_margin', 0, 0, 1);
    a.num('area_weight', 0, 0, 1);
    a.bool('correct_aspect', true);
    a.bool('scale_to_bounds', false);
    smartProject(o.data.data, { angleLimit, margin });
    return FINISHED;
  },
  'object.camera_add': (s, a) => {
    a.bool('enter_editmode', false);
    const cam = s.blend.newCamera('Camera');
    return addObject(s, 'Camera', cam, a);
  },
  'object.light_add': (s, a) => {
    const type = a.enum('type', ['POINT', 'SUN', 'SPOT', 'AREA'], 'POINT');
    const size = f32(a.num('radius', 1));
    const l = s.blend.newLight(type.charAt(0) + type.slice(1).toLowerCase(), type);
    if (type === 'AREA') Object.assign(l, { size, sizeY: size });
    if (type === 'SUN') l.energy = 1;
    return addObject(s, type.charAt(0) + type.slice(1).toLowerCase(), l, a);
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
  'mesh.primitive_cube_add': (s, a) => primitive(s, a, 'Cube', (bm, m) => createCube(bm, m, a.num('size', 2, 0), a.bool('calc_uvs', true))),
  'mesh.primitive_plane_add': (s, a) => primitive(s, a, 'Plane', (bm, m) => createGrid(bm, m, 1, 1, a.num('size', 2, 0) / 2, a.bool('calc_uvs', true))),
  'mesh.primitive_grid_add': (s, a) => primitive(s, a, 'Grid', (bm, m) => createGrid(bm, m, a.int('x_subdivisions', 10, 1) , a.int('y_subdivisions', 10, 1), a.num('size', 2, 0) / 2, a.bool('calc_uvs', true))),
  'mesh.primitive_circle_add': (s, a) => primitive(s, a, 'Circle', (bm, m) => createCircle(bm, m, a.int('vertices', 32, 3), a.num('radius', 1, 0), a.enum('fill_type', ['NOTHING', 'NGON', 'TRIFAN'], 'NOTHING'), a.bool('calc_uvs', true))),
  'mesh.primitive_cylinder_add': (s, a) =>
    primitive(s, a, 'Cylinder', (bm, m) => {
      const r = a.num('radius', 1, 0);
      return createCone(bm, m, a.int('vertices', 32, 3), r, r, a.num('depth', 2, 0), a.enum<Fill>('end_fill_type', ['NOTHING', 'NGON', 'TRIFAN'], 'NGON'), a.bool('calc_uvs', true));
    }),
  'mesh.primitive_cone_add': (s, a) =>
    primitive(s, a, 'Cone', (bm, m) => createCone(bm, m, a.int('vertices', 32, 3), a.num('radius1', 1, 0), a.num('radius2', 0, 0), a.num('depth', 2, 0), a.enum<Fill>('end_fill_type', ['NOTHING', 'NGON', 'TRIFAN'], 'NGON'), a.bool('calc_uvs', true))),
  'mesh.primitive_uv_sphere_add': (s, a) => primitive(s, a, 'Sphere', (bm, m) => createUvSphere(bm, m, a.int('segments', 32, 3), a.int('ring_count', 16, 3), a.num('radius', 1, 0), a.bool('calc_uvs', true))),
  'mesh.primitive_ico_sphere_add': (s, a) =>
    primitive(s, a, 'Icosphere', (bm, m) => {
      const calcUvs = a.bool('calc_uvs', true);
      return createIcosphere(bm, m, a.int('subdivisions', 2, 1, 10), a.num('radius', 1, 0), calcUvs);
    }),
  'mesh.primitive_torus_add': (s, a) => {
    const majorSeg = a.int('major_segments', 48, 3);
    const minorSeg = a.int('minor_segments', 12, 3);
    const mode = a.enum('mode', ['MAJOR_MINOR', 'EXT_INT'], 'MAJOR_MINOR');
    let major = a.num('major_radius', 1, 0);
    let minor = a.num('minor_radius', 0.25, 0);
    const absMajor = a.num('abso_major_radius', 1.25, 0);
    const absMinor = a.num('abso_minor_radius', 0.75, 0);
    if (mode === 'EXT_INT') {
      const ext = (absMajor - absMinor) * 0.5;
      minor = ext;
      major = absMajor - ext;
    }
    a.bool('generate_uvs', true);
    const me = s.blend.newMesh('Torus');
    me.data = torusMesh(major, minor, majorSeg, minorSeg);
    // Blender names the object after its mesh here, whose name may be a numbered one
    return addObject(s, me.name, me, a);
  },
  'export_scene.gltf': (s, a) => exportOp(s, a),
  'wm.save_mainfile': (s, a) => {
    const path = a.str('filepath', s.mainfile);
    a.bool('check_existing', true);
    a.bool('compress', false);
    a.bool('relative_remap', true);
    if (!path) throw new BpyError('RuntimeError', 'Error: Cannot save: no file was opened; give a filepath');
    saveMain(s, path);
    return FINISHED;
  },
  'wm.open_mainfile': (s, a) => {
    const path = a.str('filepath', '');
    a.bool('load_ui', true);
    a.bool('use_scripts', false);
    a.bool('display_file_selector', true);
    a.any('state');
    const files = filesArg(a);
    if (!path) throw new BpyError('RuntimeError', 'Error: Cannot read file "": No such file or directory');
    if (!files.has(path)) throw new BpyError('RuntimeError', `Error: Cannot read file "${path}": No such file or directory`);
    const { blend, notes } = openMain(path, files);
    s.blend = blend;
    s.mainfile = path;
    s.dirty = false;
    s.messages.push(...notes);
    return FINISHED;
  },
  'import_scene.gltf': (s, a) => {
    const path = a.str('filepath', '');
    a.any('files');
    a.any('directory');
    a.any('filter_glob');
    a.onlyDefault('merge_vertices', false, 'Leave merge_vertices out; bmesh.ops.remove_doubles merges vertices afterwards.');
    for (const k of ['loglevel', 'import_pack_images', 'import_shading', 'bone_heuristic', 'guess_original_bind_pose', 'import_webp_texture', 'import_select_created_objects', 'import_scene_extras', 'import_scene_as_collection', 'import_merge_material_slots', 'disable_bone_shape', 'bone_shape_scale_factor', 'import_unused_materials', 'import_vertex_color', 'import_shading']) a.any(k);
    const lighting = a.enum('export_import_convert_lighting_mode', LIGHTING_MODES, DEFAULT_EXPORT.lighting);
    const files = filesArg(a);
    if (!files.has(path)) throw new BpyError('RuntimeError', `Error: ${path} could not be opened: No such file or directory`);
    const file = readGltf(path, files);
    s.messages.push(...leftOut(file));
    importGltf(s.blend, file, lighting);
    return FINISHED;
  },
  'wm.save_as_mainfile': (s, a) => {
    const path = a.str('filepath', s.mainfile);
    a.bool('check_existing', true);
    a.bool('copy', false);
    a.bool('compress', false);
    a.bool('relative_remap', true);
    if (!path) throw new BpyError('RuntimeError', 'Error: Cannot save: give a filepath');
    saveMain(s, path);
    return FINISHED;
  }
};

/** Adds an object as the primitive operators do: deselects all, links it to the active collection, makes it active and selected */
function addObject(s: Session, name: string, data: ObjectData, args: OpArgs): unknown {
  const b = s.blend;
  const editing = b.mode === 'EDIT' ? b.viewLayer.active : null;
  if (editing?.data instanceof Armature) setMode(b, editing, 'OBJECT');
  else if (editing) throw unsupported('Adding primitives in edit mode', 'Switch to object mode first: bpy.ops.object.mode_set(mode="OBJECT").');
  const o = b.newObject(name, data);
  b.link(b.activeCollection, o);
  for (const x of b.sceneObjects()) b.viewLayer.selected.delete(x);
  b.viewLayer.selected.add(o);
  b.viewLayer.active = o;
  o.location = f32v(args.vec('location', b.cursor));
  o.rotationEuler = f32v(args.vec('rotation', [0, 0, 0]));
  const sc = args.vec('scale', [0, 0, 0]);
  // Blender takes no notice of it for other objects
  if (data instanceof Mesh && (sc[0] || sc[1] || sc[2])) o.scale = f32v(sc);
  args.enum('align', ['WORLD', 'VIEW', 'CURSOR'], 'WORLD', ['WORLD']);
  const edit = args.bool('enter_editmode', false);
  if (edit && data instanceof Armature) setMode(b, o, 'EDIT');
  else if (edit) throw unsupported('enter_editmode=True', 'Edit the mesh with bmesh instead (bmesh.new(), bm.from_mesh(obj.data)).');
  return FINISHED;
}

/** Moves the active object's modifier to the index `to` gives for its own */
function moveModifier(s: Session, a: OpArgs, to: (i: number) => number): unknown {
  const name = a.str('modifier', '');
  a.bool('report', false);
  const o = s.blend.viewLayer.active;
  const i = o ? o.modifiers.findIndex((x) => x.name === name) : -1;
  if (!o || i < 0) return CANCELLED;
  const j = Math.max(0, Math.min(o.modifiers.length - 1, to(i)));
  const [m] = o.modifiers.splice(i, 1);
  if (m) o.modifiers.splice(j, 0, m);
  return FINISHED;
}

/** The primitive operators: the mesh built in a BMesh through the object's own space, then given to a new object */
function primitive(s: Session, a: OpArgs, name: string, build: (bm: BMesh, m: Mat4) => unknown): unknown {
  const bm = new BMesh();
  if (a.bool('calc_uvs', true)) bm.uvLayers.push('UVMap');
  build(bm, identity());
  const me = s.blend.newMesh(name);
  me.data = bm.toMesh();
  me.data.sharpFace = me.data.sharpFace.map(() => true);
  // A new primitive is all selected, as in Blender
  me.data.select = undefined;
  return addObject(s, name, me, a);
}

/** Moves a curve's points; what is one number for all directions (a point's radius, a text's size) takes the mean of the scale */
function scaleCurve(c: Curve, m: Mat4): void {
  const mean = f32(Math.sqrt([0, 1, 2].reduce((sum, i) => sum + at(m, i) ** 2 + at(m, 4 + i) ** 2 + at(m, 8 + i) ** 2, 0) / 3));
  const move = (p: Vec3) => f32v(transformPoint(m, p));
  if (c instanceof TextCurve) c.size = f32(c.size * mean);
  for (const s of c.splines) {
    s.bezierPoints = s.bezierPoints.map((p) => ({ ...p, co: move(p.co), handleLeft: move(p.handleLeft), handleRight: move(p.handleRight), radius: f32(p.radius * mean) }));
    s.points = s.points.map((p) => ({ ...p, co: [...move([p.co[0], p.co[1], p.co[2]]), p.co[3]], radius: f32(p.radius * mean) }));
  }
}

/** Gives a mesh its evaluated data, with the material slots the modifiers gave it */
function bake(me: Mesh, data: MeshData): void {
  if (data.slots) me.materials = data.slots;
  data.slots = undefined;
  me.data = data;
}

/** The files the Python side read for an operator that opens one, by path */
function filesArg(a: OpArgs): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const v = a.take('_files');
  if (isRecord(v)) for (const [k, x] of Object.entries(v)) if (typeof x === 'string') out.set(k, Uint8Array.from(atob(x), (c) => c.charCodeAt(0)));
  return out;
}

// bmesh.ops -------------------------------------------------------------------------------------------------------
type BmOpFn = (s: Session, bm: BMesh, a: OpArgs) => unknown;
const vertsOut = (s: Session, vs: BMVert[]) => ({ verts: vs.map((v) => s.elem(v)) });

const BMESH_OPS: Record<string, BmOpFn> = {
  create_cube: (s, bm, a) => vertsOut(s, createCube(bm, a.matrix('matrix'), a.num('size', 0), a.bool('calc_uvs', false))),
  create_grid: (s, bm, a) => vertsOut(s, createGrid(bm, a.matrix('matrix'), a.int('x_segments', 0), a.int('y_segments', 0), a.num('size', 0), a.bool('calc_uvs', false))),
  create_circle: (s, bm, a) => {
    const capEnds = a.bool('cap_ends', false);
    const capTris = a.bool('cap_tris', false);
    return vertsOut(s, createCircle(bm, a.matrix('matrix'), a.int('segments', 0), a.num('radius', 0), capEnds ? (capTris ? 'TRIFAN' : 'NGON') : 'NOTHING', a.bool('calc_uvs', false)));
  },
  create_cone: (s, bm, a) => {
    const capEnds = a.bool('cap_ends', false);
    const capTris = a.bool('cap_tris', false);
    return vertsOut(s, createCone(bm, a.matrix('matrix'), a.int('segments', 0), a.num('radius1', 0), a.num('radius2', 0), a.num('depth', 0), capEnds ? (capTris ? 'TRIFAN' : 'NGON') : 'NOTHING', a.bool('calc_uvs', false)));
  },
  create_uvsphere: (s, bm, a) => vertsOut(s, createUvSphere(bm, a.matrix('matrix'), a.int('u_segments', 0), a.int('v_segments', 0), a.num('radius', 0), a.bool('calc_uvs', false))),
  create_icosphere: (s, bm, a) => {
    const m = a.matrix('matrix');
    return vertsOut(s, createIcosphere(bm, m, a.int('subdivisions', 0), a.num('radius', 0), a.bool('calc_uvs', false)));
  },
  recalc_face_normals: (_s, bm, a) => {
    recalcFaceNormals(bm, a.elems('faces', BMFace));
    return {};
  },
  reverse_faces: (_s, bm, a) => {
    a.bool('flip_multires', false);
    for (const f of a.elems('faces', BMFace)) bm.reverseFace(f);
    return {};
  },
  remove_doubles: (_s, bm, a) => {
    removeDoubles(bm, a.elems('verts', BMVert), a.num('dist', 0));
    return {};
  },
  translate: (_s, bm, a) => {
    const v = a.vec('vec', [0, 0, 0]);
    const space = a.matrix('space');
    a.bool('use_shapekey', false);
    bm.transformVerts(spaced(space, translation(v)), a.elems('verts', BMVert));
    return {};
  },
  scale: (_s, bm, a) => {
    const v = a.vec('vec', [0, 0, 0]);
    const space = a.matrix('space');
    a.bool('use_shapekey', false);
    bm.transformVerts(spaced(space, scaling(v)), a.elems('verts', BMVert));
    return {};
  },
  rotate: (_s, bm, a) => {
    const c = a.vec('cent', [0, 0, 0]);
    const m = a.matrix('matrix');
    const space = a.matrix('space');
    a.bool('use_shapekey', false);
    bm.transformVerts(spaced(space, mul(mul(translation(c), m), translation([-c[0], -c[1], -c[2]]))), a.elems('verts', BMVert));
    return {};
  },
  transform: (_s, bm, a) => {
    const m = a.matrix('matrix');
    const space = a.matrix('space');
    a.bool('use_shapekey', false);
    bm.transformVerts(spaced(space, m), a.elems('verts', BMVert));
    return {};
  },
  bisect_plane: (s, bm, a) => {
    const r = bisectPlane(bm, a.geom('geom'), a.vec('plane_co', [0, 0, 0]), normalize(a.vec('plane_no', [0, 0, 0])), a.num('dist', 0), a.bool('clear_inner', false), a.bool('clear_outer', false));
    a.bool('use_snap_center', false);
    return { geom_cut: r.cut.map((e) => s.elem(e)), geom: r.geom.map((e) => s.elem(e)) };
  },
  delete: (_s, bm, a) => {
    const geom = a.geom('geom');
    const ctx = a.enum<DeleteContext>('context', ['VERTS', 'EDGES', 'FACES_ONLY', 'EDGES_FACES', 'FACES', 'FACES_KEEP_BOUNDARY', 'TAGGED_ONLY'], 'VERTS');
    deleteGeom(bm, geom, ctx);
    return {};
  },
  spin: (s, bm, a) => spin(s, bm, a),
  extrude_face_region: (s, bm, a) => {
    const x = extrudeFaceRegion(bm, a.geom('geom'), a.bool('use_keep_orig', false), a.bool('use_normal_flip', false), a.bool('use_normal_from_adjacent', false));
    a.any('edges_exclude');
    a.bool('use_select_history', false);
    a.bool('skip_input_flip', false);
    return { geom: x.geom.map((e) => s.elem(e)) };
  },
  bevel: (s, bm, a) => {
    const geom = a.geom('geom');
    const offset = a.num('offset', 0);
    a.enum('offset_type', ['OFFSET', 'WIDTH', 'DEPTH', 'PERCENT', 'ABSOLUTE'], 'OFFSET', ['OFFSET']);
    a.enum('profile_type', ['SUPERELLIPSE', 'CUSTOM'], 'SUPERELLIPSE', ['SUPERELLIPSE']);
    const segments = a.int('segments', 1, 1, 1000);
    const profile = a.num('profile', 0, 0, 1);
    a.enum('affect', ['VERTICES', 'EDGES'], 'VERTICES', ['EDGES']);
    a.onlyDefault('material', -1, 'Leave material out.');
    a.onlyDefault('mark_seam', false, 'Leave mark_seam out.');
    a.onlyDefault('mark_sharp', false, 'Leave mark_sharp out.');
    a.onlyDefault('harden_normals', false, 'Leave harden_normals out.');
    a.enum('face_strength_mode', ['NONE', 'NEW', 'AFFECTED', 'ALL'], 'NONE', ['NONE']);
    a.enum('miter_outer', ['SHARP', 'PATCH', 'ARC'], 'SHARP', ['SHARP']);
    a.enum('miter_inner', ['SHARP', 'ARC'], 'SHARP', ['SHARP']);
    a.num('spread', 0.1);
    a.enum('vmesh_method', ['ADJ', 'CUTOFF'], 'ADJ', ['ADJ']);
    a.any('custom_profile');
    const before = bm.toMesh();
    const edges = geom.filter((e): e is BMEdge => e instanceof BMEdge).map((e) => e.index);
    if (!edges.length || offset <= 0) return { faces: [], edges: [], verts: [] };
    const ends = new Set(geom.flatMap((e) => (e instanceof BMEdge ? [e.v1, e.v2] : [])));
    const untouched = bm.verts.size - ends.size;
    const r = bevel(before, edges, offset, segments, { profile: f32(profile) === f32(0.5) ? 0.5 : profile, slide: a.bool('loop_slide', false), clamp: a.bool('clamp_overlap', false) });
    bm.clear();
    bm.fromMesh(r.mesh);
    const faces = r.newFaces.map((i) => bm.faces.all[i]).filter((f): f is BMFace => f !== undefined);
    const verts = bm.verts.all.slice(untouched);
    const edgesOut = [...new Set(faces.flatMap((f) => bm.faceEdges(f)))];
    return { faces: faces.map((f) => s.elem(f)), edges: edgesOut.map((e) => s.elem(e)), verts: verts.map((v) => s.elem(v)) };
  },
  edgeloop_fill: (s, bm, a) => {
    const edges = a.elems('edges', BMEdge);
    const faces = fillLoops(bm, edges, a.int('mat_nr', 0), a.bool('use_smooth', false));
    if (!faces) throw new BpyError('RuntimeError', 'Select two or more edge loops');
    return { faces: faces.map((f) => s.elem(f)) };
  },
  holes_fill: (s, bm, a) => {
    const faces = fillHoles(bm, a.elems('edges', BMEdge), a.int('sides', 0, 0));
    return { faces: faces.map((f) => s.elem(f)) };
  },
  triangulate: (s, bm, a) => {
    const faces = a.elems('faces', BMFace);
    const r = triangulateFaces(bm, faces, a.enum<QuadMethod>('quad_method', ['BEAUTY', 'FIXED', 'ALTERNATE', 'SHORT_EDGE', 'LONG_EDGE'], 'BEAUTY'), a.enum<NgonMethod>('ngon_method', ['BEAUTY', 'EAR_CLIP'], 'BEAUTY'));
    return { edges: r.edges.map((e) => s.elem(e)), faces: r.faces.map((f) => s.elem(f)) };
  },
  convex_hull: (s, bm, a) => {
    const input = a.geom('input');
    a.onlyDefault('use_existing_faces', false, 'Leave it out; bmesh.ops.delete removes the old faces.');
    const r = convexHull(bm, input);
    const out = (es: BMElem[]) => es.map((e) => s.elem(e));
    return { geom: out(r.geom), geom_interior: out(r.interior), geom_unused: out(r.unused), geom_holes: [] };
  },
  subdivide_edges: (s, bm, a) => {
    const edges = a.elems('edges', BMEdge);
    const plain = 'Leave it out; it is not supported here.';
    for (const k of ['smooth', 'fractal', 'along_normal']) a.onlyDefault(k, 0, plain);
    for (const k of ['use_single_edge', 'use_only_quads', 'use_sphere', 'use_smooth_even']) a.onlyDefault(k, false, plain);
    a.enum('quad_corner_type', ['STRAIGHT_CUT', 'INNER_VERT', 'PATH', 'FAN'], 'STRAIGHT_CUT', ['STRAIGHT_CUT']);
    for (const k of ['smooth_falloff', 'seed']) a.any(k);
    for (const k of ['custom_patterns', 'edge_percents']) a.onlyDefault(k, {}, plain);
    const r = subdivideEdges(bm, edges, a.int('cuts', 0), a.bool('use_grid_fill', false));
    const out = (es: BMElem[]) => es.map((e) => s.elem(e));
    return { geom_inner: out(r.inner), geom_split: out(r.split), geom: out(r.geom) };
  },
  duplicate: (s, bm, a) => {
    const d = duplicate(bm, a.geom('geom'));
    a.any('dest');
    a.bool('use_select_history', false);
    a.bool('use_edge_flip_from_face', true);
    return { geom: [...d.verts.values(), ...d.edges.values(), ...d.faces.values()].map((e) => s.elem(e)) };
  }
};

/** A transform done in a space: space⁻¹ · m · space, as bmesh.ops apply their space argument */
function spaced(space: Mat4, m: Mat4): Mat4 {
  return mul(mul(invert(space), m), space);
}
