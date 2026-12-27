// The modes of objects. In edit mode an armature's bones and a mesh are changed as a copy, which becomes their own when it is left
import { usersOf } from './armature';
import { settled } from './bones';
import { closeMesh, openMesh, settleMesh } from './edit';
import { Armature, Mesh, type Blend, type Obj } from './scene';

/** Puts an object in a mode */
export function setMode(blend: Blend, o: Obj, mode: Obj['mode']): void {
  const { data } = o;
  if (mode !== o.mode) {
    if (data instanceof Mesh) {
      if (mode === 'EDIT') openMesh(data, blend.selectMode, o.activeShape);
      else closeMesh(data);
    } else if (data instanceof Armature) {
      if (mode === 'EDIT') data.editBones = structuredClone(data.bones);
      else if (data.editBones) {
        const bones = (data.bones = settled(data.editBones));
        data.editBones = null;
        for (const user of usersOf(blend, data)) {
          user.pose = user.pose.filter((p) => bones.some((b) => b.id === p.bone));
          user.constraints = user.constraints.filter((c) => c.bone === undefined || bones.some((b) => b.id === c.bone));
        }
      }
    }
  }
  o.mode = mode;
}

/**
 * What going over to a mode does: into edit mode go the active object and the selected ones of its type, one for each
 * mesh or armature, and out of a mode all that are in it
 */
export function switchMode(blend: Blend, active: Obj, mode: Obj['mode']): void {
  if (mode === active.mode) return;
  const [was, data] = [objectsInMode(blend), new Set<unknown>()];
  for (const o of was) setMode(blend, o, 'OBJECT');
  if (mode === 'OBJECT') return;
  for (const o of [active, ...blend.selectedObjects().filter((x) => x.type === active.type)]) {
    if (!data.has(o.data)) setMode(blend, o, mode);
    data.add(o.data);
  }
}

/** The objects in the mode of the active one, it first, each with data of its own */
export function objectsInMode({ viewLayer: { active }, objects }: Blend): Obj[] {
  if (!active || active.mode === 'OBJECT') return [];
  return [active, ...objects.filter((o) => o !== active && o.mode === active.mode && o.type === active.type)];
}

/** What is being edited is saved as it is now, and goes on being edited */
export function settleEdits(blend: Blend): void {
  for (const a of blend.armatures) if (a.editBones) a.bones = settled(a.editBones);
  for (const m of blend.meshes) settleMesh(m);
}
