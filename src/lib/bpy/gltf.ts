// glTF export as Blender 5.3's exporter (io_scene_gltf2) writes it with the options the survey's scripts use: the
// same nodes, transforms (+Z up to +Y up), meshes split by material, corner normals, UV maps, materials from the
// Principled BSDF, skins, cameras, KHR_lights_punctual lights and extras from custom properties. The add-on
// (Apache-2.0) was read before this was written: NOTICE.txt
import { animator, everyCurve } from './animation';
import { partsOf } from './held';
import { driversOf } from './drivers';
import type { Bone } from './bones';
import type { ColorAttribute } from './colors';
import { curveToMesh } from './curve-mesh';
import { animationsJson, DEFAULT_ANIMATION, type AnimationOptions, type Trs } from './gltf-animation';
import { glb, range, Writer } from './gltf-buffer';
import { flat } from './flat';
import { materialJson, namesUvs, Textures, usedColors, type UvMaps } from './gltf-material';
import { DEFAULT_SKIN, influences, Rig, rigOf, TO_GLTF, type SkinOptions } from './gltf-skin';
import { arr, numOr, obj, type Json } from './gltfread';
import { at, decompose, det3, f32, identity, invert, mul, mulQuat, normalize, normalizeQuat, normalMatrix, quatToMat, scale, sub, transformDir, translation, type Mat4, type Quat, type Vec3 } from './math';
import { spots, spotted } from './instances';
import type { MeshData } from './mesh';
import type { OwnLight } from './own';
import { metaMesh } from './metaball';
import { instancedBeside, type Instanced } from './mod-nodes';
import { evaluatedSurface, materialSlots } from './modifiers';
import { triangulate } from './polyfill';
import { Rows } from './rows';
import { Armature, BpyError, Camera, Collection, copyInto, Curve, ID, Light, Material, Mesh, MetaBall, Obj, type Blend, type Image, type Scene } from './scene';
import { openedAt, type ShapeKey } from './shapes';
import { atOnce } from './stands';
import { plain, toBase64 } from './values';

export interface ExportOptions {
  format: 'GLB' | 'GLTF_SEPARATE' | 'GLTF_EMBEDDED';
  useSelection: boolean;
  useVisible: boolean;
  applyModifiers: boolean;
  yUp: boolean;
  cameras: boolean;
  lights: boolean;
  extras: boolean;
  /**
   * For the app's own readers, what Blender's exporter leaves out: the nodes of what objects show beside themselves say so
   * (COPY), the scene's camera comes before others, a camera says what it keeps sharp and a sun how wide it is, and an
   * object hidden everywhere is a node that does not show
   */
  own: boolean;
  copyright: string;
  materials: 'EXPORT' | 'PLACEHOLDER' | 'NONE';
  /** Metaballs go out as the mesh they show, which Blender's exporter leaves out */
  metaballs: boolean;
  /** AUTO: as their files are, the others as PNG. JPEG: those without alpha, at a quality from 0 to 1 */
  images: { format: 'AUTO' | 'JPEG' | 'NONE'; quality: number };
  normals: boolean;
  texcoords: boolean;
  lighting: LightingMode;
  /** null: no animations */
  animation: AnimationOptions | null;
  /** The nodes stand as at the current frame, not at frame 0 */
  currentFrame: boolean;
  skin: SkinOptions;
  /**
   * Shape keys as morph targets, with their normals, and their data only for the vertices that move. Whole: what a key
   * does with its vertex group and the key it is told from, which Blender's exporter leaves out
   */
  morph: { on: boolean; normals: boolean; sparse: boolean; whole: boolean };
  /** Which color attributes go out: first the material's, the active or a named one; then all; bare: also without a material */
  colors: { mode: 'MATERIAL' | 'ACTIVE' | 'NAME' | 'NONE'; name: string; all: boolean; bare: boolean };
}

/** Blender's export_import_convert_lighting_mode: glTF's lux and candela, the same without 683 lm/W, or Blender's numbers */
export type LightingMode = 'SPEC' | 'COMPAT' | 'RAW';
export const LIGHTING_MODES: LightingMode[] = ['SPEC', 'COMPAT', 'RAW'];

/** A light's glTF intensity per unit of its energy in Blender */
export function lightUnit(type: Light['type'], mode: LightingMode): number {
  return (mode === 'SPEC' ? 683 : 1) / (mode === 'RAW' || type === 'SUN' ? 1 : 4 * Math.PI);
}
/**
 * How much brighter an area light is straight ahead than a point light of its power. Its light goes one way only, less
 * of it the further to the side; within `spread` all of it is
 */
export function areaGain({ shape, size, sizeY, spread, normalize }: Light): number {
  const half = Math.min(spread, Math.PI) / 2;
  const surface = (shape === 'DISK' || shape === 'ELLIPSE' ? Math.PI / 4 : 1) * size * (shape === 'SQUARE' || shape === 'DISK' ? size : sizeY);
  return (4 / (1 - half / Math.tan(Math.max(half, 0.01)))) * (normalize ? 1 : surface);
}

export const DEFAULT_EXPORT: ExportOptions = {
  format: 'GLB',
  useSelection: false,
  useVisible: false,
  applyModifiers: false,
  yUp: true,
  metaballs: false,
  cameras: false,
  lights: false,
  extras: false,
  own: false,
  copyright: '',
  materials: 'EXPORT',
  images: { format: 'AUTO', quality: 0.75 },
  normals: true,
  texcoords: true,
  // Not Blender's default (SPEC): a sun of 3 would be 2049 lux, which viewers without exposure control show as white
  lighting: 'COMPAT',
  animation: DEFAULT_ANIMATION,
  currentFrame: false,
  skin: DEFAULT_SKIN,
  morph: { on: true, normals: true, sparse: true, whole: false },
  colors: { mode: 'MATERIAL', name: 'Color', all: true, bare: true }
};



