// The main file: the session's data saved as glTF. Every glTF reader sees the evaluated meshes; the root's
// extras.bpy holds all of bpy.data (base meshes, modifier stacks, Blender's settings glTF has no place for) and what
// the glTF parts were when saved. Opening restores bpy.data, then takes from the glTF parts whatever another tool
// changed since (a node's transform, a mesh, a material), and imports nodes it added
import { isDomain, isType } from './attributes';
import { UvLayer } from './columns';
import { EXTENDS, isMapping, newFalloff, POINT_HANDLES, TONES, type CurveMapping } from './curve-mapping';
import { arr, fingerprint, numOr, obj, readGltf, type GltfFile, type Json } from './gltfread';
import { COPY } from './gltf';
import { TO_GLTF, toBlender } from './gltf-skin';
import { Materials } from './import-material';
import { importMesh } from './import-mesh';
import { nodeMatrix } from './gltf-node';
import { importGltf, UNCORRECT, WHOLE } from './importer';
import { newBone, parentOf as parentBone, poseOf, restMatrix } from './bones';
import { f32v, invert, mul, translation, type Mat4 } from './math';
import { MeshData } from './mesh';
import { newModifier } from './fmodifiers';
import { placeAt } from './placed';
import { retype, TEXTURE_RNA } from './texture';
import { crc32, deflate, inflate } from './png';
import { fromBase64, isRecord, toBase64 } from './values';
import { Action, Armature, Blend, BpyError, Camera, Collection, Curve, hasNodes, ID, Image, isObjectData, Lattice, Light, Material, Mesh, MetaBall, NodeGroup, Obj, Scene, ShaderNode, TextCurve, Texture, VectorFont, World, type FCurve, type IdKind, type SocketType, type SocketValue } from './scene';

/** An F-curve could only run on in cycles once, and a key be automatic without clamping */
function curveOfOld(c: FCurve): void {
  for (const k of c.keys) if ('free' in k) {
    if (k.free) k.left = k.right = 'AUTO';
    delete k.free;
  }
  if (!('cycles' in c)) return;
  const o = obj(c.cycles);
  const { settings } = newModifier(c, 'CYCLES');
  for (const [k, v] of Object.entries({ mode_before: o.before, mode_after: o.after, cycles_before: o.timesBefore, cycles_after: o.timesAfter })) settings.set(k, v);
  delete c.cycles;
}

export const MAINFILE_VERSION = 1;
const KINDS: IdKind[] = ['images', 'meshes', 'fonts', 'curves', 'metaballs', 'lattices', 'armatures', 'materials', 'cameras', 'lights', 'worlds', 'textures', 'node_groups', 'actions', 'collections', 'objects', 'scenes'];

// Writing -------------------------------------------------------------------------------------------------------

/** Adds extras.bpy to an exported main file's JSON: the data, and fingerprints of the glTF parts as written */
export function addSnapshot(blend: Blend, json: Json, file: GltfFile, drawn: Map<Image, number>): void {
  json.extras = { ...obj(json.extras), bpy: { version: MAINFILE_VERSION, data: snapshot(blend, file, drawn), written: fingerprints(file) } };
}

/** What each glTF part was, by name: node transforms, mesh geometry, materials */
function fingerprints(file: GltfFile): Json {
  const joints = jointsOf(file);
  const nodes: Json = {};
  arr(file.json.nodes).forEach((n, i) => {
    if (!joints.has(i) && !isCopy(obj(n))) nodes[String(obj(n).name)] = trsKey(obj(n));
  });
  const bones: Json = {};
  for (const [i, { rig, name }] of joints) bones[rig] = { ...obj(bones[rig]), [name]: trsKey(obj(arr(file.json.nodes)[i])) };
  const materials: Json = {};
  for (const m of arr(file.json.materials)) materials[String(obj(m).name)] = JSON.stringify(m);
  return { nodes, meshes: meshKeys(file), materials, ...(joints.size && { bones }) };
}

