// The boundary the Python facade calls: one call per operation, its arguments and result as JSON. Python holds
// references to what lives here; reading or writing a property, calling a method or an operator is one call. What each
// type has is in structs/, the operators are in operators/. Everything not there fails with the error Blender would
// give for a name it lacks, or with "not supported" for a name Blender has and this does not
import { animator } from './animation';
import { clock } from './clock';
import { BMEdge, BMesh, BMFace, BMVert, type BMElem } from './bmesh';
import { runUtil } from './bmesh-utils';
import type { MakeArray, SharedArray } from './columns';
import { doing } from './doing';
import { at } from './math';
import { edgeKey, type MeshData } from './mesh';
import type { BlendPart } from './blend/index';
import { objectsInMode, settleEdits } from './mode';
import { givePictures, picturesBeside, type OpenBlend } from './operators/blend-file';
import { filesOf } from './operators/file';
import { runBmeshOp, runOperator } from './operators/index';
import { triangulate } from './polyfill';
import { Loans, type Forget, type Lending } from './loans';
import { Quick } from './quick';
import { isBlenderType, isFloat, missing, missingOp } from './rna';
import { sceneSummary } from './roundtrip';
import { Armature, BpyError, ID, ID_TYPES, isIdKind, Mesh, NODE_TYPES, Obj, unsupported, type Blend } from './scene';
import { factorySettings } from './startup';
import { makeBvh } from './structs/bvhtree';
import { driven } from './drivers';
import { rna } from './reach';
import { ANYWHERE } from './structs/animation';
import { STRUCTS } from './structs/index';
import { meshColumn } from './structs/mesh';
import { reachFrom, rootOf } from './structs/reach';
import { Place, type List, type Prop, type Struct } from './structs/struct';
import { settleConstraints } from './stands';
import { TriTree } from './tri-tree';
import { ASSIGN, decimal, isRecord, pointer, refOf, str, type Ref } from './values';

/** Methods scripts look at the result with, which change nothing a file holds */
const READS = new Set(['evaluated_get', 'Object.to_mesh', 'to_mesh_clear', 'ray_cast', 'find_nearest', 'select_get', 'hide_get', 'visible_get', 'calc_loop_triangles', 'evaluate', 'range']);

const WORKED_OUT = {
  faceNormals: (me: MeshData): number[][] => me.faceNormals(),
  vertexNormals: (me: MeshData): number[][] => me.vertexNormals(),
  cornerNormals: (me: MeshData): number[][] => me.cornerNormals(),
  /** The corners at each vertex: a face and which of its corners, two numbers for each */
  vertexCorners: (me: MeshData): number[][] => me.vertexCorners(),
  /** The triangles the faces are drawn as: the face, then three corners of the mesh */
  triangles: (me: MeshData): number[][] =>
    Array.from({ length: me.faceCount }, (_, f) => {
      const corners = triangulate(me, f);
      return Array.from({ length: corners.length / 3 }, (_x, t) => [f, ...corners.slice(t * 3, t * 3 + 3)]);
    }).flat(),
  /** The edge from each corner to the next */
  cornerEdges: (me: MeshData): number[][] => {
    const edges = new Map(Array.from({ length: me.edges.length / 2 }, (_, e) => [edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1)), e]));
    return Array.from({ length: me.faceCount }, (_, f) => me.faceVerts(f).map((v, i, vs) => [edges.get(edgeKey(v, at(vs, (i + 1) % vs.length))) ?? -1])).flat();
  }
};

interface OutFile {
  path: string;
  bytes: Uint8Array;
}
const megabytes = (n: number): string => `${(n / 1024 / 1024).toFixed(1).replace(/\.0$/, '')} MB`;

export class Session {
  blend: Blend = factorySettings(false);
  /** Files made by export_scene.gltf and save_mainfile, for Python to put in their places */
  private made: OutFile[] = [];
  /** Those Python is writing now */
  private taken: OutFile[] = [];
  /** The file the session was opened from (save_mainfile writes it) */
  mainfile = '';
  dirty = false;
  /** The files export_scene.gltf wrote since the last change: what they hold is not lost */
  exported: string[] = [];
  /** Lines for the script's output: what an operator could not do in full (Blender prints these as warnings) */
  messages: string[] = [];
  /** What evaluated_depsgraph_get gives: one for the session */
  readonly depsgraph = { depsgraph: true };
  /** What a script sets of bpy.context.preferences: nothing here reads it, as Blender without its window does not */
  readonly preferences = { interpolation: 'BEZIER' };
  /** Every file written in this session, by its path, and its size */
  private wrote = new Map<string, number>();
  /** The most bytes the files a session writes may hold together */
  private readonly writeMax: number;
  private handles = new Map<number, object>();
  private handleOf = new WeakMap<object, number>();
  private last = 0;