/** Blender's round_if_near: a value within 1e-6 of the target becomes it */
const near = (v: number, t: number) => (Math.abs(v - t) < 1e-6 ? t : v);
const SQ = Math.SQRT1_2;
/** The rotation the exporter adds to cameras and lights for +Y up: -90° about X */
const CORRECTION: Quat = [SQ, -SQ, 0, 0];
const STILL: Trs = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };

/** What the main file's nodes say in their extras of an object that another shows: its own node is elsewhere */
export const COPY = 'bpy_instance';

/** An ID's custom properties as extras: not Blender's own, nor values that are not JSON */
function addExtras(json: Json, { props }: ID, opt: ExportOptions): void {
  const own = [...props].filter(([k]) => !k.startsWith('_') && k !== 'cycles');
  if (opt.extras && own.length) json.extras = { ...obj(json.extras), ...Object.fromEntries(own.map(([k, v]) => [k, plain(v)])) };
}

const swizzle = (v: Vec3, yUp: boolean): Vec3 => (yUp ? [v[0], v[2], -v[1]] : v);

export interface ExportedFile {
  /** '' for the main file, '.bin' for the separate buffer */
  suffix: '' | '.bin';
  bytes: Uint8Array;
}

/** What puts other materials in place of those of a mesh, on a copy of it with what they need */
export interface Dresser {
  /** Whether each object that has a mesh with these materials looks its own way */
  apart(slots: (Material | null)[]): boolean;
  dress(o: Obj, me: MeshData, slots: (Material | null)[]): { me: MeshData; slots: (Material | null)[] };
  /** The normals of a mesh's corners, worked out once: the meshes stay as they are while they are shown */
  normals(me: MeshData): Vec3[];
  /** The corners of a mesh by what they are of it, worked out once: the scene is exported again with other materials */
  corners(me: MeshData, of: string, make: () => Corners): Corners;
}
/** What the vertices of a primitive have, and which three each triangle is of */
export interface Corners {
  attributes: { name: string; data: Float32Array | Uint16Array | Uint8Array; type: 'VEC2' | 'VEC3' | 'VEC4'; normalized?: boolean }[];
  index: Uint16Array | Uint32Array;
  /** With shape keys: the vertex of the mesh each is, and what each key adds to its normal */
  moving: { vertices: number[]; turns: number[][] } | undefined;
}

