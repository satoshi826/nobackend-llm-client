// Objects: where they are, what they show, and their slots and modifiers
import type { Session } from '../api';
import { boneLength } from '../bones';
import { curveToMesh } from '../curve-mesh';
import { settleMesh } from '../edit';
import { add, at, f32, f32v, invert, mul, normalize, scale, transformPoint, type Vec3 } from '../math';
import { MeshData, type VertexGroup } from '../mesh';
import { metaMesh } from '../metaball';
import { evaluatedCurve, evaluatedMesh, newModifier, removeModifiers } from '../modifiers';
import { Armature, BpyError, Collection, copyInto, Curve, cut, dataType, EMPTY_TYPES, ID_TYPES, INSTANCE_TYPES, isObjectData, isSurfaced, Material, Mesh, MetaBall, numbered, Obj, typeWith, unsupported, type Blend, type Modifier, type Surfaced } from '../scene';
import { addShape, removeShape } from '../shapes';
import { parentPlace, posedAt } from '../stands';
import { ASSIGN, bool, enumOf, int, mathValue, num, pointer, pyType, refOf, str, vec3, vec4 } from '../values';
import { deleteKeys, insertKeys } from './animation';
import { constraintList } from './constraint';
import { groupAt, shapeAt } from './mesh';
import { modifierClass } from './modifier';
import { choice, color, datablock, fixed, flag, float, integer, matrixProp, nothing, objects, onlyAs, placed, places, text, vector, type Struct } from './struct';

// Evaluated objects (evaluated_get), each with the object it came from
const originals = new WeakMap<Obj, Obj>();
/** Fails for anything but the depsgraph */
export const checkDepsgraph = (s: Session, v: unknown): void => {
  if (v !== s.depsgraph) throw new BpyError('TypeError', `Object.evaluated_get(): expected a Depsgraph, not ${pyType(v)}`);
};
/** The object as the depsgraph evaluates it: a copy, outside bpy.data, whose mesh has the modifiers applied */
const evaluated = (o: Obj): Obj => {
  // A curve or text with geometry nodes too: the mesh made of the copy has them worked out
  const noded = o.data instanceof Curve && o.modifiers.length > 0;
  if (originals.has(o) || !(o.data instanceof Mesh || o.data instanceof MetaBall || noded)) return o;
  const copy = (data: Mesh | MetaBall | Curve): Obj => {
    const e = Object.assign(copyInto(o, new Obj(null)), { name: o.name, data, modifiers: [] });
    originals.set(e, o);
    return e;
  };
  if (o.data instanceof MetaBall || o.data instanceof Curve) return copy(o.data);
  if (!(o.data instanceof Mesh)) return o;
  const me = new Mesh();
  me.name = o.data.name;
  me.data = evaluatedMesh(o, o.data);
  me.materials = me.data.slots ?? [...o.data.materials];
  return copy(me);
};

/** Gives a mesh another's geometry and materials: what a mesh made from an object has of it. Only an evaluated metaball has a surface */
export function fillMesh(b: Blend, o: Obj, to: Mesh): Mesh {
  const from = surfaceOf(o);
  to.data = from instanceof Mesh ? from.data.copy() : from instanceof Curve ? (originals.has(o) ? evaluatedCurve(originals.get(o) ?? o, from) : curveToMesh(from)) : originals.has(o) ? metaMesh(originals.get(o) ?? o, b) : new MeshData();
  to.materials = [...from.materials];
  return to;
}
/** The name such a mesh starts from */
export const meshName = (o: Obj): string => (originals.has(o) && o.data instanceof MetaBall ? 'Mesh' : surfaceOf(o).name);
function surfaceOf(o: Obj): Surfaced {
  if (isSurfaced(o.data)) return o.data;
  throw new BpyError('RuntimeError', 'Error: Object does not have geometry data');
}

