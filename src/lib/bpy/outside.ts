// What another tool changed in the glTF of a blend, put into the blend: the glTF's parts are told by their names, what
// they were by the fingerprints taken when it was written. What the glTF does not say of an object stays as it is
import { parentOf as parentBone, poseOf, restMatrix } from './bones';
import { changeMaterial } from './change-material';
import { COPY, lensOf } from './gltf';
import { nodeMatrix } from './gltf-node';
import { TO_GLTF, toBlender } from './gltf-skin';
import { arr, fingerprint, isJson, numOr, obj, type GltfFile, type Json } from './gltfread';
import { importGltf, importLight, takeFocus, UNCORRECT, WHOLE } from './importer';
import { Materials } from './import-material';
import { importMesh } from './import-mesh';
import { at, f32, identity, invert, mul, translation, type Mat4 } from './math';
import { placeAt } from './placed';
import { Armature, Blend, Camera, copyInto, Light, Mesh, type Obj, type Scene } from './scene';

/** What was changed and is not kept, by the name of what it is of */
export interface Untaken {
  /** added: of what was added; name says what of it. copy: an object as another shows it. place: something else moves it. motion: what moves it is no curve */
  what: 'mesh' | 'added' | 'copy' | 'place' | 'material' | 'motion';
  name: string;
  why?: string;
}

const isCopy = (n: Json): boolean => obj(n.extras)[COPY] === true;
/** The bones among the nodes, by their skin: each skin has the name of the object that poses it */
export function jointsOf(file: GltfFile): Map<number, { rig: string; name: string }> {
  const nodes = arr(file.json.nodes).map(obj);
  return new Map(arr(file.json.skins).flatMap((s) => arr(obj(s).joints).map((j): [number, { rig: string; name: string }] => [Number(j), { rig: String(obj(s).name), name: String(nodes[Number(j)]?.name) }])));
}
/** The nodes that are objects of the blend: neither bones nor what objects show beside themselves. The first of a name is the one */
export function objectNodes(file: GltfFile, joints: Map<number, unknown>): { named: Map<string, number>; second: number[] } {
  const named = new Map<string, number>();
  const second: number[] = [];
  arr(file.json.nodes).map(obj).forEach((n, i) => {
    if (joints.has(i) || isCopy(n)) return;
    if (named.has(String(n.name))) second.push(i);
    else named.set(String(n.name), i);
  });
  return { named, second };
}
const parentsOf = (file: GltfFile): Map<number, number> => new Map(arr(file.json.nodes).flatMap((n, i) => arr(obj(n).children).flatMap((c): [number, number][] => (typeof c === 'number' ? [[c, i]] : []))));
const worldOf = (file: GltfFile, parents: Map<number, number>, i: number): Mat4 => {
  const p = parents.get(i);
  const m = nodeMatrix(obj(arr(file.json.nodes)[i]));
  return p === undefined ? m : mul(worldOf(file, parents, p), m);
};
/** Where what a node hangs on stands */
export function worldAbove(file: GltfFile, i: number): Mat4 {
  const parents = parentsOf(file);
  const p = parents.get(i);
  return p === undefined ? identity() : worldOf(file, parents, p);
}
const shows = (n: Json): boolean => obj(obj(n.extensions).KHR_node_visibility).visible !== false;