/** Exports the scene; the main file's name is given for the separate buffer's URI, and what evaluates an object's modifiers */
export function exportGltf(blend: Blend, opt: ExportOptions, binName: string, evaluate = evaluatedSurface, drawn = new Map<Image, number>(), dresser?: Dresser): ExportedFile[] {
  const w = new Writer();
  // A camera or light is left out when cameras or lights are not exported, as Blender's exporter does: its children
  // become roots
  const inFile = (o: Obj): boolean => !(o.type === 'CAMERA' && !opt.cameras) && !(o.type === 'LIGHT' && !opt.lights);
  const hidden = opt.own ? hiddenOnes(blend) : new Set<Obj>();
  const shown = [...blend.visibleObjects(), ...hidden];
  // Blender's exporter goes down from the scene's objects without a parent, through every child: what hangs below an
  // object outside the scene is left out, and an object outside the scene below one of the scene is written
  const there = new Set(blend.sceneObjects());
  const top = (o: Obj): Obj => (o.parent ? top(o.parent) : o);
  const objects = [...there, ...blend.objects.filter((o) => !there.has(o))]
    .filter((o) => there.has(top(o)))
    .filter((o) => (!opt.useSelection || blend.viewLayer.selected.has(o)) && (!opt.useVisible || shown.includes(o)))
    .filter(inFile);
  /** Objects that are placed together, with the nodes made of them and of their bones: those of the scene, and then those of each collection an object shows */
  interface Scope {
    list: Obj[];
    has: Set<Obj>;
    nodes: Map<Obj | Bone, number>;
  }
  const scopeOf = (list: Obj[]): Scope => ({ list, has: new Set(list), nodes: new Map() });
  const main = scopeOf(objects);
  const scopes = [main];
  let scope = main;
  /** With those that are there only in the collections others show */
  const everything = new Set(objects);
  for (const o of everything) if (o.instanceType === 'COLLECTION') for (const x of o.instanceCollection?.allObjects() ?? []) everything.add(x);
  const nodes: Json[] = [];
  const meshes: Json[] = [];
  const materials: Json[] = [];
  const cameras: Json[] = [];
  const lights: Json[] = [];
  const used = new Set<string>();
  const materialIndex = new Map<Material, Map<string, number>>();
  const textures = new Textures((file) => w.bytes(file), used, drawn, opt.images.format === 'JPEG' ? opt.images : undefined);
  const meshCache = new Map<string, number>();
  /** What the geometry nodes of an object left beside its mesh */
  const instanced = new Map<Obj, Instanced>();
  /** The ids of the shape keys a mesh of the file has as morph targets, by its index */
  const morphs = new Map<number, number[]>();
  const axes = opt.yUp ? TO_GLTF : identity();
  const rigs = new Map([...everything].flatMap((o): [Obj, Rig][] => (o.data instanceof Armature ? [[o, new Rig(o, o.data, opt.skin.deforming)]] : [])));
  const skinned = new Map(opt.skin.on ? [...everything].flatMap((o): [Obj, Rig][] => [rigOf(o, rigs)].flatMap((rig) => (rig ? [[o, rig]] : []))) : []);
  /** Where an object stands, a camera or a light with the turn glTF gives it */
  const worldMatrix = (o: Obj): Mat4 => {
    let m = o.matrixWorld;
    // An object stands where the point of the collection it shows is
    if (o.instanceType === 'COLLECTION' && o.instanceCollection) m = mul(m, translation(scale(o.instanceCollection.instanceOffset, -1)));
    if ((o.type === 'CAMERA' && opt.cameras) || (o.type === 'LIGHT' && opt.lights)) m = mul(m, opt.yUp ? quatToMat(CORRECTION) : quatToMat([1, 0, 0, 0]));
    return m;
  };
  /** The nearest exported ancestor: a node's parent in the file */
  const exportedParent = (o: Obj): Obj | null => {
    let p = o.parent;
    while (p && !scope.has.has(p)) p = p.parent;
    return p;
  };

  /** The bone of its parent in the file that an object hangs on there */
  const heldBy = (o: Obj): Bone | undefined => {
    const rig = o.parent && rigs.get(o.parent);
    return rig && o.parentType === 'BONE' ? rig.nearest(rig.armature.bones.find((b) => b.name === o.parentBone)) : undefined;
  };

  const material = (m: Material, uvs: UvMaps): number => {
    const key = `${uvs.shown}${namesUvs(flat(m)) ? uvs.names.join('\0') : ''}`;
    const made = materialIndex.get(m) ?? new Map<string, number>();
    materialIndex.set(m, made);
    const have = made.get(key);
    if (have !== undefined) return have;
    const plain = opt.images.format === 'NONE';
    const seen = flat(m);
    const json = materialJson(plain ? withoutImages(seen) : seen, used, textures, uvs, opt.own);
    if (plain && seen.links.some((l) => l.from.idname === 'ShaderNodeTexImage' && l.toSocket === 'Alpha' && l.to === seen.surfaceBsdf())) json.alphaMode ??= 'BLEND';
    addExtras(json, m, opt);
    materials.push(json);
    made.set(key, materials.length - 1);
    return materials.length - 1;
  };

  const dressed = (o: Obj, me: MeshData, slots: (Material | null)[]) => dresser?.dress(o, me, slots) ?? { me, slots };

  const mesh = (o: Obj, me: Mesh): number | undefined => {
    const own = materialSlots(o, me.data);
    const rig = skinned.get(o);
    const mods = opt.applyModifiers && o.modifiers.some((m) => m.showViewport && !(opt.skin.on && m.type === 'ARMATURE'));
    const key = `${blend.meshes.indexOf(me)}|${own.map((s) => (s ? blend.materials.indexOf(s) : -1)).join(',')}|${mods || rig || dresser?.apart(own) ? blend.objects.indexOf(o) : ''}`;
    const have = meshCache.get(key);
    if (have !== undefined) return have;
    const evaluated = mods || (opt.morph.whole && me.data.shapes.length) ? evaluate(o, me, !opt.skin.on) : me.data;
    const beside = mods ? instancedBeside(evaluated) : undefined;
    if (beside && !rig) instanced.set(o, beside);
    const { me: data, slots } = dressed(o, evaluated, materialSlots(o, evaluated));
    /** The mesh at one of its shape keys. A skin moves its vertices from where they stand in the world */
    const placed = (key?: ShapeKey): MeshData => {
      const at = openedAt(data, key);
      if (!rig) return at;
      const out = at.copy();
      const world = o.matrixWorld;
      const turn = normalMatrix(world);
      const normals = opt.normals ? out.cornerNormals().map((n) => normalize(transformDir(turn, n))) : undefined;
      out.transform(world);
      if (normals) out.setNormals(normals);
      if (det3(world) < 0) out.flipFaces();
      return out;
    };
    const [first, ...others] = opt.morph.on ? data.shapes : [];
    const keys = others.filter((k) => !k.mute);
    const still = placed(first);
    const prims = primitives(still, slots, opt, w, material, rig && influences(data, rig, opt.skin.most), keys.map(placed), still === data ? dresser : undefined);
    if (!prims.length) return undefined;
    const json: Json = { name: me.name, primitives: prims };
    addExtras(json, me, opt);
    if (keys.length) {
      json.weights = keys.map((k) => k.value);
      json.extras = { ...obj(json.extras), targetNames: keys.map((k) => k.name) };
      morphs.set(meshes.length, keys.map((k) => k.id));
    }
    meshes.push(json);
    meshCache.set(key, meshes.length - 1);
    return meshes.length - 1;
  };

  /** By name, but the scene's camera, and what it hangs on, before all others */
  const leading = new Set<Obj>();
  for (let o = opt.own ? blend.scene.camera : null; o; o = o.parent) leading.add(o);
  const inTurn = (a: Obj, b: Obj): number => Number(leading.has(b)) - Number(leading.has(a)) || byName(a, b);

  const trsOf = (m: Mat4, turned: boolean): Trs => {
    const { t, r, s } = decompose(m);
    const q = normalizeQuat(r);
    return turned ? { translation: swizzle(t, true), rotation: [q[1], q[3], -q[2], q[0]], scale: [s[0], s[2], s[1]] } : { translation: t, rotation: [q[1], q[2], q[3], q[0]], scale: s };
  };
  /** Where the node of a mesh that bones move is: it does not move, so it stands where its parent's does */
  const nodeMatrix = (o: Obj, own = worldMatrix): Mat4 => {
    if (!skinned.has(o)) return own(o);
    const parent = exportedParent(o);
    const bone = heldBy(o);
    return parent ? ((bone && rigs.get(parent)?.place(bone, true)) ?? nodeMatrix(parent, own)) : identity();
  };
  /** Where an object's node is, or that of a bone it poses, from its parent's in the file. A bone keeps Blender's axes */
  const trs = (o: Obj, bone?: Bone, own = worldMatrix, posed = true): Trs => {
    const rig = rigs.get(o);
    if (rig && bone) {
      const above = rig.above(bone);
      const from = above ? invert(rig.place(above, posed)) : mul(axes, invert(o.matrixWorld));
      return trsOf(mul(from, rig.place(bone, posed)), false);
    }
    const parent = exportedParent(o);
    const by = heldBy(o);
    const held = by && parent && rigs.get(parent)?.place(by, true);
    if (held) return trsOf(mul(mul(invert(held), worldMatrix(o)), invert(axes)), false);
    return trsOf(parent ? mul(invert(nodeMatrix(parent, own)), worldMatrix(o)) : worldMatrix(o), opt.yUp);
  };

  /** Where a node is as it moves. Blender tells a bone's turn from its rest: another one only where uneven scales above the bone shear it */
  const moved = (o: Obj, bone?: Bone): Trs => {
    const own = (parent: Obj) => parent.matrixWorld;
    const now = trs(o, bone, own);
    if (!bone) return now;
    const rig = rigs.get(o);
    const above = rig?.above(bone);
    if (!rig || !above) return now;
    const still = mul(invert(rig.place(above, false)), rig.place(bone, false));
    const turn = decompose(mul(invert(still), mul(invert(rig.place(above, true)), rig.place(bone, true)))).r;
    const [w, x, y, z] = normalizeQuat(mulQuat(normalizeQuat(decompose(still).r), normalizeQuat(turn)));
    return { ...now, rotation: [x, y, z, w] };
  };

  // Blender reads the nodes' places at frame 0, and leaves the objects as they are at the current frame
  const animated = blend.actions.some((a) => a.slots.some((x) => x.curves?.length)) || blend.animated.some((o) => driversOf(o).length);
  const now = blend.scene.frameCurrent + blend.scene.subframe;
  if (animated) animator(blend)(opt.currentFrame ? now : 0);

  /** A node with its place, whose children come before it */
  const placed = (node: Json, { translation, rotation, scale }: Trs): Json => {
    const T = translation.map((x) => near(x, 0));
    const R = rotation.map((x, i) => near(x, i === 3 ? 1 : 0));
    const S = scale.map((x) => near(x, 1));
    if (R.some((x, i) => x !== (i === 3 ? 1 : 0))) node.rotation = R;
    if (S.some((x) => x !== 1)) node.scale = S;
    if (T.some((x) => x !== 0)) node.translation = T;
    return node;
  };
  const addNode = (node: Json, trs: Trs, of: Obj | Bone, children: () => number[]): number => {
    nodes.push(placed(node, trs));
    const index = nodes.length - 1;
    scope.nodes.set(of, index);
    const kids = children();
    if (kids.length) node.children = kids;
    return index;
  };
  const childrenOf = (o: Obj, bone?: Bone): number[] => {
    const rig = rigs.get(o);
    return [
      // Those an object spreads over its mesh are there only
      ...(spreads(o) ? [] : scope.list.filter((c) => exportedParent(c) === o && heldBy(c) === bone).sort(inTurn).map((c) => makeNode(c))),
      ...(rig?.bones.filter((b) => rig.above(b) === bone) ?? []).map((b) => addNode({ name: b.name }, trs(o, b, worldMatrix, !opt.skin.rest), b, () => childrenOf(o, b)))
    ];
  };
  const spreads = (o: Obj): boolean => (o.instanceType === 'VERTS' || o.instanceType === 'FACES') && o.data instanceof Mesh;
  /** What an object shows beside itself, under its node */
  const shownBy = (o: Obj): number[] => {
    const outer = scope;
    /** The nodes of others in a scope of their own */
    const within = (list: Obj[], make: () => number[]): number[] => {
      if (nodes.length > MOST_NODES) throw new BpyError('RuntimeError', `What "${o.name}" and others show makes more than ${MOST_NODES} objects`);
      scope = scopeOf(list);
      scopes.push(scope);
      const made = make();
      scope = outer;
      return made;
    };
    if (o.instanceType === 'COLLECTION' && o.instanceCollection) {
      const list = o.instanceCollection.allObjects().filter(inFile);
      return within(list, () => list.filter((c) => !exportedParent(c)).sort(byName).map((c) => makeNode(c)));
    }
    if (!spreads(o) || !(o.data instanceof Mesh)) return [];
    const below = (of: Obj): Obj[] => outer.list.filter((c) => c.parent === of).flatMap((c) => [c, ...below(c)]);
    const all = below(o);
    const own = invert(worldMatrix(o));
    return spots(o, evaluate(o, o.data, true)).flatMap((spot) => all.flatMap((c) => within([c], () => [makeNode(c, trsOf(mul(own, spotted(worldMatrix(c), spot)), opt.yUp))])));
  };
  // What a curve or a metaball makes, a camera or a light, made once for all that show it
  const made = new Map<Obj, number>();
  const once = (o: Obj, make: () => number): number => {
    const index = made.get(o) ?? make();
    made.set(o, index);
    return index;
  };
  /** Not Blender's exporter, which leaves them out: the instances geometry nodes make, each a node under the object's, and those that show the same thing share its mesh */
  const instanceNodes = (o: Obj): number[] => {
    const shown = instanced.get(o);
    if (!shown) return [];
    const made = shown.meshes.map(({ mesh: me, object }, k) => {
      if (object?.data instanceof Mesh && !skinned.has(object)) return mesh(object, object.data);
      const one = dressed(o, me, me.slots ?? []);
      const prims = primitives(one.me, one.slots, opt, w, material);
      return prims.length ? meshes.push({ name: `${o.name} instance ${k}`, primitives: prims }) - 1 : undefined;
    });
    return shown.all.flatMap((x) => {
      const mi = made[x.mesh];
      return mi === undefined ? [] : [nodes.push(placed({ name: 'GN Instance', mesh: mi, ...(opt.own && { extras: { [COPY]: true } }) }, trsOf(x.matrix, opt.yUp))) - 1];
    });
  };
  /** place: where it is from the node above, when it is not where the scene has it */
  const makeNode = (o: Obj, place?: Trs): number => {
    const node: Json = { name: o.name };
    if (o.data instanceof Mesh && !(spreads(o) && !o.showInstancerForRender)) {
      const mi = mesh(o, o.data);
      if (mi !== undefined) node.mesh = mi;
    }
    // A curve goes out as the mesh it makes, named after the curve, as Blender's exporter does
    if (o.data instanceof Curve || (o.data instanceof MetaBall && opt.metaballs)) {
      const { data } = o;
      const mi = once(o, () => {
        // The geometry nodes of a curve or text object come with its modifiers, as a mesh's do
        const made = data instanceof Curve ? (opt.applyModifiers ? evaluate(o, data) : curveToMesh(data)) : metaMesh(o, blend);
        const beside = instancedBeside(made);
        if (beside) instanced.set(o, beside);
        const one = dressed(o, made, materialSlots(o, made));
        const prims = primitives(one.me, one.slots, opt, w, material);
        return prims.length ? meshes.push({ name: data.name, primitives: prims }) - 1 : -1;
      });
      if (mi >= 0) node.mesh = mi;
    }
    if (o.data instanceof Camera && opt.cameras) {
      const { data } = o;
      node.camera = once(o, () => cameras.push(cameraJson(data, blend, opt)) - 1);
    }
    if (o.data instanceof Light && opt.lights) {
      const l = lightJson(o.data, opt);
      if (l) {
        if (opt.own && o.data.type === 'SUN') l.extras = { angularDiameter: (o.data.angle * 180) / Math.PI };
        node.extensions = { KHR_lights_punctual: { light: once(o, () => lights.push(l) - 1) } };
        used.add('KHR_lights_punctual');
      }
    }
    addExtras(node, o, opt);
    const over = exportedParent(o);
    if (hidden.has(o) && !(over && hidden.has(over))) {
      node.extensions = { ...obj(node.extensions), KHR_node_visibility: { visible: false } };
      used.add('KHR_node_visibility');
    }
    if (opt.own && scope !== main) node.extras = { ...obj(node.extras), [COPY]: true };
    return addNode(node, place ?? (skinned.has(o) ? STILL : trs(o)), o, () => [...(place ? [] : childrenOf(o)), ...shownBy(o), ...instanceNodes(o)]);
  };
  const roots = atOnce(() => objects.filter((o) => !exportedParent(o)).sort(inTurn).map((o) => makeNode(o)));
  // Which node a camera keeps sharp is known when all are made
  if (opt.own) for (const [o, i] of main.nodes) {
    const focus = o instanceof Obj && o.data instanceof Camera && o.data.focusObject ? main.nodes.get(o.data.focusObject) : undefined;
    const camera = cameras[numOr(nodes[i]?.camera, -1)];
    if (camera && focus !== undefined) camera.extras = { ...obj(camera.extras), focusOn: focus };
  }

  const skins: Json[] = [];
  for (const { nodes: nodeOf } of opt.skin.on ? scopes : []) for (const [o, rig] of rigs) {
    if (!nodeOf.has(o)) continue;
    const joints = rig.bones.map((b) => nodeOf.get(b));
    if (rig.still) {
      const [, x, y, z] = CORRECTION;
      nodes.push({ name: 'neutral_bone', ...(opt.yUp && { rotation: [x, y, z, CORRECTION[0]] }) });
      joints.push(nodes.length - 1);
      const node = nodes[nodeOf.get(o) ?? -1];
      if (node) node.children = [...arr(node.children), nodes.length - 1];
    }
    if (!joints.length) continue;
    skins.push({ inverseBindMatrices: w.samples(rig.bindings(axes), 'MAT4'), joints, name: o.name });
    for (const [mesh, by] of skinned) {
      const node = nodes[nodeOf.get(mesh) ?? -1];
      if (by === rig && node?.mesh !== undefined) node.skin = skins.length - 1;
    }
  }

  /** Whether curves, drivers or constraints move an object's node: its own, or those of what the file has not above it. A skin's node stays */
  const moves = (o: Obj): boolean => {
    if (skinned.has(o)) return false;
    for (let x: Obj | null = o; x; x = x.parent) {
      if (x !== o && main.has.has(x) && !skinned.has(x)) return false;
      if (x.constraints.some((c) => c.bone === undefined) || [...everyCurve(x), ...driversOf(x)].some((c) => partsOf(c.path).bone === undefined)) return true;
    }
    return false;
  };
  const animations = animated && opt.animation ? animationsJson(blend, opt.animation, [...objects].sort(byName), {
    node: (o, bone) => main.nodes.get(bone ?? o),
    // Blender's exporter leaves out the turn of a camera or light above an animated node
    trs: moved,
    joints: (o) => rigs.get(o)?.bones ?? [],
    moves,
    weights: (o) => {
      const { data } = o;
      const ids = morphs.get(numOr(nodes[main.nodes.get(o) ?? -1]?.mesh, -1));
      return data instanceof Mesh && ids ? () => ids.map((id) => data.data.shapes.find((k) => k.id === id)?.value ?? 0) : undefined;
    },
    store: (v, type) => w.samples(v, type)
  }) : [];
  // The nodes of those in the collections others show move with them
  if (scopes.length > 1) {
    const of = new Map([...main.nodes].map(([o, node]) => [node, o]));
    const copies = (node: number): number[] => {
      const o = of.get(node);
      const above = o instanceof Obj ? exportedParent(o) : null;
      return o ? scopes.slice(1).flatMap((s) => (!above || s.has.has(above) ? (s.nodes.get(o) ?? []) : [])) : [];
    };
    for (const a of animations) a.channels = arr(a.channels).flatMap((c) => [c, ...copies(numOr(obj(obj(c).target).node, -1)).map((node) => ({ ...obj(c), target: { ...obj(obj(c).target), node } }))]);
  }
  if (animated) animator(blend)(now);

  const scene: Json = { name: blend.scene.name, nodes: roots };
  addExtras(scene, blend.scene, opt);
  const gltf: Json = { asset: { generator: 'Khronos glTF Blender I/O v5.3.43', version: '2.0', ...(opt.copyright && { copyright: opt.copyright }) } };
  if (used.size) gltf.extensionsUsed = [...used];
  if (used.has('EXT_texture_webp')) gltf.extensionsRequired = ['EXT_texture_webp'];
  if (lights.length) gltf.extensions = { KHR_lights_punctual: { lights } };
  gltf.scene = 0;
  gltf.scenes = [scene];
  gltf.nodes = nodes;
  if (animations.length) gltf.animations = animations;
  if (cameras.length) gltf.cameras = cameras;
  if (materials.length) gltf.materials = materials;
  if (meshes.length) gltf.meshes = meshes;
  if (skins.length) gltf.skins = skins;
  for (const k of ['textures', 'samplers', 'images'] as const) if (textures[k].length) gltf[k] = textures[k];
  // One file holds it all: the buffer is then put straight into that
  const bin = opt.format === 'GLB' ? undefined : w.buffer();
  if (w.accessors.length) {
    gltf.accessors = w.accessors;
    gltf.bufferViews = w.bufferViews;
    const uri = opt.format === 'GLTF_EMBEDDED' ? `data:application/octet-stream;base64,${bin ? toBase64(bin) : ''}` : binName;
    gltf.buffers = [bin ? { byteLength: w.size, uri } : { byteLength: w.size }];
  }
  const json = new TextEncoder().encode(JSON.stringify(gltf));
  if (opt.format === 'GLTF_EMBEDDED') return [{ suffix: '', bytes: json }];
  if (opt.format === 'GLTF_SEPARATE') return w.accessors.length && bin ? [{ suffix: '', bytes: json }, { suffix: '.bin', bytes: bin }] : [{ suffix: '', bytes: json }];
  return [{ suffix: '', bytes: glb(json, w.accessors.length ? w : undefined) }];
}

