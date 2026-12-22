// The boundary the Python facade calls: one call per operation, its arguments and result as JSON. Python holds
// references to what lives here; reading or writing a property, calling a method or an operator is one call. What each
// type has is in structs.ts, the operators in operators.ts. Everything not there fails with the error Blender would
// give for a name it lacks, or with "not supported" for a name Blender has and this does not
import { BMEdge, BMesh, BMFace, BMVert, type BMElem } from './bmesh';
import type { MeshData } from './mesh';
import { runBmeshOp, runOperator } from './operators';
import { missing } from './rna';
import { sceneSummary } from './roundtrip';
import { BpyError, ID, ID_TYPES, isIdKind, Obj, type Blend } from './scene';
import { factorySettings } from './startup';
import { structs, type List, type Struct } from './structs';
import { isRecord, refOf, str, type Ref } from './values';

/** A vector, matrix or array property: Python writes it back through its owner when it changes */
interface MathValue {
  $m: 'Vector' | 'Euler' | 'Color' | 'Quaternion' | 'Matrix' | 'Array';
  /** An Array may hold booleans, as a bool array setting does */
  v: number[] | number[][] | boolean[];
  o?: [Ref, string];
  order?: string;
}

export class Session {
  blend: Blend = factorySettings(false);
  /** Files written by export_scene.gltf and save_mainfile, for the host to put where they go */
  written: { path: string; bytes: Uint8Array }[] = [];
  /** The file the session was opened from (save_mainfile writes it) */
  mainfile = '';
  dirty = false;
  /** Lines for the script's output: what an operator could not do in full (Blender prints these as warnings) */
  messages: string[] = [];
  /** What evaluated_depsgraph_get gives: one for the session */
  readonly depsgraph = { depsgraph: true };
  /** The paths of every file written in this session */
  private wrote: string[] = [];
  private handles = new Map<number, object>();
  private handleOf = new WeakMap<object, number>();
  private last = 0;
  private readonly structs = structs(this);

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
      const p: unknown = JSON.parse(payload);
      return JSON.stringify({ ok: this.dispatch(name, Array.isArray(p) ? p : []) ?? null });
    } catch (e) {
      if (e instanceof BpyError) return JSON.stringify({ err: [e.pyType, e.message] });
      return JSON.stringify({ err: ['RuntimeError', `bpy internal error in ${name}: ${e instanceof Error ? e.message : String(e)}`] });
    }
  }

  /** The files the last operator made, for Python to write */
  takeFiles(): { path: string; bytes: Uint8Array }[] {
    const files = this.written;
    this.written = [];
    this.wrote.push(...files.map((f) => f.path));
    return files;
  }

  private dispatch(name: string, [a0, a1, a2, a3]: unknown[]): unknown {
    switch (name) {
      case 'get':
        return this.get(refArg(a0), str(a1, 'name'));
      case 'set':
        return this.set(refArg(a0), str(a1, 'name'), a2);
      case 'call':
        return this.method(refArg(a0), str(a1, 'name'), Array.isArray(a2) ? a2 : [], isRecord(a3) ? a3 : {});
      case 'coll':
        return this.collection(refArg(a0), str(a1, 'name'), str(a2, 'op'), Array.isArray(a3) ? a3 : []);
      case 'op':
        return runOperator(this, str(a0, 'op'), isRecord(a1) ? a1 : {});
      case 'bmesh_new':
        return this.ref(new BMesh(), 'BMesh');
      case 'bmesh_op':
        return runBmeshOp(this, str(a0, 'op'), isRecord(a1) ? a1 : {});
      case 'context':
        return this.context(str(a0, 'name'));
      case 'context_set':
        return this.contextSet(str(a0, 'name'), a1);
      case 'data': {
        const kind = str(a0, 'kind');
        if (!isIdKind(kind)) throw missing('BlendData', kind);
        return { $r: { h: 0, t: 'BlendData' }, kind };
      }
      case 'scene_summary':
        return sceneSummary(this, this.wrote);
      case 'take_messages': {
        const messages = this.messages;
        this.messages = [];
        return messages;
      }
      default:
        throw new BpyError('RuntimeError', `bpy internal error: unknown call ${name}`);
    }
  }

  private get(ref: Ref, name: string): unknown {
    const target = this.resolve(ref);
    const prop = this.struct(ref).props?.[name];
    if (!prop) throw missing(ref.t, name);
    return prop.get(target, place(ref));
  }
  private set(ref: Ref, name: string, v: unknown): void {
    const target = this.resolve(ref);
    const prop = this.struct(ref).props?.[name];
    if (!prop) throw missing(ref.t, name);
    if (!prop.set) throw new BpyError('AttributeError', `bpy_struct: attribute "${name}" from "${ref.t}" is read-only`);
    prop.set(target, this.arg(v), place(ref));
    this.touch();
  }
  private method(ref: Ref, name: string, args: unknown[], kw: Record<string, unknown>): unknown {
    const target = this.resolve(ref);
    const run = this.struct(ref).methods?.[name];
    if (!run) throw missing(ref.t, name);
    const out = run(target, args.map((a) => this.arg(a)), Object.fromEntries(Object.entries(kw).map(([k, v]) => [k, this.arg(v)])));
    this.touch();
    return out;
  }
  private struct(ref: Ref): Struct<unknown> {
    return this.structs[ref.t] ?? {};
  }

  private collection(ref: Ref, name: string, op: string, raw: unknown[]): unknown {
    const list = this.list(ref, name);
    const a = raw.map((x) => this.arg(x));
    const every = Array.from({ length: op === 'all' || op === 'keys' ? list.size : 0 }, (_, i) => i);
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
        if (i < 0) throw new BpyError('KeyError', `'bpy_prop_collection[key]: key "${String(k)}" not found'`);
        return list.item(i);
      }
      case 'get': {
        const i = find(list, str(a[0], 'key'));
        return i < 0 ? raw[1] : list.item(i);
      }
      case 'find':
        return find(list, str(a[0], 'key'));
      case 'contains':
        if (typeof a[0] === 'string') return find(list, a[0]) >= 0;
        // Items that are places (vertices, slots) are known by their index
        return list.holds ? list.holds(a[0]) : typeof a[0] === 'number' && Number.isInteger(a[0]) && a[0] >= 0 && a[0] < list.size;
      default: {
        const run = list.ops?.[op];
        if (!run) throw missing(`bpy_prop_collection (${name})`, op);
        this.touch();
        return run(a, raw);
      }
    }
  }
  private list(ref: Ref, name: string): List {
    const make = this.struct(ref).lists?.[name];
    const target = ref.t === 'BlendData' ? null : this.resolve(ref);
    const list = make?.(target, place(ref));
    if (!list) throw missing(ref.t, name);
    return list;
  }

  /** Normals of a mesh a script reads one by one: kept until something may have changed */
  private normals = new Map<'vertexNormals' | 'cornerNormals', { of: MeshData; list: number[][] }>();
  normalsOf(me: MeshData, kind: 'vertexNormals' | 'cornerNormals'): number[][] {
    let kept = this.normals.get(kind);
    if (kept?.of !== me) {
      kept = { of: me, list: me[kind]() };
      this.normals.set(kind, kept);
    }
    return kept.list;
  }
  /** The data may have changed: the file is not saved, and what was worked out from it no longer holds */
  touch(): void {
    this.dirty = true;
    this.normals.clear();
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
        return b.sceneObjects().filter((o) => !o.hidden && !o.hideViewport).map((o) => this.id(o));
      case 'scene':
        return this.id(b.scene);
      case 'collection':
        return this.id(b.activeCollection);
      case 'view_layer':
        return this.ref(b.viewLayer, 'ViewLayer');
      case 'mode':
        return b.mode === 'EDIT' ? 'EDIT_MESH' : 'OBJECT';
      case 'depsgraph':
        return this.ref(this.depsgraph, 'Depsgraph');
      default:
        throw missing('Context', name);
    }
  }
  private contextSet(name: string, v: unknown): void {
    if (name !== 'active') throw new BpyError('AttributeError', `bpy_struct: attribute "${name}" from "Context" is read-only`);
    const o = this.arg(v);
    if (o !== null && !(o instanceof Obj)) throw new BpyError('TypeError', 'LayerObjects.active expected a Object type');
    if (o && !this.blend.inViewLayer(o)) throw new BpyError('ValueError', `ViewLayer: object "${o.name}" not found in view layer`);
    this.blend.viewLayer.active = o;
  }

  math(kind: MathValue['$m'], v: MathValue['v'], owner?: [Ref, string], order?: string): MathValue {
    const m: MathValue = { $m: kind, v };
    if (owner) m.o = owner;
    if (order) m.order = order;
    return m;
  }
}

/** By name, else by identifier (a node socket's) */
function find(list: List, key: string): number {
  for (const name of [list.key ?? (() => ''), list.alias]) for (let i = 0; name && i < list.size; i++) if (name(i) === key) return i;
  return -1;
}

const place = (ref: Ref) => ({ i: ref.i ?? 0, j: ref.j ?? 0, ref });

/** The reference a call is about, which comes bare */
function refArg(v: unknown): Ref {
  const r = refOf({ $r: v });
  if (!r) throw new BpyError('TypeError', 'expected a bpy struct');
  return r;
}