/** What each glTF part was, by name: how nodes stand and what they hold, mesh geometry, materials, what the scene says */
export function fingerprints(file: GltfFile, { meshes = true } = {}): Json {
  const joints = jointsOf(file);
  const all = arr(file.json.nodes).map(obj);
  const { named } = objectNodes(file, joints);
  const parents = parentsOf(file);
  const bones: Json = {};
  for (const [i, { rig, name }] of joints) bones[rig] = { ...obj(bones[rig]), [name]: trsKey(all[i] ?? {}) };
  const held = [...named].flatMap(([name, i]): [string, Json][] => {
    const parts = partsOf(file, i, parents);
    return Object.keys(parts).length ? [[name, parts]] : [];
  });
  const copies = copiesOf(file);
  // One material may be several of its name, for objects with other UV maps
  const materials: Record<string, unknown> = {};
  for (const m of arr(file.json.materials).map(obj)) {
    const [name, json] = [String(m.name), JSON.stringify(m)];
    const had = materials[name];
    materials[name] = had === undefined ? json : [had, json].flat();
  }
  return {
    nodes: Object.fromEntries([...named].map(([name, i]) => [name, trsKey(all[i] ?? {})])),
    ...(meshes && { meshes: meshKeys(file) }),
    materials,
    ...(joints.size && { bones }),
    held: Object.fromEntries(held),
    ...(copies.length && { copies }),
    extras: sceneExtras(file)
  };
}
/** What a node holds beside its mesh, each as it is told in the glTF */
function partsOf(file: GltfFile, i: number, parents: Map<number, number>): Json {
  const nodes = arr(file.json.nodes).map(obj);
  const n = nodes[i] ?? {};
  let seen = true;
  for (let x: number | undefined = i; x !== undefined; x = parents.get(x)) seen &&= shows(nodes[x] ?? {});
  const camera = arr(file.json.cameras)[numOr(n.camera, -1)];
  const light = arr(obj(obj(file.json.extensions).KHR_lights_punctual).lights)[numOr(obj(obj(n.extensions).KHR_lights_punctual).light, -1)];
  const mesh = obj(arr(file.json.meshes)[numOr(n.mesh, -1)]);
  const names = arr(obj(mesh.extras).targetNames);
  const weights = Array.isArray(n.weights) ? n.weights : arr(mesh.weights);
  const focus = nodes[numOr(obj(obj(camera).extras).focusOn, -1)];
  return {
    ...(isJson(camera) && { camera: { ...camera, extras: { ...obj(camera.extras), focusOn: focus ? String(focus.name) : null } } }),
    ...(isJson(light) && { light }),
    ...(!seen && { hidden: true }),
    ...(names.length && { weights: Object.fromEntries(names.map((name, k) => [String(name), numOr(weights[k], 0)])) })
  };
}
const copiesOf = (file: GltfFile): [string, string][] => arr(file.json.nodes).map(obj).filter(isCopy).map((n) => [String(n.name), `${trsKey(n)}${shows(n)}`]);
const sceneExtras = (file: GltfFile): Json => obj(obj(arr(file.json.scenes)[numOr(file.json.scene, 0)]).extras);
/** The geometry by mesh name. Objects that share a mesh may each have one of its name, evaluated or moved by bones */
function meshKeys(file: GltfFile): Json {
  const out: Record<string, string> = {};
  for (const m of arr(file.json.meshes).map(obj)) {
    const name = String(m.name);
    out[name] = (out[name] ?? '') + meshKey(file, m);
  }
  return out;
}

