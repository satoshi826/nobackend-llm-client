// The skins of a glTF as Blender's importer makes them: the joints and what is between them become the bones of an
// armature, which is the node above them or an object of its own. A bone lies along the Y axis its joint has in the glTF
import { atRest, boneLength, layAlong, newBone, type Bone } from './bones';
import { arr, isJson, numOr, obj, type GltfFile, type Json } from './gltfread';
import { TO_BLENDER, toBlender } from './gltf-skin';
import { nodeMatrix } from './gltf-node';
import { at, decompose, identity, invert, length, mul, quatToMat, translation, type Mat4, type Vec3 } from './math';
import { placeAt } from './placed';
import { numbered, type Armature, type Blend, type Obj } from './scene';

/** What moves a mesh's vertices: the bone of each joint, and what takes a vertex of the file to where it is with the armature at rest */
export interface SkinBinding {
  names: string[];
  binds: Mat4[];
}

/** An armature to be made */
export class Rig {
  /** The node that is the armature object; none for bones that hang on nothing */
  node: number | undefined;
  readonly nodes = new Set<number>();
  data: Armature | undefined;
  /** The object, once its node is come to */
  object: Obj | undefined;
  readonly bones = new Map<number, Bone>();
  /** Where each bone rests in the armature's space, in glTF's axes */
  readonly rests = new Map<number, Mat4>();
  name = 'Armature';
  constructor(node: number | undefined) {
    this.node = node;
  }
}

export class Skeletons {
  readonly rigs: Rig[] = [];
  private readonly nodes: Json[];
  private readonly above = new Map<number, number>();
  /** Where the joints stood in the scene when the skin was made, and those told from the scene when they are a first bone */
  private readonly bound = new Map<number, Mat4>();
  private readonly whole = new Set<number>();
  private readonly skins: { joints: number[]; inverse: Mat4[] }[];
  private readonly blend: Blend;
  private readonly left: Set<string>;
  /** left: told what is left out */
  constructor(blend: Blend, file: GltfFile, left: Set<string>) {
    this.blend = blend;
    this.left = left;
    this.nodes = arr(file.json.nodes).map(obj);
    this.nodes.forEach((n, i) => {
      for (const c of arr(n.children)) if (typeof c === 'number') this.above.set(c, i);
    });
    this.skins = arr(file.json.skins).map(obj).map((s) => {
      const joints = arr(s.joints).map((j) => numOr(j, -1));
      if (s.inverseBindMatrices === undefined) return { joints, inverse: [] };
      const { v } = file.accessor(s.inverseBindMatrices);
      return { joints, inverse: joints.map((_, j) => Array.from({ length: 16 }, (__, i) => at(v, j * 16 + (i % 4) * 4 + Math.floor(i / 4)))) };
    });
    this.skins.forEach(({ joints, inverse }, i) => {
      const { skeleton, name } = obj(arr(file.json.skins)[i]);
      joints.forEach((j, k) => {
        const m = inverse[k];
        if (m) this.bound.set(j, invert(m));
        if (skeleton !== undefined) this.whole.add(j);
      });
      this.join(joints, this.rigNode(joints, skeleton), typeof name === 'string' ? name : undefined);
    });
    // In the order of the tree
    for (const rig of this.rigs) {
      const all = [...rig.nodes];
      rig.nodes.clear();
      const add = (i: number) => {
        rig.nodes.add(i);
        for (const c of arr(this.nodes[i]?.children)) if (typeof c === 'number' && all.includes(c)) add(c);
      };
      for (const i of all.sort((a, b) => a - b)) if (!all.includes(this.above.get(i) ?? -1)) add(i);
    }
  }

  /** The armature a node is a bone of, and the one it is itself */
  boneOf = (node: number): Rig | undefined => this.rigs.find((r) => r.nodes.has(node));
  at = (node: number | undefined): Rig | undefined => this.rigs.find((r) => r.node === node);

  private path(node: number): number[] {
    const up = [node];
    for (let p = this.above.get(node); p !== undefined && !up.includes(p); p = this.above.get(p)) up.push(p);
    return up;
  }

  /** The node above all joints: the skin's own when it says one, else the nearest that is no joint itself */
  private rigNode(joints: number[], skeleton: unknown): number | undefined {
    const [first = -1, ...rest] = joints;
    const common = this.path(first).filter((i) => rest.every((j) => this.path(j).includes(i)));
    const from = typeof skeleton === 'number' && common.includes(skeleton) ? skeleton : common[0];
    return from !== undefined && joints.includes(from) ? this.above.get(from) : from;
  }