/** Whether a node is an object where another shows it */
const isCopy = (n: Json): boolean => obj(n.extras)[COPY] === true;
/** The bones among the nodes, by their skin: each skin has the name of the object that poses it */
function jointsOf(file: GltfFile): Map<number, { rig: string; name: string }> {
  const nodes = arr(file.json.nodes).map(obj);
  return new Map(arr(file.json.skins).flatMap((s) => arr(obj(s).joints).map((j): [number, { rig: string; name: string }] => [Number(j), { rig: String(obj(s).name), name: String(nodes[Number(j)]?.name) }])));
}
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

/** The pictures a glTF has, by the crc of their bytes */
function pictures(file: GltfFile): Map<number, Uint8Array> {
  return new Map(arr(file.json.images).flatMap((x): [number, Uint8Array][] => {
    const bytes = file.picture(obj(x))?.bytes;
    return bytes ? [[crc32(bytes), bytes]] : [];
  }));
}

/** bpy.data as JSON: every ID's fields, IDs referred to by kind and name */
function snapshot(blend: Blend, file: GltfFile, drawn: Map<Image, number>): Json {
  const out: Json = {};
  for (const kind of KINDS) out[kind] = blend.list(kind).map((id) => ({ name: id.name, ...fieldsOf(blend, id) }));
  // A picture that a texture of the glTF has is not written again
  const textures = pictures(file);
  arr(out.images).map(obj).forEach((i, k) => {
    const image = blend.images[k];
    const crc = image && drawn.get(image);
    // One that was drawn is the texture's file from then on
    if (crc !== undefined && textures.has(crc)) Object.assign(i, { file: { format: 'PNG', depth: image?.alpha ? 32 : 24, crc }, held: true, dirty: false });
    if (textures.has(numOr(obj(i.file).crc, -1))) delete obj(i.file).bytes;
    // What its file has as well
    if (i.file && !i.dirty) for (const field of ['pixels', 'packed']) delete i[field];
  });
  out.sceneCollection = fieldsOf(blend, blend.scene.collection);
  out.view = {
    selected: [...blend.viewLayer.selected].map((o) => o.name),
    active: blend.viewLayer.active?.name ?? null,
    activeCollection: ref(blend, blend.activeCollection),
    excluded: [...blend.viewLayer.excluded].map((c) => c.name),
    hidden: [...blend.viewLayer.hidden].map((c) => c.name),
    cursor: [...blend.cursor],
    scene: blend.scene.name
  };
  return out;
}

function fieldsOf(blend: Blend, o: object): Json {
  const out: Json = {};
  for (const [k, v] of Object.entries(o)) {
    // A file opens in object mode
    if (k === 'activeNode' || k === 'activeTexture' || k === 'kind' || k === 'name' || k === 'removed' || k === 'mode' || k === 'edit' || k === 'editBones') continue;
    if (hasNodes(o) && k === 'links') {
      const nodes = o.nodes;
      for (const a of ['activeNode', 'activeTexture'] as const) out[a] = o[a] && nodes.indexOf(o[a]);
      out.links = o.links.map((l) => ({ ...l, from: nodes.indexOf(l.from), to: nodes.indexOf(l.to) }));
      if (nodes.some((n) => n.parent)) out.frames = nodes.map((n) => (n.parent ? nodes.indexOf(n.parent) : -1));
      if (nodes.some((n) => n.pair)) out.pairs = nodes.map((n) => (n.pair ? nodes.indexOf(n.pair) : -1));
      continue;
    }
    out[k] = encode(blend, v);
  }
  return out;
}

function ref(blend: Blend, id: ID): Json {
  return id === blend.scene.collection ? { $id: 'sceneCollection' } : { $id: id.kind, name: id.name };
}