  private loans: Loans | undefined;

  /** What reads and writes .blend files, when the run names one; and the one that is open */
  readonly blendPart: BlendPart | undefined;
  openBlend: OpenBlend | undefined;

  constructor(writeMax = Infinity, blendPart?: BlendPart) {
    this.writeMax = writeMax;
    this.blendPart = blendPart;
    clock.frame = () => this.blend.scene.frameCurrent + this.blend.scene.subframe;
    rna.reach = (o, path) => {
      const root = rootOf(this, o);
      const of = root && reachFrom(this, root, path);
      if (!of) return undefined;
      const set = (i: number, v: number) => {
        try {
          of.set(i, v);
        } catch (e) {
          // A value this bpy does not take leaves the last, and is told once
          if (!(e instanceof BpyError)) throw e;
          this.tellOnce(`Warning: ${path} of ${o.name} does not move: ${e.message}`);
        }
      };
      return { ...of, set };
    };
  }

  private readonly told = new Set<string>();
  /** For what comes up again at each frame */
  tellOnce = (message: string): void => {
    if (this.told.has(message)) return;
    this.told.add(message);
    this.messages.push(message);
  };

  // References -------------------------------------------------------------------------------------------------
  ref(o: object, t: string, i?: number, j?: number): { $r: Ref } {
    let h = this.handleOf.get(o);
    if (h === undefined) {
      h = ++this.last;
      this.handles.set(h, o);
      this.handleOf.set(o, h);
    }
    const r: Ref = { h, t };
    if (i !== undefined) r.i = i;
    if (j !== undefined) r.j = j;
    return { $r: r };
  }
  id(v: ID | null): { $r: Ref } | null {
    return v ? this.ref(v, ID_TYPES[v.kind]) : null;
  }
  elem(e: BMElem): { $r: Ref } {
    return this.ref(e, e instanceof BMVert ? 'BMVert' : e instanceof BMEdge ? 'BMEdge' : 'BMFace');
  }
  private resolve(r: Ref): object {
    const o = this.handles.get(r.h);
    if (!o || (o instanceof ID && o.removed)) throw new BpyError('ReferenceError', `StructRNA of type ${r.t} has been removed`);
    if ((o instanceof BMVert || o instanceof BMEdge || o instanceof BMFace) && !o.alive) throw new BpyError('ReferenceError', `BMesh data of type ${r.t} has been removed`);
    if (o instanceof BMesh) o.check();
    return o;
  }
  /** A value from Python: a reference becomes what it names */
  arg(v: unknown): unknown {
    if (Array.isArray(v)) return v.map((x) => this.arg(x));
    const r = refOf(v);
    return r ? this.resolve(r) : v;
  }

  // The entry -------------------------------------------------------------------------------------------------
  call(name: string, payload: string): string {
    try {
      this.notice();
      const p: unknown = JSON.parse(payload);
      return JSON.stringify({ ok: this.dispatch(name, Array.isArray(p) ? p : []) ?? null });
    } catch (e) {
      if (e instanceof BpyError) return JSON.stringify({ err: [e.pyType, e.message] });
      return JSON.stringify({ err: ['RuntimeError', `bpy internal error in ${name}: ${e instanceof Error ? e.message : String(e)}`] });
    } finally {
      this.loans?.settle();
    }
  }

  /** Has files written that belong together, the one that names the others first; none when they would hold too much */
  write(files: OutFile[]): void {
    const all = new Map([...this.wrote, ...files.map((f) => [f.path, f.bytes.length] as const)]);
    if ([...all.values()].reduce((sum, n) => sum + n, 0) > this.writeMax) {
      const each = files.map((f) => `${f.path.slice(f.path.lastIndexOf('/') + 1)} ${megabytes(f.bytes.length)}`).join(', ');
      const others = [...all].filter(([p]) => files.every((f) => f.path !== p));
      const before = others.length ? `, with ${megabytes(others.reduce((sum, [, n]) => sum + n, 0))} written before` : '';
      throw new BpyError('RuntimeError', `Error: Cannot write "${files[0]?.path ?? ''}": ${each}${before}; the files one command line writes may hold ${megabytes(this.writeMax)} together. Nothing was written. Make the scene lighter: fewer faces (Decimate, fewer Subdivision levels, a larger voxel size), one mesh shared by the objects that look alike, smaller images.`);
    }
    this.made = files;
  }
  /** The files the last operator made, for Python to write */
  takeFiles(): OutFile[] {
    this.taken = this.made;
    this.made = [];
    return this.taken;
  }
  /** Told whether Python has written them */
  settleFiles(written: boolean): void {
    if (written) for (const f of this.taken) this.wrote.set(f.path, f.bytes.length);
    else this.touch();
    this.taken = [];
  }