/** Gives a slot a material, in the object or its data as the slot links */
function setSlot(o: Obj, data: Surfaced, i: number, m: Material | null): void {
  (o.slotLink[i] === 'OBJECT' ? o.slotMaterial : data.materials)[i] = m;
}

/** The mesh an object shows, when it shows one: with its modifiers, or of its curve or metaballs */
export const shownMesh = (b: Blend, o: Obj): MeshData | undefined => (o.data instanceof Mesh ? evaluatedMesh(o, o.data) : o.data instanceof Curve ? evaluatedCurve(o, o.data) : o.data instanceof MetaBall ? metaMesh(originals.get(o) ?? o, b) : undefined);

/** The object's least and greatest corner in its own axes, before scale */
function bounds(b: Blend, o: Obj): [Vec3, Vec3] {
  const { data } = o;
  const co = shownMesh(b, o)?.co ?? (data instanceof Armature ? data.bones.flatMap((b) => [0, boneLength(b)].flatMap((y) => transformPoint(posedAt(o, data, b), [0, y, 0]))) : []);
  if (!co.length) return [[0, 0, 0], [0, 0, 0]];
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  co.forEach((x, i) => {
    min[i % 3] = Math.min(at(min, i % 3), x);
    max[i % 3] = Math.max(at(max, i % 3), x);
  });
  return [min, max];
}
function boundsSize(b: Blend, o: Obj): number[] {
  const [min, max] = bounds(b, o);
  return max.map((x, i) => x - at(min, i));
}
// Which end a corner of bound_box has on each axis
const BOX = [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0], [1, 0, 0], [1, 0, 1], [1, 1, 1], [1, 1, 0]];

/** All objects a collection shows, and those that the collections shown by them do */
function placesOf(c: Collection, seen = new Set<Obj>()): Set<Obj> {
  for (const o of c.allObjects()) if (!seen.has(o)) {
    seen.add(o);
    if (o.instanceCollection) placesOf(o.instanceCollection, seen);
  }
  return seen;
}