/** Objects that no view and no render shows, for themselves and not as tools of others: those with something to show, and what is hidden above them */
function hiddenOnes(blend: Blend): Set<Obj> {
  const seen = new Set(blend.visibleObjects());
  const above = new Set<Obj>();
  for (const o of seen) for (let p = o.parent; p; p = p.parent) above.add(p);
  const tools = new Set<unknown>(blend.objects.flatMap((o) => o.modifiers.flatMap((m) => [...m.settings.values()].flatMap((v): unknown[] => (v instanceof Collection ? v.allObjects() : [v])))));
  const could = new Set(blend.sceneObjects().filter((o) => o.hideViewport && o.hideRender && !above.has(o) && !tools.has(o)));
  const out = new Set<Obj>();
  for (const o of could) if (o.data) for (let x: Obj | null = o; x && could.has(x); x = x.parent) out.add(x);
  return out;
}

/** More nodes than any scene has: a few objects that show one another's collections may stand for millions */
const MOST_NODES = 300_000;

const byName = (a: Obj, b: Obj) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

const NONE: Vec3 = [0, 0, 0];
/** The mesh's primitives, one per material slot used, its corners shared where position, normal and UVs agree. Targets: the same mesh with its vertices where its shape keys have them */
function primitives(me: MeshData, slots: (Material | null)[], opt: ExportOptions, w: Writer, material: (m: Material, uvs: UvMaps) => number, skin: { joint: number; weight: number }[][] = [], targets: MeshData[] = [], dresser?: Dresser): Json[] {
  if (!me.faceCount) return [];
  let shading: Vec3[] | undefined;
  const normals = (): Vec3[] => (shading ??= opt.normals ? (dresser?.normals(me) ?? me.cornerNormals()) : []);
  const uvLayers = opt.texcoords ? me.uvLayers : [];
  // What each target adds to a vertex and to the normal of a corner
  const moves = targets.map(({ co }) => co.map((x, i) => x - at(me.co, i)));
  const turns = opt.normals && opt.morph.normals ? targets.map((t) => t.cornerNormals().map((n, l): Vec3 => sub(n, normals()[l] ?? n))) : [];
  const groups = new Map<number, number[]>();
  for (let f = 0; f < me.faceCount; f++) {
    // A face's material index past the last slot takes the last one, as Blender draws it
    const mi = slots.length ? Math.min(Math.max(at(me.materialIndex, f), 0), slots.length - 1) : 0;
    const g = groups.get(mi);
    if (g) g.push(f);
    else groups.set(mi, [f]);
  }
  const out: Json[] = [];
  for (const [mi, faces] of [...groups].sort((a, b) => a[0] - b[0])) {
    const m = opt.materials === 'EXPORT' ? slots[mi] : null;
    const shown = shownColors(me, m ?? null, opt);
    // The joints that move a vertex, and how much each does
    const width = skin[0]?.length ?? 0;
    // What a corner has, each different one once: its place, and with targets its vertex, as those of one place may part; its normal, UVs and colors, joints and how much each moves it, and the targets' turns
    const sizes = [3, targets.length ? 1 : 0, opt.normals ? 3 : 0, uvLayers.length * 2, shown.list.length * 4, width * 2, turns.length * 3];
    const [, , normalAt = 0, uvAt = 0, colorAt = 0, skinAt = 0, turnAt = 0, size = 0] = [0, ...sizes].map((_, i, all) => all.slice(0, i + 1).reduce((a, b) => a + b));
    const make = (): Corners => {
      const rows = new Rows(size, faces.length);
      const all = normals();
      const index = new Uint32Array(faces.reduce((n, f) => n + Math.max(0, at(me.loopTotal, f) - 2) * 3, 0));
      let corner = 0;
      const { co, loopVert } = me;
      const { yUp } = opt;
      let { floats } = rows;
      let i = 0;
      const put = (x: number, y: number, z: number): void => {
        floats[i++] = x;
        floats[i++] = yUp ? z : y;
        floats[i++] = yUp ? -y : z;
      };
      for (const f of faces) for (const l of triangulate(me, f)) {
        const v = loopVert[l] ?? 0;
        ({ floats } = rows);
        i = rows.next;
        put(co[v * 3] ?? 0, co[v * 3 + 1] ?? 0, co[v * 3 + 2] ?? 0);
        if (targets.length) rows.ints[i++] = v;
        if (opt.normals) {
          const n = all[l] ?? NONE;
          put(n[0], n[1], n[2]);
        }
        for (const { uv } of uvLayers) {
          floats[i++] = uv[l * 2] ?? 0;
          floats[i++] = 1 - (uv[l * 2 + 1] ?? 0);
        }
        for (const a of shown.list) for (let c = 0; c < 4; c++) floats[i++] = a.v[(a.domain === 'POINT' ? v : l) * 4 + c] ?? 0;
        for (const x of skin[v] ?? []) {
          floats[i++] = x.joint;
          floats[i++] = x.weight;
        }
        for (const t of turns) put(...(t[l] ?? NONE));
        index[corner++] = rows.keep();
      }
      /** Some numbers of each row; adding 0 makes −0 the 0 it equals */
      const part = (from: number, n: number): Float32Array => {
        const all = rows.part(from, n);
        for (let i = 0; i < all.length; i++) all[i] = (all[i] ?? 0) + 0;
        return all;
      };
      const attributes: Corners['attributes'] = [{ name: 'POSITION', data: part(0, 3), type: 'VEC3' }];
      if (opt.normals) attributes.push({ name: 'NORMAL', data: part(normalAt, 3), type: 'VEC3' });
      uvLayers.forEach((_, i) => attributes.push({ name: `TEXCOORD_${i}`, data: part(uvAt + i * 2, 2), type: 'VEC2' }));
      // The color the material uses goes first and in full, white when it uses none; the rest follow with 16 bits
      if (shown.first === 'white') attributes.push({ name: 'COLOR_0', data: new Uint8Array(rows.count * 4).fill(255), type: 'VEC4', normalized: true });
      shown.list.forEach((_, i) => {
        const name = `COLOR_${i + (shown.first === 'white' || shown.first === 'missing' ? 1 : 0)}`;
        attributes.push(shown.first === 'rgb' && i === 0 ? { name, data: part(colorAt, 3), type: 'VEC3' } : { name, data: Uint16Array.from(part(colorAt + i * 4, 4), (x) => Math.round(Math.min(1, Math.max(0, x)) * 65535)), type: 'VEC4', normalized: true });
      });
      for (let i = 0; i < width / 4; i++) {
        const pairs = part(skinAt + i * 8, 8);
        const joints = pairs.filter((_, k) => k % 2 === 0);
        attributes.push({ name: `JOINTS_${i}`, data: joints.some((k) => k > 255) ? Uint16Array.from(joints) : Uint8Array.from(joints), type: 'VEC4' }, { name: `WEIGHTS_${i}`, data: pairs.filter((_, k) => k % 2), type: 'VEC4' });
      }
      const three = index.subarray(0, corner);
      return {
        attributes, index: rows.count < 65536 ? new Uint16Array(three) : three,
        moving: targets.length ? { vertices: Array.from({ length: rows.count }, (_, row) => rows.ints[row * size + 3] ?? 0), turns: turns.map((_, t) => Array.from(part(turnAt + t * 3, 3))) } : undefined
      };
    };
    const { attributes, index, moving } = dresser?.corners(me, `${mi} ${shown.first} ${shown.list.map((a) => a.name).join('\0')}`, make) ?? make();
    const prim: Json = {
      attributes: Object.fromEntries(attributes.map(({ name, data, type, normalized }) => [name, w.vertices(data, type, name === 'POSITION' ? range(data, 3) : normalized ? { normalized } : undefined)])),
      indices: w.indices(index)
    };
    if (moving) prim.targets = moves.map((move, t) => {
      const moved = moving.vertices.flatMap((v) => swizzle([at(move, v * 3), at(move, v * 3 + 1), at(move, v * 3 + 2)], opt.yUp).map((x) => f32(x) + 0));
      const turn = moving.turns[t];
      return { POSITION: w.changes(moved, opt.morph.sparse, range(moved, 3)), ...(turn && { NORMAL: w.changes(turn, opt.morph.sparse) }) };
    });
    if (m) prim.material = material(m, { names: me.uvLayers.map((l) => l.name), shown: Math.max(0, me.renderUv) });
    out.push(prim);
  }
  return out;
}