  /** The short way in, for what is done element by element: the arrays it shares with Python are given anew with its runtime */
  quick(floats: SharedArray<Float32Array>, ints: SharedArray<Int32Array>): Quick {
    return new Quick(this, floats, ints);
  }
  /** What the columns of meshes are lent to Python by, given anew in the same way */
  lending(wrote: SharedArray<Int32Array>, make: MakeArray & { copy(): MakeArray }, forget: Forget & { copy(): Forget }): Lending {
    const loans = new Loans(wrote.copy(), make.copy(), forget.copy());
    this.loans = loans;
    const mesh = (h: number): Mesh | undefined => {
      const o = this.handles.get(h);
      return o instanceof Mesh && !o.removed ? o : undefined;
    };
    return {
      lend: (h, name, layer) => {
        const o = mesh(h);
        return o && loans.lend(o, name, h, layer);
      },
      give: (h, kind, attr) => {
        this.notice();
        const o = mesh(h);
        const row = o && meshColumn(o.data, kind, attr, this);
        return row?.length ? loans.give(row) : undefined;
      }
    };
  }

  private dispatch(name: string, [a0, a1, a2, a3]: unknown[]): unknown {
    switch (name) {
      case 'get':
        return this.get(refArg(a0), str(a1, 'name'));
      case 'set':
        return this.set(refArg(a0), str(a1, 'name'), a2, a3 === true);
      case 'call':
        return this.method(refArg(a0), str(a1, 'name'), Array.isArray(a2) ? a2 : [], isRecord(a3) ? a3 : {});
      case 'coll':
        return this.collection(refArg(a0), str(a1, 'name'), str(a2, 'op'), Array.isArray(a3) ? a3 : []);
      case 'coll_has':
        this.listOp(refArg(a0), str(a1, 'name'), str(a2, 'op'));
        return null;
      case 'op':
        // Opening another file does not need this one's objects in place
        if (!str(a0, 'op').startsWith('wm.')) this.update();
        return doing(`bpy.ops.${str(a0, 'op')}()`, () => runOperator(this, str(a0, 'op'), isRecord(a1) ? a1 : {}));
      case 'bmesh_new':
        return this.ref(new BMesh(), 'BMesh');
      // The mesh of edit mode, which update_edit_mesh takes too
      case 'bmesh_edit': {
        const me = pointer(this.arg(a0), Mesh, 'Mesh', `${str(a1, 'name')}(): argument 1`);
        if (!me?.edit) throw new BpyError('ValueError', 'The mesh must be in editmode');
        if (a2 === true) me.edit.normalUpdate();
        return this.ref(me.edit, 'BMesh');
      }
      case 'bmesh_op':
        return doing(`bmesh.ops.${str(a0, 'op')}()`, () => runBmeshOp(this, str(a0, 'op'), isRecord(a1) ? a1 : {}));
      case 'bmesh_util':
        return runUtil(str(a0, 'name'), Array.isArray(a1) ? a1.map((x) => this.arg(x)) : []).map((x) => ('corner' in x ? this.ref(x.face, 'BMLoop', x.corner) : this.elem(x)));
      case 'bvh_new':
        return this.ref(makeBvh(this.arg(a0), a1), 'BVHTree').$r.h;
      case 'bvh_drop':
        this.handles.delete(Number(a0));
        return null;
      case 'context':
        return this.context(str(a0, 'name'));
      case 'context_set':
        return this.contextSet(str(a0, 'name'), a1);
      case 'data': {
        const kind = str(a0, 'kind');
        if (!isIdKind(kind) && kind !== 'shape_keys') throw missing('BlendData', kind, Object.keys(ID_TYPES));
        return { $r: { h: 0, t: 'BlendData' }, kind };
      }
      case 'missing':
        throw missing(str(a0, 'type'), str(a1, 'name'), Array.isArray(a2) ? a2.map(String) : []);
      case 'node_type':
        return NODE_TYPES[str(a0, 'name')]?.props;
      case 'missing_type': {
        const type = str(a0, 'name');
        throw isBlenderType(type) ? unsupported(`bpy.types.${type}`, 'Nothing here is of this type.') : new BpyError('AttributeError', `module 'bpy.types' has no attribute '${type}'`);
      }
      // The pictures beside a .blend just opened: their names, then those that were there
      case 'pictures':
        return a0 === undefined || a0 === null ? picturesBeside(this) : givePictures(this, filesOf(a0));
      case 'exported':
        return this.exported;
      case 'scene_summary':
        return sceneSummary(this, [...this.wrote.keys()]);
      case 'take_messages': {
        if (this.blend.lost) this.tellOnce(this.blend.lost);
        const messages = this.messages;
        this.messages = [];
        return messages;
      }
      default:
        throw new BpyError('RuntimeError', `bpy internal error: unknown call ${name}`);
    }
  }

