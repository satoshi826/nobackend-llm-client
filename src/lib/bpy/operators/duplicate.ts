// bpy.ops.object.duplicate
import { Armature, Camera, copyInto, Curve, Lattice, Light, Mesh, Obj, TextCurve, type Action, type Blend, type ObjectData } from '../scene';
import { CANCELLED, FINISHED, pollFailed, type OpFn } from './operator';
import { withMove } from './transform';

/** A new ID of the same kind, with all another has */
export function copied(b: Blend, data: NonNullable<ObjectData>): NonNullable<ObjectData> {
  if (data instanceof Mesh) {
    const me = copyInto(data, b.newMesh(data.name));
    b.nameKeys(me);
    return me;
  }
  if (data instanceof Curve) return copyInto(data, b.newCurve(data.name, data instanceof TextCurve ? 'FONT' : 'CURVE'));
  if (data instanceof Armature) return copyInto(data, b.newArmature(data.name));
  if (data instanceof Lattice) return copyInto(data, b.newLattice(data.name));
  if (data instanceof Light) return copyInto(data, b.newLight(data.name, data.type));
  return data instanceof Camera ? copyInto(data, b.newCamera(data.name)) : copyInto(data, b.newMetaBall(data.name));
}

/** Copies of objects beside them in their collections. What one of them says of another, its copy says of that one's copy */
export function copyObjects(b: Blend, objects: Obj[], linked: boolean): Map<Obj, Obj> {
  const datas = new Map<ObjectData, ObjectData>();
  const actions = new Map<Action, Action>();
  const copies = new Map(objects.map((o) => {
    const c = copyInto(o, b.newObject(o.name, o.data));
    if (o.data && !linked) {
      if (!datas.has(o.data)) datas.set(o.data, copied(b, o.data));
      c.data = datas.get(o.data) ?? null;
    }
    for (const { animation } of linked ? [] : [c, ...(c.data instanceof Mesh && c.data !== o.data ? [c.data] : [])]) {
      const action = animation?.action;
      if (!action) continue;
      if (!actions.has(action)) actions.set(action, copyInto(action, b.newAction(action.name)));
      animation.action = actions.get(action) ?? null;
    }
    for (const to of b.usersCollection(o)) b.link(to, c);
    return [o, c];
  }));
  const own = <T>(x: T): T | Obj => (x instanceof Obj && copies.get(x)) || x;
  for (const c of copies.values()) {
    if (c.parent) c.parent = copies.get(c.parent) ?? c.parent;
    for (const { settings } of [...c.modifiers, ...c.constraints]) for (const [k, v] of settings) settings.set(k, own(v));
    for (const t of c.constraints.flatMap((x) => x.targets ?? [])) t.target = (t.target && copies.get(t.target)) ?? t.target;
    if (c.data instanceof Curve && !linked) {
      if (c.data.bevelObject) c.data.bevelObject = copies.get(c.data.bevelObject) ?? c.data.bevelObject;
      if (c.data.taperObject) c.data.taperObject = copies.get(c.data.taperObject) ?? c.data.taperObject;
    }
  }
  return copies;
}

const duplicate =
  (linked: boolean): OpFn =>
  (s, a) => {
    const share = a.bool('linked', linked);
    a.any('mode');
    const { blend } = s;
    if (blend.mode !== 'OBJECT') throw pollFailed(a.op);
    const { viewLayer } = blend;
    const chosen = blend.selectedObjects();
    if (!chosen.length) return CANCELLED;
    const copies = copyObjects(blend, chosen, share);
    for (const [o, c] of copies) {
      viewLayer.selected.delete(o);
      viewLayer.selected.add(c);
    }
    viewLayer.active = (viewLayer.active && copies.get(viewLayer.active)) ?? viewLayer.active;
    return FINISHED;
  };

export const DUPLICATE_OPS: Record<string, OpFn> = {
  'object.duplicate': duplicate(false),
  'object.duplicate_move': withMove('object.duplicate', 'transform.translate', duplicate(false)),
  'object.duplicate_move_linked': withMove('object.duplicate', 'transform.translate', duplicate(true))
};