function encode(blend: Blend, v: unknown): unknown {
  if (v === null || typeof v !== 'object') return v;
  if (v instanceof ID) return ref(blend, v);
  if (v instanceof Uint8Array) return { $bytes: toBase64(deflate(v)) };
  if (v instanceof Float32Array) return { $floats: toBase64(deflate(new Uint8Array(v.buffer, v.byteOffset, v.byteLength))) };
  if (isMapping(v)) return { $curves: { ...v, tables: undefined } };
  if (v instanceof MeshData) return { $mesh: encodeMesh(v) };
  if (v instanceof ShaderNode) return { $node: { name: v.name, idname: v.idname, location: v.location, label: v.label, ...(!v.select && { select: false }), ...(v.mute && { mute: true }), ...(v.hide && { hide: true }), width: v.width, color: v.color, ...(v.hasColor && { hasColor: true }), sockets: encode(blend, v.isKnown ? v.sockets : { inputs: v.kind.inputs, outputs: v.kind.outputs }), inputs: [...v.inputs].map(([k, x]) => [k, encode(blend, x)]), props: [...v.props].map(([k, x]) => [k, encode(blend, x)]), ...(v.items && { items: [...v.items].map(([list, { all, count }]) => [list, count.next, all.map(({ id, name, type, props }) => [id, name, type, Object.fromEntries(props)])]) }), ...(v.outputs.size && { outputs: [...v.outputs] }), ...(v.ramp ? { ramp: v.ramp } : {}), ...(v.mapping && { mapping: { ...v.mapping, tables: undefined } }) } };
  if (v instanceof Map) {
    const entries: [unknown, unknown][] = [...v.entries()];
    return { $map: entries.map(([k, x]) => [k, encode(blend, x)]) };
  }
  if (v instanceof Set) {
    const items: unknown[] = [...v.values()];
    return { $set: items.map((x) => encode(blend, x)) };
  }
  if (Array.isArray(v)) return v.map((x: unknown) => encode(blend, x));
  const out: Json = {};
  for (const [k, x] of Object.entries(v)) out[k] = encode(blend, x);
  return out;
}

const f32b = (a: ArrayLike<number>) => toBase64(new Uint8Array(new Float32Array(a).buffer));
const i32b = (a: ArrayLike<number>) => toBase64(new Uint8Array(new Int32Array(a).buffer));
const f32a = (s: unknown) => (typeof s === 'string' ? Array.from(new Float32Array(fromBase64(s).buffer)) : []);
const i32a = (s: unknown) => (typeof s === 'string' ? Array.from(new Int32Array(fromBase64(s).buffer)) : []);
// A vertex is in few of the groups: most of their weights say so, and pack away
const packed = (a: number[]) => toBase64(deflate(new Uint8Array(new Float32Array(a).buffer)));
const unpacked = (s: unknown) => (typeof s === 'string' ? Array.from(new Float32Array(inflate(fromBase64(s)).slice().buffer)) : []);
const u8a = (s: unknown) => (typeof s === 'string' ? fromBase64(s) : []);

function encodeMesh(m: MeshData): Json {
  return {
    co: f32b(m.co),
    edges: i32b(m.edges),
    loopStart: i32b(m.loopStart),
    loopTotal: i32b(m.loopTotal),
    loopVert: i32b(m.loopVert),
    sharpFace: toBase64(m.sharpFace),
    materialIndex: i32b(m.materialIndex),
    sharpEdge: toBase64(m.sharpEdge),
    ...(m.hide && { hide: [m.hide.vert, m.hide.edge, m.hide.face].map((v) => toBase64(Uint8Array.from(v, Number))) }),
    ...(m.seam.some(Boolean) && { seam: toBase64(m.seam) }),
    ...(m.crease.some(Boolean) && { crease: packed([...m.crease]) }),
    uvLayers: m.uvLayers.map((l) => ({ name: l.name, uv: f32b(l.uv) })),
    activeUv: m.activeUv,
    ...(m.renderUv && { renderUv: m.renderUv }),
    ...(m.colors.length && { colors: m.colors.map((c) => ({ ...c, v: f32b(c.v) })), activeColor: m.activeColor, renderColor: m.renderColor }),
    ...(m.attributes.length && { attributes: m.attributes.map((a) => ({ ...a, v: a.type.startsWith('INT') ? i32b(a.v) : packed(a.v) })) }),
    ...(m.groups.length && { groups: m.groups.map((g) => ({ ...g, w: packed(g.w) })), activeGroup: m.activeGroup }),
    ...(m.shapes.length && { shapes: m.shapes.map((k) => ({ ...k, co: f32b(k.co) })) }),
    ...(m.skin && { skin: m.skin }),
    customNormals: f32b(m.hasCustomNormals ? m.cornerNormals().flat() : [])
  };
}