  get(ref: Ref, name: string): unknown {
    // What one asks of a mesh that may be freed
    const held = name === 'is_valid' ? this.handles.get(ref.h) : undefined;
    if (held instanceof BMesh) return !held.freed;
    const target = this.resolve(ref);
    const prop = this.prop(ref, target, name);
    const v = prop.get(target, this.place(ref, target, name));
    return typeof v === 'number' && isFloat(ref.t, name) ? decimal(v) : v;
  }
  set(ref: Ref, name: string, v: unknown, float: boolean): void {
    const target = this.resolve(ref);
    const prop = this.prop(ref, target, name);
    if (!prop.set) throw new BpyError('AttributeError', `bpy_struct: attribute "${name}" from "${this.type(ref, target)}" is read-only`);
    prop.set(target, this.arg(v), Object.assign(this.place(ref, target, name), { float, raw: v }));
    if (!ofBmesh(target)) this.touch(prop.moves === true);
  }
  /** For a data path: a property where a reference leads, if there is one */
  found(ref: Ref, name: string): { prop: Prop<unknown>; target: object; place: Place; type: string } | undefined {
    const target = this.resolve(ref);
    const { props, other } = this.struct(ref);
    const prop = props?.[name] ?? other?.(target, name);
    return prop && { prop, target, place: this.place(ref, target, name), type: this.type(ref, target) };
  }
  hasList = (ref: Ref, name: string): boolean => this.struct(ref).lists?.[name] !== undefined;
  typeOf = (ref: Ref): string => this.type(ref, this.resolve(ref));
  method(ref: Ref, name: string, args: unknown[], kw: Record<string, unknown>): unknown {
    const target = this.resolve(ref);
    const run = this.struct(ref).methods?.[name] ?? ANYWHERE[name];
    if (!run) throw this.missing(ref, target, name);
    const out = run(target, args.map((a) => this.arg(a)), Object.fromEntries(Object.entries(kw).map(([k, v]) => [k, this.arg(v)])), Object.assign(this.place(ref, target, name), { raw: args[0] ?? Object.values(kw)[0] }));
    if (ofBmesh(target) ? name === 'to_mesh' : !READS.has(name) && !READS.has(`${ref.t}.${name}`)) this.touch();
    return out;
  }
  private prop(ref: Ref, target: unknown, name: string): Prop<unknown> {
    const { props, other } = this.struct(ref);
    const prop = props?.[name] ?? other?.(target, name);
    if (!prop) throw this.missing(ref, target, name);
    return prop;
  }
  /** The error for a name the type has not here, which may have others */
  private missing(ref: Ref, target: unknown, name: string): BpyError {
    const { props = {}, methods = {}, lists = {} } = this.struct(ref);
    return missing(this.type(ref, target), name, [...Object.keys(props), ...Object.keys(methods).filter((k) => !k.startsWith('prop_') && !k.startsWith('seq_')), ...Object.keys(lists)]);
  }
  private struct(ref: Ref): Struct<unknown> {
    return STRUCTS[ref.t] ?? {};
  }
  /** Blender's name for the type a reference shows as */
  private type(ref: Ref, target: unknown): string {
    return this.struct(ref).type?.(target, ref) ?? ref.t;
  }
  private place(ref: Ref, target: unknown, name: string): Place {
    return new Place(this, ref, name, this.type(ref, target));
  }