/**
 * The color attributes a primitive takes, and what its first one is: the material's color, white where the material
 * uses none, missing when it names one the mesh lacks, or any (all alike)
 */
function shownColors(me: MeshData, m: Material | null, opt: ExportOptions): { list: ColorAttribute[]; first: 'rgb' | 'white' | 'missing' | 'any' } {
  const { mode, name, all, bare } = opt.colors;
  if (!me.colors.length || mode === 'NONE' || (!m && !bare)) return { list: [], first: 'any' };
  // Blender takes the one renders show, not the one being edited
  const active = me.colors[me.renderColor];
  const uses = m && usedColors(flat(m));
  const named = (n: string | undefined) => me.colors.find((c) => c.name === n);
  const main = mode === 'ACTIVE' ? active : mode === 'NAME' ? (named(name) ?? (uses ? undefined : active)) : !uses || uses.color === '' ? active : named(uses.color);
  // A material that takes only its alpha from an attribute shows no color of one
  const none = uses && (!main || (uses.alpha && uses.color === undefined));
  const list = [...(main && !none ? [main] : []), ...(all ? me.colors.filter((c) => none || c !== main) : [])];
  const first = none ? (mode === 'MATERIAL' && uses.color !== undefined ? 'missing' : 'white') : uses && mode === 'MATERIAL' && !uses.alpha ? 'rgb' : 'any';
  return { list, first: none && !all ? 'any' : first };
}