  /** Adds a skin's joints to the armatures: skins that share a bone, or whose armature is a bone of another's, are of one */
  private join(joints: number[], node: number | undefined, name: string | undefined): void {
    const to = (top: number | undefined): number[] => joints.flatMap((j) => {
      const up = this.path(j);
      return up.slice(0, top === undefined || !up.includes(top) ? undefined : up.indexOf(top));
    });
    const mine = to(node);
    const same = this.rigs.filter((r) => (node !== undefined && r.node === node) || mine.some((i) => r.nodes.has(i) || r.node === i) || (node !== undefined && r.nodes.has(node)));
    const top = [node, ...same.map((r) => r.node)].reduce((a, b) => (a === undefined || b === undefined ? undefined : this.path(a).includes(b) ? b : a), node);
    const rig = same[0] ?? new Rig(top);
    if (!same.length) this.rigs.push(rig);
    rig.node = top;
    if (name !== undefined && !same.length) rig.name = name;
    for (const r of same.slice(1)) {
      for (const i of r.nodes) rig.nodes.add(i);
      this.rigs.splice(this.rigs.indexOf(r), 1);
    }
    for (const i of [...rig.nodes, ...joints]) {
      for (const j of this.path(i)) {
        if (j === top) break;
        rig.nodes.add(j);
      }
    }
  }

  /** A bone's place beside its parent's at rest: as the skin was made, or as its node is where that does not say */
  private rest(rig: Rig, node: number): { t: Vec3; m: Mat4 } {
    const up = this.above.get(node);
    const inside = up !== undefined && rig.nodes.has(up);
    const mine = this.bound.get(node);
    const from = inside ? this.bound.get(up) : undefined;
    const local = mine && from ? mul(invert(from), mine) : mine && !inside && this.whole.has(node) ? mine : nodeMatrix(this.nodes[node] ?? {});
    const { t, r } = decompose(local);
    return { t, m: mul(translation(t), quatToMat(r)) };
  }

  /** The bones as they rest, made when first asked for */
  armature(rig: Rig): Armature {
    if (rig.data) return rig.data;
    const armature = this.blend.newArmature(rig.name);
    rig.data = armature;
    // Where the object is small its bones are long: they are drawn alike
    const size = Math.max(...decompose(nodeMatrix(this.nodes[rig.node ?? -1] ?? {})).s.map(Math.abs)) || 1;
    for (const i of rig.nodes) {
      const node = this.nodes[i] ?? {};
      const up = this.above.get(i);
      const parent = up === undefined ? undefined : rig.bones.get(up);
      const rest = this.rest(rig, i);
      const m = mul((up !== undefined && rig.rests.get(up)) || identity(), rest.m);
      const far = arr(node.children).flatMap((c) => (typeof c === 'number' && rig.nodes.has(c) ? [length(this.rest(rig, c).t)] : [])).filter((x) => x > 1e-6);
      const bone = newBone(++armature.last, numbered(typeof node.name === 'string' ? node.name : `Node_${i}`, (n) => armature.bones.some((b) => b.name === n)));
      bone.parent = parent?.id ?? 0;
      // As far as its nearest child, else as long as its parent, else as far as it is from the armature's origin
      const own = length(rest.t);
      bone.tail = [0, far.length ? Math.min(...far) / size : parent ? boneLength(parent) : (own > 1e-6 ? own : 1) / size, 0];
      layAlong(bone, mul(TO_BLENDER, m));
      armature.bones.push(bone);
      rig.bones.set(i, bone);
      rig.rests.set(i, m);
      if (isJson(node.extras)) this.left.add("bones' custom properties");
    }
    return armature;
  }

  /** Makes this the armature's object, its bones posed as their nodes are */
  pose(rig: Rig, o: Obj): void {
    rig.object = o;
    for (const [i, bone] of rig.bones) {
      const p = atRest({ bone: bone.id, rotationMode: 'QUATERNION' });
      placeAt(p, this.posed(rig, i, nodeMatrix(this.nodes[i] ?? {})));
      o.pose.push(p);
    }
  }
  /** What a bone's pose is when its node has a matrix */
  posed = (rig: Rig, node: number, m: Mat4): Mat4 => mul(invert(this.rest(rig, node).m), m);

  /** How a skin binds a mesh to its armature */
  binding(skin: number, rig: Rig): SkinBinding {
    this.armature(rig);
    const { joints, inverse } = this.skins[skin] ?? { joints: [], inverse: [] };
    return {
      names: joints.map((j) => rig.bones.get(j)?.name ?? ''),
      binds: joints.map((j, k) => toBlender(mul(rig.rests.get(j) ?? identity(), inverse[k] ?? identity())))
    };
  }
  rigOf = (skin: number): Rig | undefined => this.boneOf(this.skins[skin]?.joints[0] ?? -1);
}

/** Where an object that hangs on a bone is, from the end of the bone, when its node's matrix is this beside the joint's */
export const onBone = (bone: Bone, m: Mat4, back: Mat4): Mat4 => mul(mul(translation([0, -boneLength(bone), 0]), m), back);