  private collection(ref: Ref, name: string, op: string, raw: unknown[]): unknown {
    const list = this.list(ref, name);
    const a = raw.map((x) => this.arg(x));
    const every = Array.from({ length: op === 'all' || op === 'keys' || op === 'find' ? list.size : 0 }, (_, i) => i);
    switch (op) {
      case 'len':
        return list.size;
      case 'all':
        return every.map((i) => list.item(i));
      case 'keys':
        return every.map((i) => list.key?.(i) ?? '');
      case 'item': {
        const k = a[0];
        if (typeof k === 'number') {
          const i = k < 0 ? list.size + k : k;
          if (!Number.isInteger(i) || i < 0 || i >= list.size) throw new BpyError('IndexError', `bpy_prop_collection[index]: index ${k} out of range, size ${list.size}`);
          return list.item(i);
        }
        const i = find(list, str(k, 'key'));
        if (i < 0) throw new BpyError('KeyError', `bpy_prop_collection[key]: key "${String(k)}" not found`);
        return list.item(i);
      }
      case 'get': {
        const i = find(list, str(a[0], 'key'));
        return i < 0 ? raw[1] : list.item(i);
      }
      case 'find':
        return every.map((i) => list.key?.(i)).indexOf(str(a[0], 'key'));
      case 'contains':
        // A name and the library it is linked from: only bpy.data has such keys, and nothing here is linked
        if (Array.isArray(a[0])) {
          if (ref.t !== 'BlendData') throw new BpyError('KeyError', `(id, lib) in bpy_prop_collection: is only valid for bpy.data collections, not ${this.type(ref, this.owner(ref))}`);
          return a[0][1] === null && find(list, str(a[0][0], 'key')) >= 0;
        }
        if (!list.key) throw new BpyError('TypeError', `bpy_prop_collection.__contains__: ${this.type(ref, this.owner(ref))}.${name} does not support string lookups`);
        return find(list, str(a[0], 'key')) >= 0;
      default: {
        const run = this.listOp(ref, name, op, list);
        this.touch();
        const v = run(a, raw);
        return op === 'foreach_get' && isFloat(ref.t, String(a[0])) ? decimal(v) : v;
      }
    }
  }
  private listOp(ref: Ref, name: string, op: string, { ops = {} } = this.list(ref, name)): NonNullable<List['ops']>[string] {
    const run = ops[op];
    if (!run) throw missingOp(ref.t, name, op, Object.keys(ops));
    return run;
  }
  /** What a collection is of: nothing for one of bpy.data */
  private owner(ref: Ref): object | null {
    return ref.t === 'BlendData' ? null : this.resolve(ref);
  }
  list(ref: Ref, name: string): List {
    const make = this.struct(ref).lists?.[name];
    const target = this.owner(ref);
    const list = make?.(target, this.place(ref, target, name));
    if (!list) throw this.missing(ref, target, name);
    return list;
  }

  /** Puts the animated objects where they are at the current frame, when that may have changed (Blender's view_layer.update) */
  update(): void {
    const { blend } = this;
    const { scene } = blend;
    if (blend.stale) animator(blend, this.tellOnce)(scene.frameCurrent + scene.subframe);
    else driven(blend, this.tellOnce)(scene.frameCurrent + scene.subframe);
    blend.stale = false;
    settleConstraints(blend.objects);
  }

  /** What a script reads of a mesh one by one and is worked out for the whole: kept until something may have changed */
  private worked = new Map<keyof typeof WORKED_OUT, { of: MeshData; list: number[][] }>();
  workedOut(me: MeshData, kind: keyof typeof WORKED_OUT): number[][] {
    let kept = this.worked.get(kind);
    if (kept?.of !== me) {
      kept = { of: me, list: WORKED_OUT[kind](me) };
      this.worked.set(kind, kept);
    }
    return kept.list;
  }
  /** A vertex's normal: worked out alone in a mesh whose vertices are moved between the readings */
  vertexNormal(me: MeshData, v: number): number[] | undefined {
    const corners = this.worked.get('vertexCorners');
    return corners?.of === me && !me.hasCustomNormals ? me.vertexNormal(v, corners.list[v]) : this.workedOut(me, 'vertexNormals')[v];
  }
  /** The mesh an object shows, as triangles to cast rays at: kept in the same way */
  private rays: { of: Obj; tree: TriTree | undefined } | undefined;
  raysAt(o: Obj, mesh: () => MeshData | undefined): TriTree | undefined {
    if (this.rays?.of !== o) {
      const me = mesh();
      this.rays = { of: o, tree: me && new TriTree(me) };
    }
    return this.rays.tree;
  }
  /** The data may have changed: the file is not saved, and what was worked out from it no longer holds. moves: only the places of vertices */
  touch(moves = false): void {
    this.dirty = true;
    this.exported = [];
    const corners = this.worked.get('vertexCorners');
    const read = corners ?? this.worked.get('vertexNormals');
    this.worked.clear();
    if (moves && read) this.worked.set('vertexCorners', corners ?? { of: read.of, list: read.of.vertexCorners() });
    this.rays = undefined;
  }
  /** Python has written to columns it has: what a call after it finds has changed since the one before */
  notice(): void {
    const written = this.loans?.written() ?? 'nothing';
    if (written !== 'nothing') this.touch(written === 'places');
  }