function cameraJson(c: Camera, blend: Blend, opt: ExportOptions): Json {
  const s = blend.scene;
  const width = s.pixelAspectX * s.resolutionX;
  const height = s.pixelAspectY * s.resolutionY;
  const json: Json = { name: c.name };
  if (c.type === 'ORTHO') {
    const sq = Math.max(width, height);
    json.orthographic = { xmag: (c.orthoScale * (width / sq)) / 2, ymag: (c.orthoScale * (height / sq)) / 2, zfar: c.clipEnd, znear: c.clipStart };
    json.type = 'orthographic';
  } else {
    json.perspective = { aspectRatio: width / height, yfov: yfov(c, width, height), zfar: c.clipEnd, znear: c.clipStart };
    json.type = 'perspective';
  }
  addExtras(json, c, opt);
  if (opt.own && (c.useDof || c.focusDistance !== NEW_FOCUS)) json.extras = { ...obj(json.extras), fStop: c.useDof ? c.fStop : 0, focusDistance: c.focusDistance };
  return json;
}
/** How far a new camera is set, which says nothing of the scene */
const NEW_FOCUS = new Camera().focusDistance;

/** A material without its images, as the exporter has it: a color input has its own value, and a number is 1 */
function withoutImages(m: Material): Material {
  const plain = copyInto(m, new Material());
  plain.name = m.name;
  plain.links = plain.links.filter((l) => {
    if (l.from.idname !== 'ShaderNodeTexImage') return true;
    if (typeof l.to.inputs.get(l.toSocket) === 'number') l.to.inputs.set(l.toSocket, 1);
    return false;
  });
  return plain;
}