function decodeMesh(j: Json): MeshData {
  const m = new MeshData();
  m.co = f32a(j.co);
  m.edges = i32a(j.edges);
  m.loopStart = i32a(j.loopStart);
  m.loopTotal = i32a(j.loopTotal);
  m.loopVert = i32a(j.loopVert);
  m.sharpFace = u8a(j.sharpFace);
  m.materialIndex = i32a(j.materialIndex);
  m.sharpEdge = u8a(j.sharpEdge);
  if (j.hide !== undefined) {
    const [vert = [], edge = [], face = []] = arr(j.hide).map((v) => Array.from(u8a(v), Boolean));
    m.hide = { vert, edge, face };
  }
  if (j.seam !== undefined) m.seam = u8a(j.seam);
  if (j.crease !== undefined) m.crease = unpacked(j.crease);
  m.uvLayers = arr(j.uvLayers).map((l) => new UvLayer(String(obj(l).name), f32a(obj(l).uv)));
  m.activeUv = numOr(j.activeUv, 0);
  m.renderUv = numOr(j.renderUv, 0);
  m.colors = arr(j.colors).map(obj).map((c) => ({ name: String(c.name), type: c.type === 'BYTE_COLOR' ? 'BYTE_COLOR' : 'FLOAT_COLOR', domain: c.domain === 'CORNER' ? 'CORNER' : 'POINT', v: f32a(c.v) }));
  m.activeColor = numOr(j.activeColor, 0);
  m.renderColor = numOr(j.renderColor, 0);
  m.attributes = arr(j.attributes).map(obj).flatMap(({ name, type, domain, v }) => (isType(type) && isDomain(domain) ? [{ name: String(name), type, domain, v: type.startsWith('INT') ? i32a(v) : unpacked(v) }] : []));
  m.groups = arr(j.groups).map(obj).map((g) => ({ id: numOr(g.id, 0), name: String(g.name), w: unpacked(g.w), ...(g.locked === true && { locked: true }) }));
  m.activeGroup = numOr(j.activeGroup, 0);
  m.shapes = arr(j.shapes).map(obj).map((k) => ({
    id: numOr(k.id, 0), name: String(k.name), co: Float32Array.from(f32a(k.co)), value: numOr(k.value, 0), sliderMin: numOr(k.sliderMin, 0), sliderMax: numOr(k.sliderMax, 1),
    mute: k.mute === true, lockShape: k.lockShape === true, vertexGroup: typeof k.vertexGroup === 'string' ? k.vertexGroup : '', relative: numOr(k.relative, 0)
  }));
  if (j.skin !== undefined) m.skin = arr(j.skin).map(obj).map((v) => ({ radius: [numOr(arr(v.radius)[0], 0), numOr(arr(v.radius)[1], 0)], root: v.root === true }));
  m.customNormals = f32a(j.customNormals);
  m.customCo = [...m.co];
  return m;
}

// Reading -------------------------------------------------------------------------------------------------------

/** Opens a main file: bpy.data from extras.bpy, updated by what other tools changed; a plain glTF is imported */
export function openMain(path: string, files: Map<string, Uint8Array>): { blend: Blend; notes: string[] } {
  const file = readGltf(path, files);
  const bpy = obj(obj(file.json.extras).bpy);
  const blend = new Blend();
  if (bpy.version === undefined) return { blend, notes: importGltf(blend, file, { ...WHOLE, sceneExtras: true }).notes };
  if (numOr(bpy.version, 0) > MAINFILE_VERSION) throw new BpyError('RuntimeError', `Error: ${path} was saved by a newer version of this bpy`);
  restore(blend, obj(bpy.data));
  const textures = pictures(file);
  const notes: string[] = [];
  for (const i of blend.images.filter((x) => x.file && !x.file.bytes)) {
    if (!i.file) continue;
    const bytes = textures.get(i.file.crc);
    if (bytes) i.file.bytes = bytes;
    else {
      blend.remove(i);
      notes.push(`Image "${i.name}" was taken out of the file outside bpy.`);
    }
  }
  return { blend, notes: [...notes, ...reconcile(blend, file, obj(bpy.written))] };
}

