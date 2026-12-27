// Skins as Blender's exporter writes them: the bones of an armature as nodes, and which of them move each vertex
import { parentOf, restMatrix, type Bone } from './bones';
import { evalNotes } from './eval-notes';
import { at, invert, mul, type Mat4 } from './math';
import type { MeshData } from './mesh';
import { Armature, Mesh, type Obj } from './scene';
import { skinBones } from './skin';
import { posedAt } from './stands';

export interface SkinOptions {
  /** Whether bones move meshes in the file; else the meshes stand as they are, beside the bones */
  on: boolean;
  /** Only the bones that move the skin */
  deforming: boolean;
  /** The bones' nodes stand at rest, not as they are posed */
  rest: boolean;
  /** How many bones may move a vertex: the strongest */
  most: number;
}
export const DEFAULT_SKIN: SkinOptions = { on: true, deforming: false, rest: true, most: 4 };

/** The turn from Blender's axes to glTF's, which the bones keep to themselves */
export const TO_GLTF: Mat4 = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1];
/** And back */
export const TO_BLENDER: Mat4 = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1];
/** A glTF matrix in Blender's axes */
export const toBlender = (m: Mat4): Mat4 => mul(mul(TO_BLENDER, m), TO_GLTF);

const byName = (a: Bone, b: Bone): number => (a.name < b.name ? -1 : 1);

/** An armature object in the file, with the bones it has there */
export class Rig {
  readonly armature: Armature;
  readonly bones: Bone[];
  /** Whether a vertex no bone moves needs a joint that stands still, after the bones */
  still = false;
  private readonly o: Obj;
  constructor(o: Obj, armature: Armature, deforming: boolean) {
    this.o = o;
    this.armature = armature;
    // Each after the one it hangs on, those that hang on the same by name
    const below = (parent?: Bone): Bone[] => armature.bones.filter((b) => parentOf(armature.bones, b) === parent).sort(byName).flatMap((b) => [b, ...below(b)]);
    this.bones = below().filter((b) => !deforming || b.deform);
  }
  /** The nearest bone above one, or that one, that is in the file */
  nearest(bone: Bone | undefined): Bone | undefined {
    let b = bone;
    while (b && !this.bones.includes(b)) b = parentOf(this.armature.bones, b);
    return b;
  }
  above = (b: Bone): Bone | undefined => this.nearest(parentOf(this.armature.bones, b));
  /** Where a bone stands in the world */
  place(b: Bone, posed: boolean): Mat4 {
    return mul(this.o.matrixWorld, posed ? posedAt(this.o, this.armature, b) : restMatrix(b));
  }
  /** What takes a vertex from the world at rest to each joint, column by column */
  bindings(axes: Mat4): number[] {
    const world = this.o.matrixWorld;
    return [...this.bones.map((b) => mul(world, restMatrix(b))), ...(this.still ? [world] : [])].flatMap((m) => {
      const back = invert(mul(axes, m));
      return Array.from({ length: 16 }, (_, i) => at(back, (i % 4) * 4 + Math.floor(i / 4)));
    });
  }
}

/** The armature that moves an object's mesh, by its first modifier that has one whose bones have a group */
export function rigOf(o: Obj, rigs: Map<Obj, Rig>): Rig | undefined {
  if (!(o.data instanceof Mesh)) return undefined;
  for (const m of o.modifiers) {
    const by = m.type === 'ARMATURE' && m.settings.get('use_vertex_groups') === true ? m.settings.get('object') : null;
    const rig = [...rigs].find(([r]) => r === by)?.[1];
    if (!rig || !skinBones(o.data.data, rig.armature).length) continue;
    if (m.settings.get('use_deform_preserve_volume') === true) evalNotes.add(`Warning: the Armature modifier of "${o.name}" keeps the volume of what bends (use_deform_preserve_volume), which a glTF skin cannot: it bends thinner in the file, as in Blender's.`);
    return rig;
  }
  return undefined;
}

/** For each vertex, the joints that move it and how much each does, the strongest first, in fours */
export function influences(me: MeshData, rig: Rig, most: number): { joint: number; weight: number }[][] {
  const groups = rig.bones.flatMap((b, joint) => me.groups.filter((g) => g.name === b.name).map((g) => ({ joint, w: g.w })));
  const rows = Array.from({ length: me.vertCount }, (_, v) => {
    const row = groups.flatMap(({ joint, w }) => (at(w, v) > 0 ? [{ joint, weight: at(w, v) }] : [])).sort((a, b) => b.weight - a.weight).slice(0, most);
    const total = row.reduce((n, x) => n + x.weight, 0);
    rig.still ||= !total;
    return total ? row.map((x) => ({ joint: x.joint, weight: x.weight / total })) : [{ joint: rig.bones.length, weight: 1 }];
  });
  const width = Math.ceil(Math.max(1, ...rows.map((r) => r.length)) / 4) * 4;
  return rows.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? { joint: 0, weight: 0 }));
}