/** The exporter's yfov_blender_to_gltf */
function yfov(c: Camera, width: number, height: number): number {
  const { sensor, across } = sensorOf(c, width, height);
  const angle = 2 * Math.atan(sensor / 2 / c.lens);
  return across ? 2 * Math.atan(Math.tan(angle * 0.5) / (width / height)) : angle;
}
/** The lens that gives a camera that angle in the scene's picture */
export function lensOf(c: Camera, s: Scene, angle: number): number {
  const [width, height] = [s.pixelAspectX * s.resolutionX, s.pixelAspectY * s.resolutionY];
  const { sensor, across } = sensorOf(c, width, height);
  return sensor / 2 / (Math.tan(angle / 2) * (across ? width / height : 1));
}
/** The side of the sensor that its angle is told of, and whether that angle is the picture's from side to side */
function sensorOf(c: Camera, width: number, height: number): { sensor: number; across: boolean } {
  const across = c.sensorFit === 'AUTO' ? width >= height : c.sensorFit === 'HORIZONTAL';
  return { sensor: c.sensorFit === 'VERTICAL' ? c.sensorHeight : c.sensorWidth, across };
}

/**
 * glTF has no area lights, and Blender's exporter leaves them out: in the app's own files one is a spot as wide, which
 * lights what is not near it the same, with what it is in its extras (own.ts OwnLight)
 */