/** The curves of a node as they were saved; what is not said of them is as the node has it */
const WERE = [['noiseScale', 'noise_scale'], ['noiseDepth', 'noise_depth'], ['noiseType', 'noise_type'], ['noiseIntensity', 'noise_intensity'], ['intensity', 'intensity'], ['contrast', 'contrast'], ['weights', '']] as const;
function textureOf(j: Json): Texture {
  const t = retype(new Texture(), TEXTURE_RNA[String(j.type)] ? String(j.type) : 'NONE');
  if (j.settings !== undefined) return t;
  for (const [k, name] of WERE) if (name && j[k] !== undefined) t.settings.set(name, j[k]);
  arr(j.weights).forEach((w, i) => t.settings.set(`weight_${i + 1}`, numOr(w, 0)));
  return t;
}

export function readMapping(v: unknown, start: CurveMapping): CurveMapping {
  const m = obj(v);
  const row = (x: unknown, or: number[]): number[] => or.map((d, i) => numOr(arr(x)[i], d));
  const [x0 = 0, y0 = 0, x1 = 1, y1 = 1] = row(m.clip, start.clip);
  return {
    curves: start.curves.map((ps, i) => {
      const saved = arr(arr(m.curves)[i]).map(obj);
      return saved.length ? saved.map(({ x, y, handle, select }) => ({ x: numOr(x, 0), y: numOr(y, 0), handle: POINT_HANDLES.find((h) => h === handle) ?? 'AUTO', select: select === true })) : ps;
    }),
    useClip: m.useClip !== false,
    clip: [x0, y0, x1, y1],
    extend: EXTENDS.find((e) => e === m.extend) ?? start.extend,
    tone: TONES.find((t) => t === m.tone) ?? start.tone,
    black: row(m.black, start.black),
    white: row(m.white, start.white)
  };
}