  // Context ---------------------------------------------------------------------------------------------------
  private context(name: string): unknown {
    const b = this.blend;
    switch (name) {
      case 'filepath':
        return this.mainfile;
      case 'is_dirty':
        return this.dirty;
      case 'is_saved':
        return this.mainfile !== '';
      case 'active':
      case 'active_object':
      case 'object':
        return this.id(b.viewLayer.active);
      case 'selected_objects':
        return b.selectedObjects().map((o) => this.id(o));
      case 'visible_objects':
        return b.visibleObjects().map((o) => this.id(o));
      case 'scene':
        return this.id(b.scene);
      case 'collection':
        return this.id(b.activeCollection);
      case 'layer_collection':
        return this.ref(b.activeCollection, 'LayerCollection');
      case 'view_layer':
        return this.ref(b.viewLayer, 'ViewLayer');
      case 'tool_settings':
        return this.ref(b.scene, 'ToolSettings');
      case 'preferences':
        return this.ref(this.preferences, 'Preferences');
      case 'mode':
        return b.mode === 'EDIT' ? (b.viewLayer.active?.data instanceof Armature ? 'EDIT_ARMATURE' : 'EDIT_MESH') : b.mode;
      case 'edit_object':
        return b.mode === 'EDIT' ? this.id(b.viewLayer.active) : null;
      case 'objects_in_mode':
        return objectsInMode(b).map((o) => this.id(o));
      case 'pose_object':
        return b.mode === 'POSE' ? this.id(b.viewLayer.active) : null;
      case 'active_bone':
      case 'active_pose_bone': {
        const o = b.viewLayer.active;
        const a = o?.data instanceof Armature && b.mode !== 'OBJECT' ? o.data : undefined;
        if (!o || !(a?.editBones ?? a?.bones)?.some((x) => x.id === a?.active)) return null;
        if (name === 'active_bone') return this.ref(a ?? o, b.mode === 'EDIT' ? 'EditBone' : 'Bone', a?.active);
        return b.mode === 'POSE' ? this.ref(o, 'PoseBone', a?.active) : null;
      }
      case 'selected_pose_bones':
        return b.mode === 'POSE' ? objectsInMode(b).flatMap((o) => o.pose.filter((p) => p.select).map((p) => this.ref(o, 'PoseBone', p.bone))) : null;
      case 'depsgraph':
        // It shows what is edited as it is now
        settleEdits(b);
        this.update();
        return this.ref(this.depsgraph, 'Depsgraph');
      default:
        throw missing('Context', name);
    }
  }
  private contextSet(name: string, v: unknown): void {
    if (name !== 'active') throw new BpyError('AttributeError', `bpy_struct: attribute "${name}" from "Context" is read-only`);
    const o = pointer(this.arg(v), Obj, 'Object', `${ASSIGN} LayerObjects.active`);
    if (o && !this.blend.inViewLayer(o)) throw new BpyError('ValueError', `ViewLayer: object "${o.name}" not found in view layer`);
    this.blend.viewLayer.active = o;
  }
}

/** What is edited in a bmesh changes no mesh until it is written to one */
const ofBmesh = (o: object): boolean => o instanceof BMVert || o instanceof BMFace || o instanceof BMEdge || o instanceof BMesh;

/** By name, else by identifier (a node socket's) */
function find(list: List, key: string): number {
  for (const name of [list.key, list.alias]) for (let i = 0; name && i < list.size; i++) if (name(i) === key && (list.on?.(i) ?? true)) return i;
  return -1;
}

/** The reference a call is about, which comes bare */
function refArg(v: unknown): Ref {
  const r = refOf({ $r: v });
  if (!r) throw new BpyError('TypeError', 'expected a bpy struct');
  return r;
}