function lightJson(l: Light, { lighting: mode, own }: ExportOptions): Json | undefined {
  if (l.type === 'AREA') {
    if (!own) return undefined;
    const { shape, size, sizeY, normalize } = l;
    const spot = { innerConeAngle: 0, outerConeAngle: Math.max(l.spread / 2, 0.01) };
    return { color: [...l.color], intensity: l.energy * lightUnit(l.type, mode) * areaGain(l) * 2 ** l.exposure, spot, type: 'spot', ...(l.useCustomDistance && { range: l.cutoffDistance }), name: l.name, extras: { area: { shape, size, sizeY, normalize } } satisfies OwnLight };
  }
  const type = l.type === 'SUN' ? 'directional' : l.type === 'SPOT' ? 'spot' : 'point';
  const intensity = l.energy * lightUnit(l.type, mode) * 2 ** l.exposure;
  const json: Json = { color: [...l.color], intensity };
  // How wide a lamp is, which softens its shadows
  if (own && l.type !== 'SUN' && l.shadowSoftSize > 0) json.extras = { radius: l.shadowSoftSize } satisfies OwnLight;
  if (l.type === 'SPOT') {
    const outer = l.spotSize / 2;
    json.spot = { innerConeAngle: outer - outer * l.spotBlend, outerConeAngle: outer };
  }
  json.type = type;
  if (l.useCustomDistance && l.type !== 'SUN') json.range = l.cutoffDistance;
  json.name = l.name;
  return json;
}