const trsKey = (n: Json) => JSON.stringify(nodeMatrix(n).map((x) => Math.round(x * 1e5) / 1e5));
function meshKey(file: GltfFile, m: Json): string {
  const parts: Uint8Array[] = [];
  for (const p of arr(m.primitives)) {
    const a = obj(obj(p).attributes);
    for (const k of Object.keys(a).sort()) parts.push(new TextEncoder().encode(k), file.accessorBytes(a[k]));
    if (obj(p).indices !== undefined) parts.push(file.accessorBytes(obj(p).indices));
  }
  return fingerprint(parts);
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Takes from the glTF what changed since `written`, and gives what could not be taken. A part `written` says nothing of
 * is not compared. sized: the picture's size is the scene's own, and not only told in its `render`, and what moves is taken after this (change-motion.ts)
 */
export function takeChanges(blend: Blend, file: GltfFile, written: Json, { sized = false } = {}): Untaken[] {
  const lost: Untaken[] = [];
  const nodes = arr(file.json.nodes).map(obj);
  const joints = jointsOf(file);
  const { named, second } = objectNodes(file, joints);
  const parents = parentsOf(file);
  const was = obj(written.nodes);
  const objects = new Map(blend.objects.map((o) => [o.name, o]));
  // Nodes another tool added: imported, as import_scene.gltf would
  const added = [...[...named].flatMap(([name, i]) => (was[name] === undefined ? [i] : [])), ...second].sort((a, b) => a - b);
  // Objects whose node another tool removed: removed
  for (const name of Object.keys(was)) {
    const o = named.has(name) ? undefined : objects.get(name);
    if (o) blend.remove(o);
  }
  // Bones another tool moved: the pose puts them there
  for (const [i, { rig, name }] of joints) {
    const o = objects.get(rig);
    const stood = obj(obj(written.bones)[rig])[name];
    const bone = o?.data instanceof Armature ? o.data.bones.find((b) => b.name === name) : undefined;
    if (!o || !(o.data instanceof Armature) || !bone || stood === undefined || stood === trsKey(nodes[i] ?? {})) continue;
    const parent = parentBone(o.data.bones, bone);
    placeAt(poseOf(o.pose, bone.id), mul(invert(parent ? mul(invert(restMatrix(parent)), restMatrix(bone)) : mul(TO_GLTF, restMatrix(bone))), nodeMatrix(nodes[i] ?? {})));
  }
  /** Puts an object where its node is; whether it stands there */
  const place = (o: Obj, i: number): boolean => {
    let m = toBlender(worldOf(file, parents, i));
    if (o.type === 'CAMERA' || o.type === 'LIGHT') m = mul(m, UNCORRECT);
    if (o.instanceType === 'COLLECTION' && o.instanceCollection) m = mul(m, translation(o.instanceCollection.instanceOffset));
    o.matrixWorld = m;
    const size = Math.max(1, ...m.map(Math.abs));
    return o.matrixWorld.every((x, k) => Math.abs(x - at(m, k)) < 1e-4 * size);
  };
  // The node of a mesh that bones move stands still: where it is means nothing
  const moved = [...named].filter(([name, i]) => nodes[i]?.skin === undefined && was[name] !== undefined && was[name] !== trsKey(nodes[i] ?? {}));
  // Parents first, so a child placed after its parent lands where its node is
  for (const [name, i] of moved.sort(([, a], [, b]) => depth(a, parents) - depth(b, parents))) {
    const o = objects.get(name);
    if (o && !place(o, i)) lost.push({ what: 'place', name });
  }

  // Files saved before these were told of say nothing of them
  if (isJson(written.extras)) takeExtras(blend.scene, written.extras, sceneExtras(file), sized);
  const focused = isJson(written.held) ? takeHeld(blend, objects, written.held, new Map([...named].flatMap(([name, i]) => (was[name] === undefined ? [] : [[name, partsOf(file, i, parents)]]))), sized) : [];
  if (isJson(written.held)) {
    const [before, now] = [arr(written.copies), copiesOf(file)];
    for (const name of new Set(before.flatMap((x, k) => (same(x, now[k]) ? [] : [String(arr(x)[0])])))) lost.push({ what: 'copy', name });
  }

  // Those of a name in their order; what is beyond that number was added
  const times = new Map<string, number>();
  const old = new Map(arr(file.json.materials).flatMap((m, i): [number, string][] => {
    const name = String(obj(m).name);
    const k = times.get(name) ?? 0;
    times.set(name, k + 1);
    const json = [obj(written.materials)[name]].flat()[k];
    return typeof json === 'string' ? [[i, json]] : [];
  }));
  const left = new Set<string>();
  let making: Materials | undefined;
  const materials = (): Materials => {
    if (!making) {
      making = new Materials(blend, file, left);
      making.useOwn(new Set(old.keys()));
    }
    return making;
  };
  // Materials another tool changed: their values go where the nodes have them, and with other pictures they are made anew
  const colored = new Set(arr(file.json.meshes).flatMap((m) => arr(obj(m).primitives)).map(obj).filter((p) => obj(p.attributes).COLOR_0 !== undefined).map((p) => p.material));
  arr(file.json.materials).map(obj).forEach((m, i) => {
    const json = old.get(i);
    const mat = json === undefined || json === JSON.stringify(m) ? undefined : blend.materials.find((x) => x.name === m.name);
    if (!mat || json === undefined) return;
    const before = obj(JSON.parse(json));
    if (!same(picturesOf(before), picturesOf(m))) materials().renew(mat, i, colored.has(i));
    else {
      const why = changeMaterial(blend, file, mat, before, m);
      if (why.length) lost.push({ what: 'material', name: mat.name, why: why.join(', ') });
    }
  });
  // Meshes another tool changed: their triangles replace the mesh, unless modifiers make it (they would be lost)
  if (isJson(written.meshes)) for (const [name, key] of Object.entries(meshKeys(file))) {
    const was = written.meshes[name];
    const me = was === undefined || was === key ? undefined : blend.meshes.find((x) => x.name === name);
    if (!me) continue;
    if (me.data.shapes.length) lost.push({ what: 'mesh', name, why: 'shapes' });
    else if (blend.objects.some((o) => o.data === me && o.modifiers.length)) lost.push({ what: 'mesh', name, why: 'modifiers' });
    else {
      const fresh = importMesh(blend, file, arr(file.json.meshes).findIndex((x) => obj(x).name === name), [], materials(), WHOLE, left);
      me.data = fresh.data;
      me.materials = fresh.materials;
      blend.remove(fresh);
    }
  }
  if (added.length) takeAdded(blend, file, added.filter((i) => !added.includes(parents.get(i) ?? -1)), materials(), left, (made, root) => {
    const over = parents.get(root);
    const parent = over === undefined ? undefined : objects.get(String(nodes[over]?.name));
    if (!parent) return;
    made.parent = parent;
    place(made, root);
  });
  for (const [c, name] of focused) c.focusObject = blend.objects.find((o) => o.name === name) ?? null;
  if (sized) left.delete('animations');
  if (left.size) lost.push({ what: 'added', name: [...left].join(', ') });
  return lost;
}

/** What nodes that were there hold beside their meshes; gives the cameras that look at another object now, and at which */
function takeHeld(blend: Blend, objects: Map<string, Obj>, written: Json, held: Map<string, Json>, sized: boolean): [Camera, string][] {
  const focused: [Camera, string][] = [];
  const scratch = new Blend();
  for (const [name, now] of held) {
    const o = objects.get(name);
    if (!o) continue;
    const before = obj(written[name]);
    if (before.hidden !== now.hidden) {
      o.hideViewport = o.hideRender = now.hidden === true;
      if (!now.hidden) o.hidden = false;
    }
    if ((o.data instanceof Camera && !same(now.camera, before.camera)) || (o.data instanceof Light && !same(now.light, before.light))) ownOf(blend, o, o.data);
    if (o.data instanceof Camera && isJson(now.camera) && isJson(before.camera)) {
      const changed = !same(now.camera, before.camera);
      const { focusOn } = obj(now.camera.extras);
      if (changed) changeCamera(blend.scene, o.data, before.camera, now.camera);
      // In a picture of another shape the same lens would show more or less
      else if (sized) setAngle(blend.scene, o.data, now.camera);
      if (focusOn !== obj(before.camera.extras).focusOn) {
        if (typeof focusOn === 'string') focused.push([o.data, focusOn]);
        else o.data.focusObject = null;
      }
    }
    if (o.data instanceof Light && isJson(now.light) && isJson(before.light)) changeLight(scratch, o.data, before.light, now.light);
    if (o.data instanceof Mesh) for (const s of o.data.data.shapes) {
      const w = obj(now.weights)[s.name];
      if (typeof w === 'number' && w !== obj(before.weights)[s.name]) s.value = f32(w);
    }
  }
  return focused;
}

/** Gives an object a camera or a light of its own when others have it too */
function ownOf(blend: Blend, o: Obj, data: Camera | Light): void {
  if (blend.objects.some((x) => x !== o && x.data === data)) o.data = data instanceof Camera ? copyInto(data, blend.newCamera(data.name)) : copyInto(data, blend.newLight(data.name, data.type));
}

function setAngle(s: Scene, c: Camera, json: Json): void {
  const { yfov } = obj(json.perspective);
  if (c.type === 'PERSP' && typeof yfov === 'number') c.lens = f32(lensOf(c, s, yfov));
}
function changeCamera(s: Scene, c: Camera, was: Json, now: Json): void {
  const kind = c.type === 'ORTHO' ? 'orthographic' : 'perspective';
  const [a, b] = [obj(was[kind]), obj(now[kind])];
  if (b.znear !== a.znear) c.clipStart = f32(numOr(b.znear, 0.1));
  if (b.zfar !== a.zfar) c.clipEnd = f32(numOr(b.zfar, 1e12));
  if (c.type === 'ORTHO' && (b.xmag !== a.xmag || b.ymag !== a.ymag)) c.orthoScale = f32(2 * Math.max(numOr(b.xmag, 1), numOr(b.ymag, 1)));
  setAngle(s, c, now);
  takeFocus(c, obj(now.extras));
}
function changeLight(scratch: Blend, l: Light, was: Json, now: Json): void {
  const [a, b] = [was, now].map((x) => importLight(scratch, x, WHOLE.lighting));
  if (!a || !b) return;
  // How bright it is has two parts: the exposure stays
  if (a.energy !== b.energy) l.energy = f32(b.energy / 2 ** l.exposure);
  if (!same(a.color, b.color)) l.color = b.color;
  for (const k of ['spotSize', 'spotBlend', 'spread', 'angle', 'cutoffDistance'] as const) if (a[k] !== b[k]) l[k] = b[k];
  if (a.useCustomDistance !== b.useCustomDistance) l.useCustomDistance = b.useCustomDistance;
}

/** What the scene says beside its objects, kept as its custom properties; the picture's size is the scene's own when `sized` */
function takeExtras(s: Scene, was: Json, now: Json, sized: boolean): void {
  for (const k of new Set([...Object.keys(was), ...Object.keys(now)])) {
    if (same(was[k], now[k])) continue;
    let v = now[k];
    if (sized && k === 'render' && isJson(v)) {
      const { width, height, ...others } = v;
      // A size that was not changed keeps the percentage it is made of
      if (width !== obj(was[k]).width || height !== obj(was[k]).height) Object.assign(s, { resolutionX: numOr(width, s.resolutionX), resolutionY: numOr(height, s.resolutionY), resolutionPercentage: 100 });
      v = Object.keys(others).length ? others : undefined;
    }
    if (sized && k === 'animation' && isJson(v)) {
      // Which clip shows is told by its place among them, which is another in the next glTF
      const { fps, active, ...others } = v;
      v = { ...others, ...(fps !== s.fps / s.fpsBase && { fps }), ...(active === 'all' && { active }) };
      if (!Object.keys(obj(v)).length) v = undefined;
    }
    if (v === undefined) s.props.delete(k);
    else s.props.set(k, v);
  }
}

/** Makes the nodes and what is under them; `placed` is given each root and its node */
function takeAdded(blend: Blend, file: GltfFile, roots: number[], materials: Materials, left: Set<string>, placed: (o: Obj, root: number) => void): void {
  const into = blend.activeCollection;
  // What is not shown takes nothing in that shows
  if (blend.viewLayer.excluded.has(into) || blend.viewLayer.hidden.has(into) || into.hideViewport || into.hideRender) blend.activeCollection = blend.scene.collection;
  for (const root of roots) {
    const { made } = importGltf(blend, file, { ...WHOLE, select: false, unusedMaterials: false, nodes: [root] }, left, materials);
    if (made[0]) placed(made[0], root);
    blend.scene.camera ??= made.find((o) => o.data instanceof Camera) ?? null;
  }
  blend.activeCollection = into;
}

/** The pictures of a material: which of the file's, and how each is laid on */
function picturesOf(m: Json, at = ''): string[] {
  return Object.entries(m).flatMap(([k, v]) => {
    if (!isJson(v)) return [];
    if (!k.endsWith('Texture')) return picturesOf(v, `${at}${k} `);
    const { index, texCoord, scale, strength, extensions } = v;
    return [`${at}${k} ${JSON.stringify([index, texCoord ?? 0, scale ?? 1, strength ?? 1, extensions])}`];
  }).sort();
}

function depth(i: number, parents: Map<number, number>): number {
  let d = 0;
  for (let p = parents.get(i); p !== undefined; p = parents.get(p)) d++;
  return d;
}