function restore(blend: Blend, data: Json): void {
  blend.scenes.length = 0;
  const lookup = (r: unknown): unknown => {
    const j = obj(r);
    if (j.$id === 'sceneCollection') return blend.scene.collection;
    const kind = KINDS.find((k) => k === j.$id);
    return kind ? (blend.list(kind).find((x) => x.name === j.name) ?? null) : null;
  };
  // First every ID, by kind and name; objects need their data, which comes before them
  for (const kind of KINDS) {
    for (const e of arr(data[kind])) {
      const j = obj(e);
      const name = String(j.name);
      let id: ID;
      if (kind === 'images') id = new Image();
      else if (kind === 'meshes') id = new Mesh();
      else if (kind === 'curves') id = j.body === undefined ? new Curve() : j.font === undefined ? blend.plainText() : new TextCurve();
      else if (kind === 'fonts') id = new VectorFont();
      else if (kind === 'metaballs') id = new MetaBall();
      else if (kind === 'lattices') id = new Lattice();
      else if (kind === 'armatures') id = new Armature();
      else if (kind === 'materials') id = new Material();
      else if (kind === 'cameras') id = new Camera();
      else if (kind === 'lights') id = new Light(j.type === 'SUN' ? 'SUN' : j.type === 'SPOT' ? 'SPOT' : j.type === 'AREA' ? 'AREA' : 'POINT');
      else if (kind === 'worlds') id = new World();
      else if (kind === 'textures') id = textureOf(j);
      else if (kind === 'node_groups') id = new NodeGroup();
      else if (kind === 'actions') id = new Action();
      else if (kind === 'collections') id = new Collection();
      else if (kind === 'scenes') id = new Scene();
      else {
        const d = lookup(j.data);
        id = new Obj(isObjectData(d) ? d : null);
      }
      id.name = name;
      blend.list(kind).push(id);
    }
  }
  blend.scene = blend.scenes.find((s) => s.name === obj(data.view).scene) ?? blend.scenes[0] ?? blend.newScene('Scene');
  const valueOf = (v: unknown): SocketValue | undefined => {
    const x = decode(v);
    return x === null || x instanceof ID || typeof x === 'number' || typeof x === 'boolean' || typeof x === 'string' ? x : Array.isArray(x) ? x.map((y) => numOr(y, 0)) : undefined;
  };
  const socketsOf = (v: unknown): SocketType[] => arr(v).map(obj).map((s) => ({ n: String(s.n), id: String(s.id), t: String(s.t), ...(s.d !== undefined && { d: valueOf(s.d) }), ...(s.off === true && { off: true }), ...(typeof s.c === 'string' && { c: s.c }), ...(s.many === true && { many: true }) }));
  const decode = (v: unknown): unknown => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map((x: unknown) => decode(x));
    const j = obj(v);
    if (j.$id !== undefined) return lookup(j);
    if (typeof j.$bytes === 'string') return inflate(fromBase64(j.$bytes));
    if (typeof j.$floats === 'string') return new Float32Array(inflate(fromBase64(j.$floats)).slice().buffer);
    if (j.$mesh !== undefined) return decodeMesh(obj(j.$mesh));
    if (j.$node !== undefined) {
      const n = obj(j.$node);
      const sockets = isRecord(n.sockets) ? { inputs: socketsOf(n.sockets.inputs), outputs: socketsOf(n.sockets.outputs) } : undefined;
      const node = new ShaderNode(String(n.name), String(n.idname), sockets && { type: 'CUSTOM', name: String(n.idname), world: false, props: {}, ...sockets });
      if (node.isKnown) node.sockets = sockets;
      const loc = arr(n.location).map((x) => numOr(x, 0));
      node.location = [loc[0] ?? 0, loc[1] ?? 0];
      node.label = typeof n.label === 'string' ? n.label : '';
      node.select = n.select !== false;
      node.mute = n.mute === true;
      node.hide = n.hide === true;
      if (typeof n.width === 'number') node.width = n.width;
      node.hasColor = n.hasColor === true;
      if (Array.isArray(n.color)) node.color = n.color.map((x) => numOr(x, 0));
      for (const [saved, values] of [[n.inputs, node.inputs], [n.outputs, node.outputs]] as const) for (const e of arr(saved)) {
        const [k, v] = arr(e);
        const x = valueOf(v);
        if (typeof k === 'string' && x !== undefined) values.set(k, x);
      }
      for (const e of arr(n.props)) {
        const [k, x] = arr(e);
        if (typeof k === 'string' && node.props.has(k)) node.props.set(k, decode(x));
      }
      for (const e of arr(n.items)) {
        const [name, next, all] = arr(e);
        const list = node.items?.get(String(name));
        if (!list) continue;
        list.count.next = numOr(next, 0);
        list.all = arr(all).map(arr).map(([id, x, type, props]) => ({ id: numOr(id, 0), name: String(x), type: String(type), props: new Map(Object.entries(obj(props))) }));
      }
      if (n.ramp !== undefined && node.ramp) {
        const r = obj(n.ramp);
        node.ramp = {
          stops: arr(r.stops).map((x) => ({ position: numOr(obj(x).position, 0), color: arr(obj(x).color).map((y) => numOr(y, 0)) })),
          interpolation: String(r.interpolation),
          colorMode: String(r.colorMode)
        };
      }
      if (n.mapping !== undefined && node.mapping) node.mapping = readMapping(n.mapping, node.mapping);
      return node;
    }
    if (j.$curves !== undefined) return readMapping(j.$curves, newFalloff());
    if (j.$map !== undefined) return new Map(arr(j.$map).map((e) => [String(arr(e)[0]), decode(arr(e)[1])]));
    if (j.$set !== undefined) return new Set(arr(j.$set).map((x) => decode(x)));
    const out: Json = {};
    for (const [k, x] of Object.entries(j)) out[k] = decode(x);
    return out;
  };
  const assign = (target: object, fields: Json) => {
    for (const [k, v] of Object.entries(fields)) {
      if (k === 'name' || k === 'type' || k === 'links' || k === 'activeNode' || k === 'activeTexture' || k === 'frames' || k === 'pairs') continue;
      Reflect.set(target, k, decode(v));
    }
    // A texture's settings were fields of its own once
    if (target instanceof Texture) for (const [k] of WERE) Reflect.deleteProperty(target, k);
    // A group's inputs were all it had once
    if (target instanceof NodeGroup) target.sockets = target.sockets.map((s) => ({ ...s, out: s.out ?? false, props: s.props ?? new Map() }));
    if (target instanceof Obj) for (const { ik } of target.pose) if (ik) ik.stretch ??= 0;
    // Bones once took all from their parents
    if (target instanceof Armature) target.bones = target.bones.map((b) => ({ ...newBone(b.id, b.name), ...b }));
    if (target instanceof Action) {
      // A slot once said only whether it was of shape keys or a curve
      target.slots.forEach((slot, i) => {
        const was = obj(arr(fields.slots)[i]);
        slot.kind ??= was.shapes === true ? 'KE' : was.curve === true ? 'CU' : 'OB';
      });
      for (const c of target.slots.flatMap((s) => s.curves ?? [])) curveOfOld(c);
    }
    if (hasNodes(target) && Array.isArray(fields.links)) {
      const nodes = target.nodes;
      nodes.forEach((n, i) => {
        n.parent = nodes[numOr(arr(fields.frames)[i], -1)];
        n.pair = nodes[numOr(arr(fields.pairs)[i], -1)];
        if (target instanceof NodeGroup) n.group = target;
      });
      for (const a of ['activeNode', 'activeTexture'] as const) target[a] = nodes[numOr(fields[a], -1)] ?? null;
      target.links = fields.links.flatMap((l) => {
        const j = obj(l);
        const from = nodes[numOr(j.from, -1)];
        const to = nodes[numOr(j.to, -1)];
        return from && to ? [{ from, fromSocket: String(j.fromSocket), to, toSocket: String(j.toSocket), ...(j.mute === true && { mute: true }) }] : [];
      });
    }
  };
  for (const kind of KINDS) arr(data[kind]).forEach((e, i) => {
    const id = blend.list(kind)[i];
    if (id) assign(id, obj(e));
  });
  assign(blend.scene.collection, obj(data.sceneCollection));
  const view = obj(data.view);
  blend.viewLayer.selected = new Set(blend.objects.filter((o) => arr(view.selected).includes(o.name)));
  blend.viewLayer.active = blend.objects.find((o) => o.name === view.active) ?? null;
  blend.viewLayer.excluded = new Set(blend.collections.filter((c) => arr(view.excluded).includes(c.name)));
  blend.viewLayer.hidden = new Set(blend.collections.filter((c) => arr(view.hidden).includes(c.name)));
  const ac = lookup(view.activeCollection);
  blend.activeCollection = ac instanceof Collection ? ac : blend.scene.collection;
  const c = arr(view.cursor).map((x) => numOr(x, 0));
  blend.cursor = f32v([c[0] ?? 0, c[1] ?? 0, c[2] ?? 0]);
}