export const objectStructs = {
  Object: datablock<Obj>((b, name, o) => b.newObject(name, o.data), {
    props: {
      type: { get: (o) => o.type },
      is_evaluated: { get: (o) => originals.has(o) },
      original: { get: (o, p) => p.s.id(originals.get(o) ?? o) },
      data: {
        get: (o, p) => p.s.id(o.data),
        set: (o, v, p) => {
          if (o.data instanceof Armature && v instanceof Armature) {
            o.data = v;
            o.pose = [];
          } else if (isObjectData(v) && typeWith(v) === o.type) o.data = v;
          else throw o.data ? new BpyError('TypeError', `${p.what} expected a ${ID_TYPES[o.data.kind]} type, not ${pyType(v)}`) : unsupported('Giving data to an empty', 'Make the object with its data: bpy.data.objects.new(name, data).');
        }
      },
      ...placed,
      delta_location: vector('deltaLocation'),
      delta_rotation_euler: { get: (o, p) => p.bound('Euler', o.deltaRotationEuler, o.rotationMode.length === 3 ? o.rotationMode : 'XYZ'), set: (o, v) => (o.deltaRotationEuler = vec3(v, ASSIGN)) },
      delta_rotation_quaternion: { get: (o, p) => p.bound('Quaternion', o.deltaRotationQuaternion), set: (o, v) => (o.deltaRotationQuaternion = vec4(v, ASSIGN)) },
      delta_scale: vector('deltaScale'),
      instance_type: choice('instanceType', INSTANCE_TYPES),
      instance_collection: {
        get: (o, p) => p.s.id(o.instanceCollection),
        set: (o, v, p) => {
          const c = pointer(v, Collection, 'Collection', p.what);
          if (c && placesOf(c).has(o)) throw new BpyError('RuntimeError', `Error: Collection '${c.name}' cannot be shown by '${o.name}', which is in it`);
          o.instanceCollection = c;
        }
      },
      use_instance_vertices_rotation: flag('useInstanceVerticesRotation'),
      use_instance_faces_scale: flag('useInstanceFacesScale'),
      instance_faces_scale: float('instanceFacesScale', 0.001, 10000),
      show_instancer_for_viewport: flag('showInstancerForViewport'),
      show_instancer_for_render: flag('showInstancerForRender'),
      is_instancer: { get: (o) => o.instanceType !== 'NONE' },
      bound_box: {
        get: (o, p) => {
          const ends = bounds(p.s.blend, o);
          return p.bound('Rows', BOX.map((c) => c.map((end, i) => f32(at(ends[end] ?? [], i)))));
        }
      },
      dimensions: {
        get: (o, p) => p.bound('Vector', boundsSize(p.s.blend, o).map((x, i) => f32(x * Math.abs(at(o.scale, i))))),
        set: (o, v, p) => {
          const want = vec3(v, ASSIGN);
          const size = boundsSize(p.s.blend, o);
          const k = (i: number) => (at(size, i) > 0 ? at(want, i) / at(size, i) : at(o.scale, i));
          o.scale = f32v([k(0), k(1), k(2)]);
        }
      },
      parent: {
        get: (o, p) => p.s.id(o.parent),
        set: (o, v, p) => {
          const parent = pointer(v, Obj, 'Object', p.what);
          for (let x = parent; x; x = x.parent) if (x === o) throw new BpyError('RuntimeError', `Loop in parents`);
          o.setParent(parent);
        }
      },
      parent_type: {
        get: (o) => o.parentType,
        set: (o, v) => {
          const kind = enumOf(v, o.parent?.data instanceof Armature ? ['OBJECT', 'ARMATURE', 'BONE'] : o.parent?.data instanceof Mesh ? ['OBJECT', 'VERTEX', 'VERTEX_3'] : ['OBJECT'], ASSIGN);
          if (kind === 'ARMATURE') throw unsupported("parent_type = 'ARMATURE'", "Leave it 'OBJECT' and give the mesh an Armature modifier: m = obj.modifiers.new('Armature', 'ARMATURE'); m.object = rig.");
          o.parentType = kind;
        }
      },
      parent_bone: text('parentBone'),
      parent_vertices: { get: (o, p) => p.bound('Array', o.parentVertices), set: (o, v) => (o.parentVertices = vec3(v, ASSIGN)) },
      pose: { get: (o, p) => (o.data instanceof Armature ? p.s.ref(o, 'Pose') : null) },
      matrix_world: matrixProp((o) => o.matrixWorld, (o, m) => (o.matrixWorld = m)),
      matrix_basis: matrixProp((o) => o.matrixBasis, (o, m) => (o.matrixBasis = m)),
      matrix_local: matrixProp(
        (o) => (o.constraints.some((c) => c.bone === undefined) ? mul(invert(parentPlace(o)), o.matrixWorld) : o.parent ? mul(o.matrixParentInverse, o.matrixBasis) : o.matrixBasis),
        (o, m) => (o.matrixBasis = o.parent ? mul(invert(o.matrixParentInverse), m) : m)
      ),
      matrix_parent_inverse: matrixProp((o) => o.matrixParentInverse, (o, m) => (o.matrixParentInverse = m.map(f32))),
      animation_data: { get: (o, p) => (o.animation ? p.s.ref(o, 'AnimData') : null) },
      hide_viewport: { get: (o) => o.hideViewport, set: (o, v, p) => {
          o.hideViewport = bool(v, p.what, p.float);
          p.s.blend.dropHidden();
        } },
      hide_render: flag('hideRender'),
      display_type: choice('displayType', ['BOUNDS', 'WIRE', 'SOLID', 'TEXTURED']),
      show_in_front: fixed(false, bool),
      color: color('color', 4),
      pass_index: integer('passIndex', 0, 32767),
      show_name: fixed(false, bool),
      show_wire: fixed(false, bool),
      empty_display_type: choice('emptyDisplayType', EMPTY_TYPES),
      empty_display_size: float('emptyDisplaySize', 1e-4, 1000),
      active_material_index: {
        get: (o) => o.activeMaterialIndex,
        set: (o, v, p) => (o.activeMaterialIndex = Math.max(0, Math.min(int(v, p.what, p.float), Math.max(o.slotCount - 1, 0))))
      },
      active_material: {
        get: (o, p) => p.s.id(o.slotMaterialAt(o.activeMaterialIndex)),
        set: (o, v, p) => {
          const m = pointer(v, Material, 'Material', p.what);
          if (!isSurfaced(o.data)) return;
          if (!o.slotCount) o.data.materials.push(m);
          else setSlot(o, o.data, o.activeMaterialIndex, m);
        }
      },
      children: { get: (o, p) => p.s.blend.objects.filter((c) => c.parent === o).map((c) => p.s.id(c)) },
      users_collection: { get: (o, p) => p.s.blend.usersCollection(o).map((c) => p.s.id(c)) },
      active_shape_key: {
        get: (o, p) => {
          const key = o.data instanceof Mesh ? o.data.data.shapes[o.activeShape] : undefined;
          return o.data && key ? p.s.ref(o.data, 'ShapeKey', key.id) : null;
        }
      },
      active_shape_key_index: { get: (o) => o.activeShape, set: (o, v, p) => (o.activeShape = Math.min(32767, Math.max(-32768, int(v, p.what, p.float)))) },
      show_only_shape_key: onlyAs('object.show_only_shape_key', false, 'Set the value of the key to 1 and the others to 0.'),
      mode: { get: (o) => o.mode }
    },
    methods: {
      animation_data_create: (o, _a, _kw, p) => {
        o.animation ??= { action: null, slot: 0 };
        return p.s.ref(o, 'AnimData');
      },
      animation_data_clear: (o) => {
        o.animation = null;
      },
      keyframe_insert: (o, a, kw, p) => insertKeys(p, o, a, kw),
      keyframe_delete: (o, a, kw, p) => deleteKeys(p, o, a, kw),
      shape_key_add: (o, a, kw, p) => {
        const fn = 'Object.shape_key_add()';
        if (a.length) throw new BpyError('TypeError', `${fn}: required parameter "name" to be a keyword argument!`);
        const spare = Object.keys(kw).find((k) => k !== 'name' && k !== 'from_mix');
        if (spare) throw new BpyError('TypeError', `${fn}: was called with invalid keyword argument(s) (${spare}), expected (name, from_mix)`);
        if (o.data instanceof Curve) throw unsupported('Shape keys on a curve or text', "Make it a mesh first: bpy.ops.object.convert(target='MESH').");
        if (!(o.data instanceof Mesh)) throw new BpyError('RuntimeError', `Error: Object '${o.name}' does not support shapes`);
        return p.s.ref(o.data, 'ShapeKey', addShape(p.s.blend, o.data, str(kw.name ?? '', 'name') || 'Key', bool(kw.from_mix ?? true, 'from_mix')).id);
      },
      shape_key_remove: (o, a, kw, p) => {
        const fn = 'Object.shape_key_remove()';
        const me = a[0] ?? kw.key;
        if (me === undefined) throw new BpyError('TypeError', `${fn}: required parameter "key" not specified`);
        const r = refOf(p.raw);
        if (r?.t !== 'ShapeKey') throw new BpyError('TypeError', `${fn}: error with argument 1, "key" -  Function.key expected a ShapeKey type, not ${pyType(me)}`);
        if (!(me instanceof Mesh) || me !== o.data) throw new BpyError('RuntimeError', 'Error: ShapeKey not found');
        removeShape(me.data, shapeAt(me, r.i ?? 0));
      },
      shape_key_clear: (o) => {
        if (o.data instanceof Mesh) o.data.data.shapes = [];
      },
      select_set: (o, a, kw, p) => p.s.blend.select(o, bool(a[0] ?? kw.state, 'state')),
      select_get: (o, _a, _kw, p) => p.s.blend.inViewLayer(o) && p.s.blend.viewLayer.selected.has(o),
      hide_set: (o, a, kw, p) => {
        o.hidden = bool(a[0] ?? kw.state, 'state');
        p.s.blend.dropHidden();
      },
      hide_get: (o) => o.hidden,
      visible_get: (o, _a, _kw, p) => p.s.blend.visibleObjects().includes(o),
      update_from_editmode: (o) => {
        if (!(o.data instanceof Mesh) || !o.data.edit) return false;
        settleMesh(o.data);
        return true;
      },
      copy: (o, _a, _kw, p) => {
        const c = copyInto(o, p.s.blend.newObject(o.name, o.data));
        // A copy of a selected object is selected once it is linked, as in Blender
        if (p.s.blend.viewLayer.selected.has(o)) p.s.blend.viewLayer.selected.add(c);
        return p.s.id(c);
      },
      evaluated_get: (o, a, kw, p) => {
        checkDepsgraph(p.s, a[0] ?? kw.depsgraph);
        return p.s.id(evaluated(o));
      },
      ray_cast: (o, a, kw, p) => {
        const what = 'Object.ray_cast()';
        if (a.length > 2) throw new BpyError('TypeError', `${what}: required parameter "distance" to be a keyword argument!`);
        const spare = Object.keys(kw).find((k) => !['origin', 'direction', 'distance', 'depsgraph'].includes(k));
        if (spare) throw new BpyError('TypeError', `${what}: was called with invalid keyword argument(s) (${spare}), expected (origin, direction, distance, depsgraph)`);
        const given = (i: number, k: string): Vec3 => {
          const v = a[i] ?? kw[k];
          if (v === undefined) throw new BpyError('TypeError', `${what}: required parameter "${k}" not specified`);
          return vec3(v, `${what}: error with argument ${i + 1}, "${k}" - `);
        };
        const from = given(0, 'origin');
        const way = f32v(normalize(given(1, 'direction')));
        if (kw.depsgraph) checkDepsgraph(p.s, kw.depsgraph);
        const shown = p.s.blend.inViewLayer(originals.get(o) ?? o) && !o.hideViewport ? p.s.raysAt(o, () => shownMesh(p.s.blend, o)) : undefined;
        if (!shown) throw new BpyError('RuntimeError', `Error: Object '${o.name}' has no evaluated mesh data`);
        const { tri, far } = shown.ahead(from, way, num(kw.distance ?? Infinity, 'distance'));
        const [at, normal]: [Vec3, Vec3] = tri < 0 ? [[0, 0, 0], [0, 0, 0]] : [f32v(add(from, scale(way, far))), f32v(shown.normal(tri))];
        return [tri >= 0, mathValue('Vector', at), mathValue('Vector', normal), shown.faceOf[tri] ?? -1];
      },
      to_mesh: (o, a, kw, p) => {
        const given = a[1] ?? kw.depsgraph;
        if (given) checkDepsgraph(p.s, given);
        const me = new Mesh();
        me.name = meshName(o);
        return p.s.id(fillMesh(p.s.blend, o, me));
      },
      to_mesh_clear: nothing
    },
    lists: {
      vertex_groups: (o, p) => {
        const me = o.data instanceof Mesh ? o.data : undefined;
        const groups = me?.data.groups.filter((g) => g.name !== undefined) ?? [];
        const ref = (g: VertexGroup | undefined) => (me && g ? p.s.ref(me, 'VertexGroup', g.id) : null);
        const active = () => groups.findIndex((g) => g.id === me?.data.activeGroup);
        return objects(groups, ref, (g) => g.name ?? '', {
          new: (a) => {
            if (!me) throw new BpyError('RuntimeError', `Error: VertexGroups.new() is not supported for '${o.data ? dataType(o.data) : 'Empty'}' objects`);
            const name = typeof a[0] === 'string' ? cut(a[0], 63) : '';
            const g = me.data.addGroup(numbered(name || 'Group', (n) => groups.some((x) => x.name === n)));
            me.data.activeGroup = g.id;
            return ref(g);
          },
          remove: (a, raw) => {
            const r = refOf(raw[0]);
            if (r?.t !== 'VertexGroup') throw new BpyError('TypeError', `VertexGroups.remove(): error with argument 1, "group" -  Function.group expected a VertexGroup type, not ${pyType(a[0])}`);
            if (!me || a[0] !== me) throw new BpyError('RuntimeError', `Error: VertexGroup not in object '${o.name}'`);
            const i = groups.indexOf(groupAt(me, r.i ?? 0));
            const [gone] = groups.splice(i, 1);
            me.data.groups = groups.length ? me.data.groups.filter((g) => g !== gone) : [];
            if (active() < 0) me.data.activeGroup = groups[Math.max(0, i - 1)]?.id ?? 0;
          },
          clear: () => {
            if (me) me.data.groups = [];
          },
          active: () => ref(groups[active()]),
          active_index: active,
          set: (a, raw) => {
            const i = a[0] === 'active' ? groups.findIndex((g) => g.id === refOf(raw[1])?.i) : int(a[1], 'active_index');
            if (me && groups[i]) me.data.activeGroup = groups[i].id;
          }
        });
      },
      material_slots: (o, p) => places(p, o.slotCount, o, 'MaterialSlot', { key: (i) => o.slotMaterialAt(i)?.name ?? '' }),
      constraints: (o, p) => constraintList(o, p),
      modifiers: (o, p) => {
        const ref = (m: Modifier) => p.s.ref(m, modifierClass(m.type));
        return objects(o.modifiers, ref, (m) => m.name, {
          new: (a) => {
            // A curve or a text takes geometry nodes, and no other modifier
            if (!(o.data instanceof Mesh) && !(o.data instanceof Curve && a[1] === 'NODES')) throw unsupported(`Modifiers on a ${o.type} object`, isSurfaced(o.data) ? "Convert it to a mesh first: bpy.ops.object.convert(target='MESH'). A curve or a text takes a 'NODES' modifier as it is." : 'Add modifiers to mesh objects.');
            return ref(newModifier(o, str(a[0], 'name'), str(a[1], 'type')));
          },
          remove: (a) => {
            removeModifiers(o, (m) => m === a[0]);
          },
          clear: () => {
            removeModifiers(o, () => true);
          },
          move: (a) => {
            const from = int(a[0], 'from_index');
            const to = int(a[1], 'to_index');
            const n = o.modifiers.length;
            if (from < 0 || from >= n || to < 0 || to >= n) throw new BpyError('RuntimeError', 'Error: Cannot move modifier beyond the end of the stack');
            o.modifiers.splice(to, 0, ...o.modifiers.splice(from, 1));
          }
        });
      }
    }
  }),

  MaterialSlot: {
    props: {
      material: {
        get: (o, p) => p.s.id(o.slotMaterialAt(p.i)),
        set: (o, v, p) => {
          const m = pointer(v, Material, 'Material', p.what);
          if (o.data instanceof Mesh) setSlot(o, o.data, p.i, m);
        }
      },
      link: {
        get: (o, p) => o.slotLink[p.i] ?? 'DATA',
        set: (o, v, p) => (o.slotLink[p.i] = enumOf(v, ['DATA', 'OBJECT'], ASSIGN))
      },
      name: { get: (o, p) => o.slotMaterialAt(p.i)?.name ?? '' }
    }
  } satisfies Struct<Obj>
};
