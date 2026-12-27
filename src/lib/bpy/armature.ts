// What is done to armatures and to what they move: edit mode, a bone's new name wherever it is used, and parenting
import { everyCurve } from './animation';
import { bonePath, partsOf } from './held';
import { settled, type Bone } from './bones';
import { transformPoint } from './math';
import { newModifier } from './modifiers';
import { Armature, BpyError, cut, Mesh, numbered, type Blend, type Obj } from './scene';
import { boneWeights } from './weights';

const usersOf = (blend: Blend, a: Armature): Obj[] => blend.objects.filter((o) => o.data === a);

/** Puts an object in a mode. An armature's bones are changed as a copy in edit mode, and become its own when it is left */
export function setMode(blend: Blend, o: Obj, mode: Obj['mode']): void {
  const { data } = o;
  if (data instanceof Armature && mode !== o.mode) {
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
  o.mode = mode;
}

/** Gives a bone a name free in its armature. Vertex groups, keys, constraints and children that go by the old one follow, as in Blender */
export function renameBone(blend: Blend, a: Armature, bone: Bone, name: string): void {
  const old = bone.name;
  const all = a.editBones ?? a.bones;
  const free = numbered(cut(name, 63) || 'Bone', (n) => all.some((b) => b.id !== bone.id && b.name === n));
  for (const b of [...a.bones, ...(a.editBones ?? [])]) if (b.id === bone.id) b.name = free;
  for (const rig of usersOf(blend, a)) {
    for (const c of everyCurve(rig)) {
      const { bone: of, prop } = partsOf(c.path);
      if (of === old) c.path = `${bonePath(free)}.${prop}`;
    }
    for (const o of blend.objects) {
      if (o.parent === rig && o.parentBone === old) o.parentBone = free;
      for (const { settings } of o.constraints) for (const by of ['', 'pole_']) if (settings.get(`${by}target`) === rig && settings.get(`${by}subtarget`) === old) settings.set(`${by}subtarget`, free);
      if (o.data instanceof Mesh && o.modifiers.some((m) => m.type === 'ARMATURE' && m.settings.get('object') === rig)) for (const g of o.data.data.groups) if (g.name === old) g.name = free;
    }
  }
}

/** Hangs an object on another where it stands: its place then counts from there */
export function hang(o: Obj, parent: Obj, bone = ''): void {
  for (let x: Obj | null = parent; x; x = x.parent) if (x === o) throw new BpyError('RuntimeError', 'Error: Loop in parents');
  o.setParent(parent);
  o.parentType = bone ? 'BONE' : 'OBJECT';
  o.parentBone = bone;
  o.settleParent();
}

/**
 * Lets an armature move a mesh: its modifier, once, and for each bone that deforms a vertex group, empty (NAME) or
 * with the weights Blender works out (AUTO). Gives how many vertices no bone moves
 */
export function skinTo(o: Obj, me: Mesh, rig: Obj, armature: Armature, groups: 'NONE' | 'NAME' | 'AUTO'): number {
  if (!o.modifiers.some((m) => m.type === 'ARMATURE' && m.settings.get('object') === rig)) newModifier(o, 'Armature', 'ARMATURE').settings.set('object', rig);
  if (groups === 'NONE') return 0;
  const { data } = me;
  const bones = armature.bones.filter((b) => b.deform);
  const made = bones.map((b) => data.groups.find((g) => g.name === b.name) ?? data.addGroup(b.name));
  data.activeGroup = made.at(-1)?.id ?? data.activeGroup;
  if (groups === 'NAME') return 0;
  const world = data.copy();
  world.transform(o.matrixWorld);
  const place = rig.matrixWorld;
  boneWeights(world, bones.map((b) => [transformPoint(place, b.head), transformPoint(place, b.tail)])).forEach((w, i) => Object.assign(made[i] ?? {}, { w }));
  return Array.from({ length: data.vertCount }, (_, v) => made.every((g) => (g.w[v] ?? -1) < 0)).filter(Boolean).length;
}