/** Takes from the glTF what changed since it was saved; returns lines saying what could not be taken */
function reconcile(blend: Blend, file: GltfFile, written: Json): string[] {
  const notes: string[] = [];
  const wNodes = obj(written.nodes);
  const wMeshes = obj(written.meshes);
  const wMaterials = obj(written.materials);
  const nodes = arr(file.json.nodes).map(obj);
  const joints = jointsOf(file);
  // Neither bones nor what objects show beside themselves are objects of their own
  const own = (i: number): boolean => !joints.has(i) && !isCopy(nodes[i] ?? {});
  const byName = new Map(nodes.flatMap((n, i): [string, number][] => (!own(i) ? [] : [[String(n.name), i]])));
  // Nodes another tool added: imported, as import_scene.gltf would
  const added = nodes.map((n, i) => (own(i) && wNodes[String(n.name)] === undefined ? i : -1)).filter((i) => i >= 0);
  // Objects whose node another tool removed: removed
  for (const name of Object.keys(wNodes)) {
    if (byName.has(name)) continue;
    const o = blend.objects.find((x) => x.name === name);
    if (o) blend.remove(o);
  }
  // Transforms another tool changed: the object goes where the node is
  const parentOf = new Map<number, number>();
  nodes.forEach((n, i) => {
    for (const c of arr(n.children)) if (typeof c === 'number') parentOf.set(c, i);
  });
  const world = (i: number): Mat4 => {
    const p = parentOf.get(i);
    const m = nodeMatrix(nodes[i] ?? {});
    return p === undefined ? m : mul(world(p), m);
  };
  // Bones another tool moved: the pose puts them there
  for (const [i, { rig, name }] of joints) {
    const o = blend.objects.find((x) => x.name === rig);
    const was = obj(obj(written.bones)[rig])[name];
    const bone = o?.data instanceof Armature ? o.data.bones.find((b) => b.name === name) : undefined;
    if (!o || !(o.data instanceof Armature) || !bone || was === undefined || was === trsKey(nodes[i] ?? {})) continue;
    const parent = parentBone(o.data.bones, bone);
    placeAt(poseOf(o.pose, bone.id), mul(invert(parent ? mul(invert(restMatrix(parent)), restMatrix(bone)) : mul(TO_GLTF, restMatrix(bone))), nodeMatrix(nodes[i] ?? {})));
  }
  // The node of a mesh that bones move stands still: where it is means nothing
  const moved = nodes.flatMap((n, i) => (own(i) && n.skin === undefined && wNodes[String(n.name)] !== undefined && wNodes[String(n.name)] !== trsKey(n) ? [i] : []));
  // Parents first, so a child placed after its parent lands where its node is
  moved.sort((a, b) => depth(a, parentOf) - depth(b, parentOf));
  for (const i of moved) {
    const n = nodes[i] ?? {};
    const o = blend.objects.find((x) => x.name === n.name);
    if (!o) continue;
    let m = toBlender(world(i));
    if (o.type === 'CAMERA' || o.type === 'LIGHT') m = mul(m, UNCORRECT);
    if (o.instanceType === 'COLLECTION' && o.instanceCollection) m = mul(m, translation(o.instanceCollection.instanceOffset));
    o.matrixWorld = m;
  }
  const left = new Set<string>();
  const materials = new Materials(blend, file, left);
  materials.useOwn();
  // Materials another tool changed: their values replace the Principled BSDF's, and all their nodes when they have
  // others than that one, or get them
  const shows = new Set(arr(file.json.meshes).flatMap((m) => arr(obj(m).primitives)).map(obj).filter((p) => obj(p.attributes).COLOR_0 !== undefined).map((p) => p.material));
  arr(file.json.materials).map(obj).forEach((m, i) => {
    const was = wMaterials[String(m.name)];
    const mat = blend.materials.find((x) => x.name === m.name);
    if (!mat || was === undefined || was === JSON.stringify(m)) return;
    const { nodes, links } = mat;
    const old = mat.surfaceBsdf();
    materials.renew(mat, i, shows.has(i));
    const now = mat.surfaceBsdf();
    if (!old || !now || links.length > 1 || mat.links.length > 1) return;
    for (const [k, v] of now.inputs) old.inputs.set(k, v);
    Object.assign(mat, { nodes, links });
  });
  // Meshes another tool changed: their triangles replace the mesh, unless modifiers make it (they would be lost)
  const now = meshKeys(file);
  for (const name of Object.keys(now)) {
    const was = wMeshes[name];
    if (was === undefined || was === now[name]) continue;
    const me = blend.meshes.find((x) => x.name === name);
    if (!me) continue;
    const users = blend.objects.filter((o) => o.data === me);
    if (me.data.shapes.length) {
      notes.push(`Mesh "${name}" was changed outside bpy, but it has shape keys, which would be lost: the change is not kept.`);
      continue;
    }
    if (users.some((o) => o.modifiers.length)) {
      notes.push(`Mesh "${name}" was changed outside bpy, but modifiers make it: the change is not kept.`);
      continue;
    }
    const index = arr(file.json.meshes).findIndex((x) => obj(x).name === name);
    const fresh = importMesh(blend, file, index, [], materials, WHOLE, left);
    me.data = fresh.data;
    me.materials = fresh.materials;
    blend.remove(fresh);
  }
  if (added.length) {
    const roots = added.filter((i) => !added.includes(parentOf.get(i) ?? -1));
    importGltf(blend, file, { ...WHOLE, select: false, nodes: roots }, left, materials);
  }
  if (left.size) notes.push(`What was added outside bpy came without its ${[...left].join(', ')}.`);
  return notes;
}

function depth(i: number, parentOf: Map<number, number>): number {
  let d = 0;
  for (let p = parentOf.get(i); p !== undefined; p = parentOf.get(p)) d++;
  return d;
}
