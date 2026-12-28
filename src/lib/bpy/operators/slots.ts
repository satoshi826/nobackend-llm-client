// bpy.ops.object.material_slot_*
import type { Session } from '../api';
import { BpyError, isSurfaced, Mesh, type Obj, type Surfaced } from '../scene';
import { setSelect, flushMode } from '../select';
import { activeObject, editedMeshes, CANCELLED, FINISHED, pollFailed, type OpFn } from './operator';

/** The active object and its data, which has slots or may */
function slotted(s: Session, op: string, some: boolean): { o: Obj; data: Surfaced } {
  const o = activeObject(s, op);
  if (!isSurfaced(o.data) || (some && !o.data.materials.length)) throw pollFailed(op);
  return { o, data: o.data };
}

/** Has the slots of some data be others: `from` says for each of them which it was. Faces of one that goes get the one before */
function reorder(s: Session, data: Surfaced, from: number[]): void {
  const were = data.materials.map((_, i) => i);
  const to = were.map((i) => (from.includes(i) ? from.indexOf(i) : Math.max(0, from.filter((x) => x < i).length - 1)));
  data.materials = from.map((i) => data.materials[i] ?? null);
  for (const o of s.blend.objects) if (o.data === data) {
    if (o.slotLink.length) o.slotLink = from.map((i) => o.slotLink[i] ?? 'DATA');
    if (o.slotMaterial.length) o.slotMaterial = from.map((i) => o.slotMaterial[i] ?? null);
    o.activeMaterialIndex = Math.max(0, Math.min(o.activeMaterialIndex, from.length - 1));
  }
  if (!(data instanceof Mesh)) return;
  const { materialIndex } = data.data;
  for (let f = 0; f < materialIndex.length; f++) materialIndex[f] = to[materialIndex[f] ?? 0] ?? 0;
}

/** Selects or deselects the faces with the active slot, in each mesh that is edited */
const choose = (on: boolean): OpFn => (s, a) => {
  for (const { o, bm } of editedMeshes(s, a.op)) {
    for (const f of bm.faces.all) if (f.materialIndex === o.activeMaterialIndex) setSelect(f, on);
    flushMode(bm);
  }
  return FINISHED;
};

export const SLOT_OPS: Record<string, OpFn> = {
  // Gives the other selected objects the slots of the active one
  'object.material_slot_copy': (s, a) => {
    const { o, data } = slotted(s, a.op, false);
    for (const x of s.blend.selectedObjects()) if (x !== o && isSurfaced(x.data) && x.data !== data) x.data.materials = data.materials.map((_, i) => o.slotMaterialAt(i));
    return FINISHED;
  },
  'object.material_slot_add': (s, a) => {
    const { o, data } = slotted(s, a.op, false);
    data.materials.push(null);
    o.activeMaterialIndex = data.materials.length - 1;
    return FINISHED;
  },
  'object.material_slot_remove': (s, a) => {
    if (s.blend.mode === 'EDIT') throw new BpyError('RuntimeError', 'Operator bpy.ops.object.material_slot_remove.poll() Unable to remove material slot in edit mode');
    const { o, data } = slotted(s, a.op, true);
    reorder(s, data, data.materials.flatMap((_, i) => (i === o.activeMaterialIndex ? [] : [i])));
    return FINISHED;
  },
  'object.material_slot_remove_unused': (s, a) => {
    slotted(s, a.op, true);
    if (s.blend.mode === 'EDIT') throw new BpyError('RuntimeError', 'Operator bpy.ops.object.material_slot_remove_unused.poll() Unable to remove material slot in edit mode');
    const before = (): number => s.blend.objects.reduce((n, o) => n + o.slotCount, 0);
    const had = before();
    for (const data of new Set(s.blend.selectedObjects().map((o) => o.data))) if (data instanceof Mesh) {
      const used = new Set(data.data.materialIndex);
      const goes = data.materials.map((_, i) => !used.has(i));
      // Each that goes at the active one's place or before it moves that back
      for (const o of s.blend.objects) if (o.data === data) o.activeMaterialIndex = Math.max(0, o.activeMaterialIndex - goes.slice(0, o.activeMaterialIndex + 1).filter(Boolean).length);
      reorder(s, data, goes.flatMap((gone, i) => (gone ? [] : [i])));
    }
    return before() < had ? FINISHED : CANCELLED;
  },
  'object.material_slot_move': (s, a) => {
    const { o, data } = slotted(s, a.op, true);
    const from = o.activeMaterialIndex;
    const to = from + (a.enum('direction', ['UP', 'DOWN'], 'UP') === 'UP' ? -1 : 1);
    if (to < 0 || to >= data.materials.length) return CANCELLED;
    reorder(s, data, data.materials.map((_, i) => (i === from ? to : i === to ? from : i)));
    o.activeMaterialIndex = to;
    return FINISHED;
  },
  'object.material_slot_assign': (s) => {
    if (s.blend.mode !== 'EDIT') return CANCELLED;
    const faces = editedMeshes(s, 'object.material_slot_assign').flatMap(({ o, bm }) => bm.faces.all.filter((f) => f.select).map((f) => ({ f, slot: o.activeMaterialIndex })));
    for (const { f, slot } of faces) f.materialIndex = slot;
    return faces.length ? FINISHED : CANCELLED;
  },
  'object.material_slot_select': choose(true),
  'object.material_slot_deselect': choose(false)
};
