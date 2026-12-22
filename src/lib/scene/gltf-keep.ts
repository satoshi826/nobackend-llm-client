// What glTF-Transform would lose of a file between reading and writing it, kept so that a saved file still has it:
// extensions it does not know (KHR_animation_pointer, a tool's own), wherever they hang; who made the file; and a
// camera with no far end. As it reads, each is hung on the property it belongs to (Kept, an extension of ours, so it is
// copied and dropped with that property), and as it writes, put back into the JSON; the file never holds ours.
//
// What an unknown extension names by index is kept as the thing itself, since indices change as things come and go: a
// texture (any `…Texture: { index }`, as every extension writes one) and what a pointer starts at
// (KHR_animation_pointer's `/materials/3/…`). Any other index in one cannot be told from a number, and stays as written.
import {
  Extension,
  ExtensibleProperty,
  ExtensionProperty,
  PropertyType,
  RefMap,
  type Animation,
  type Document,
  type GLTF,
  type IProperty,
  type JSONDocument,
  type Nullable,
  type Property,
  type Texture
} from '@gltf-transform/core';
import type { Light } from '@gltf-transform/extensions';
import { fieldsOf, isRecord, listOf, stringOf } from '../parse';

const NAME = 'NBL_kept';
const LIGHTS = 'KHR_lights_punctual';

type Json = Record<string, unknown>;

interface IKept extends IProperty {
  json: Json;
  refs: RefMap<Property>;
}

class Kept extends ExtensionProperty<IKept> {
  static override EXTENSION_NAME = NAME;
  // Set by init(), which the property's constructor calls: declared only, so no field initialiser undoes it
  declare readonly extensionName: typeof NAME;
  declare readonly propertyType: 'Kept';
  declare readonly parentTypes: PropertyType[];

  protected init(): void {
    Object.assign(this, { extensionName: NAME, propertyType: 'Kept', parentTypes: Object.values(PropertyType) });
  }

  protected override getDefaults(): Nullable<IKept> {
    return Object.assign(super.getDefaults(), { json: {}, refs: new RefMap<Property>() });
  }

  get json(): Json {
    return this.get('json');
  }
  set json(json: Json) {
    this.set('json', json);
  }
  ref(at: string): Property | null {
    return this.getRefMap('refs', at);
  }
  point(at: string, to: Property): void {
    this.setRefMap('refs', at, to);
  }
}

/** Kept's extension: known to the reader and the writer, it reads and writes nothing itself */
export class KeptParts extends Extension {
  static override readonly EXTENSION_NAME = NAME;
  override readonly extensionName = NAME;
  read(): this {
    return this;
  }
  write(): this {
    return this;
  }
}

/** The extensions named anywhere in the file, those it forgets to list among them */
export function extensionNames(json: unknown): Set<string> {
  const names = new Set<string>();
  const visit = (v: unknown, key: string) => {
    if (key === 'extras') return;
    if (Array.isArray(v)) v.forEach((x) => visit(x, ''));
    else if (isRecord(v)) {
      if (key === 'extensions') Object.keys(v).forEach((k) => names.add(k));
      Object.entries(v).forEach(([k, x]) => visit(x, k));
    }
  };
  visit(json, '');
  return names;
}

/** Each property of the document that a file writes as an object of its own, with that object, on reading and on writing alike */
function* pairs(doc: Document, json: GLTF.IGLTF): Generator<[ExtensibleProperty, object]> {
  const root = doc.getRoot();
  yield [root, json];
  function* each(properties: ExtensibleProperty[], defs: object[] | undefined): Generator<[ExtensibleProperty, object]> {
    for (const [i, p] of properties.entries()) {
      const def = defs?.[i];
      if (def) yield [p, def];
    }
  }
  yield* each(root.listScenes(), json.scenes);
  yield* each(root.listNodes(), json.nodes);
  yield* each(root.listCameras(), json.cameras);
  yield* each(root.listSkins(), json.skins);
  yield* each(root.listTextures(), json.images);
  yield* each(root.listMaterials(), json.materials);
  yield* each(root.listMeshes(), json.meshes);
  yield* each(root.listAnimations(), json.animations);
  for (const [i, mesh] of root.listMeshes().entries()) yield* each(mesh.listPrimitives(), json.meshes?.[i]?.primitives);
  for (const [i, animation] of root.listAnimations().entries()) {
    yield* each(animation.listChannels(), json.animations?.[i]?.channels);
    yield* each(animation.listSamplers(), json.animations?.[i]?.samplers);
  }
  for (const [i, m] of root.listMaterials().entries()) {
    const def = json.materials?.[i];
    const pbr = def?.pbrMetallicRoughness;
    const infos = [
      [m.getBaseColorTextureInfo(), pbr?.baseColorTexture],
      [m.getMetallicRoughnessTextureInfo(), pbr?.metallicRoughnessTexture],
      [m.getNormalTextureInfo(), def?.normalTexture],
      [m.getOcclusionTextureInfo(), def?.occlusionTexture],
      [m.getEmissiveTextureInfo(), def?.emissiveTexture]
    ] as const;
    for (const [info, at] of infos) if (info && at) yield [info, at];
  }
}

/** The lights of a file, each by its place in the file's list; those of no node are not found */
function lightsOf(doc: Document, json: GLTF.IGLTF): Map<number, Light> {
  const out = new Map<number, Light>();
  for (const [i, node] of doc.getRoot().listNodes().entries()) {
    const at = fieldsOf(json.nodes?.[i]?.extensions?.[LIGHTS]).light;
    const light = node.getExtension<Light>(LIGHTS);
    if (typeof at === 'number' && light) out.set(at, light);
  }
  return out;
}

/** What a pointer starts at: the list, and the place in it; the rest names the value */
const POINTER = /^\/(nodes|materials|meshes|cameras|animations|skins|scenes|extensions\/KHR_lights_punctual\/lights)\/(\d+)(?=\/|$)/;

function listed(doc: Document, json: GLTF.IGLTF, list: string): Map<number, Property> {
  const root = doc.getRoot();
  const lists: Record<string, () => Property[]> = {
    nodes: () => root.listNodes(),
    materials: () => root.listMaterials(),
    meshes: () => root.listMeshes(),
    cameras: () => root.listCameras(),
    animations: () => root.listAnimations(),
    skins: () => root.listSkins(),
    scenes: () => root.listScenes()
  };
  const found = lists[list];
  return found ? new Map(found().entries()) : lightsOf(doc, json);
}

const isTexture = (key: string, v: unknown): v is Json & { index: number } => /texture$/i.test(key) && isRecord(v) && typeof v.index === 'number';

/** Calls `at` for each value of an extension that names a thing of the file, with the object that holds it, its key there and its path */
function references(v: unknown, at: (holder: Json, key: string, path: string) => void, path = ''): void {
  if (Array.isArray(v)) v.forEach((x, i) => references(x, at, `${path}/${i}`));
  else if (isRecord(v))
    for (const [k, x] of Object.entries(v)) {
      if (isTexture(k, x) || (k === 'pointer' && typeof x === 'string' && POINTER.test(x))) at(v, k, `${path}/${k}`);
      else references(x, at, `${path}/${k}`);
    }
}

/** Hangs on the document read what the reader leaves out of `json` (whose unknown extensions are those not in `known`) */
export function keep(doc: Document, json: GLTF.IGLTF, known: ReadonlySet<string>): void {
  const extension = doc.createExtension(KeptParts);
  const hang = (p: ExtensibleProperty, kept: Json) => {
    const own = structuredClone(kept);
    const made = new Kept(doc.getGraph());
    references(own, (holder, k, path) => {
      const x = holder[k];
      if (isTexture(k, x)) {
        const def = json.textures?.[x.index];
        const texture = def?.source === undefined ? undefined : doc.getRoot().listTextures()[def.source];
        if (!texture) return;
        made.point(path, texture);
        holder[k] = { ...x, index: -1, sampler: def?.sampler === undefined ? {} : { ...json.samplers?.[def.sampler] } };
      } else {
        const [, list = '', i = ''] = POINTER.exec(String(x)) ?? [];
        const to = listed(doc, json, list).get(Number(i));
        if (to) made.point(path, to);
      }
    });
    made.json = own;
    p.setExtension(NAME, made);
  };
  const unknown = (v: unknown): Json | undefined => {
    const named = Object.entries(fieldsOf(v)).filter(([k]) => !known.has(k));
    return named.length > 0 ? Object.fromEntries(named) : undefined;
  };
  for (const [p, def] of pairs(doc, json)) {
    const extensions = unknown(Reflect.get(def, 'extensions'));
    const kept: Json = extensions ? { extensions } : {};
    if (p.propertyType === 'Root') Object.assign(kept, { asset: { ...json.asset }, required: (json.extensionsRequired ?? []).filter((n) => !known.has(n)) });
    const target = p.propertyType === 'AnimationChannel' ? unknown(fieldsOf(Reflect.get(def, 'target')).extensions) : undefined;
    if (target) kept.target = target;
    if (p.propertyType === 'Camera' && isRecord(Reflect.get(def, 'perspective')) && fieldsOf(Reflect.get(def, 'perspective')).zfar === undefined) kept.endless = true;
    if (Object.keys(kept).length > 0) hang(p, kept);
  }
  // Only what is hung makes the document use it
  if (extension.listProperties().length === 0) extension.dispose();
}

const keptOf = (p: ExtensibleProperty): Kept | null => p.getExtension<Kept>(NAME);

/** Whether a camera has no far end: glTF-Transform gives one that has none its own default */
export const isEndless = (camera: ExtensibleProperty): boolean => keptOf(camera)?.json.endless === true;

/** Says whether a camera has no far end */
export function setEndless(doc: Document, camera: ExtensibleProperty, endless: boolean): void {
  if (isEndless(camera) === endless) return;
  const { endless: _, ...rest } = keptOf(camera)?.json ?? {};
  doc.createExtension(KeptParts);
  const kept = keptOf(camera) ?? new Kept(doc.getGraph());
  kept.json = endless ? { ...rest, endless } : rest;
  camera.setExtension(NAME, kept);
}

/** What a channel's pointer names: the thing, and the rest of the pointer from it ('pbrMetallicRoughness/baseColorFactor'); undefined for a channel with none */
export function pointed(channel: ExtensibleProperty): { of: Property | null; path: string } | undefined {
  const kept = keptOf(channel);
  const pointer = stringOf(fieldsOf(fieldsOf(kept?.json.target).KHR_animation_pointer).pointer);
  if (!kept || pointer === undefined) return undefined;
  return { of: kept.ref('/target/KHR_animation_pointer/pointer'), path: pointer.replace(POINTER, '').replace(/^\//, '') };
}

/** Makes a channel animate the value a pointer names from a thing on (as `pointed` tells it) */
export function pointAt(doc: Document, channel: ExtensibleProperty, of: Property, path: string): void {
  doc.createExtension(KeptParts);
  const kept = new Kept(doc.getGraph());
  // Its place is written with the file (restore)
  kept.json = { target: { KHR_animation_pointer: { pointer: `/${of.propertyType === 'Material' ? 'materials' : `extensions/${LIGHTS}/lights`}/0/${path}` } } };
  kept.point('/target/KHR_animation_pointer/pointer', of);
  channel.setExtension(NAME, kept);
}

/** Drops the channels whose pointer names something no longer there */
export function dropPointless(animation: Animation): void {
  for (const channel of animation.listChannels()) {
    const at = pointed(channel);
    if (at && !at.of && POINTER.test(String(fieldsOf(fieldsOf(keptOf(channel)?.json.target).KHR_animation_pointer).pointer))) channel.dispose();
  }
}

/** Puts back into the JSON written what was kept on the document's properties */
export function restore(doc: Document, out: JSONDocument): JSONDocument {
  const { json } = out;
  const root = doc.getRoot();
  const used = new Set((json.extensionsUsed ?? []).filter((n) => n !== NAME));
  let lights: Map<number, Light> | undefined;
  const placeOf = (list: string, p: Property): number => {
    lights ??= lightsOf(doc, json);
    return [...listed(doc, json, list)].find(([, x]) => x === p)?.[0] ?? -1;
  };
  /** The place of a texture laid with a sampler in the file's list, added to it where none is alike */
  const textureAt = (texture: Texture, sampler: Json): number => {
    const at = <T extends object>(list: T[], item: T) => {
      const found = list.findIndex((x) => JSON.stringify(x) === JSON.stringify(item));
      return found >= 0 ? found : list.push(item) - 1;
    };
    json.textures ??= [];
    json.samplers ??= [];
    const source = root.listTextures().indexOf(texture);
    return at<GLTF.ITexture>(json.textures, Object.keys(sampler).length > 0 ? { source, sampler: at<GLTF.ISampler>(json.samplers, sampler) } : { source });
  };
  for (const [p, def] of pairs(doc, json)) {
    const kept = keptOf(p);
    if (!kept) continue;
    const own = structuredClone(kept.json);
    references(own, (holder, k, path) => {
      const to = kept.ref(path);
      const x = holder[k];
      if (!to) return;
      if (isTexture(k, x)) {
        const { sampler, ...rest } = x;
        const texture = root.listTextures().find((t) => t === to);
        if (texture) holder[k] = { ...rest, index: textureAt(texture, fieldsOf(sampler)) };
      } else holder[k] = String(x).replace(POINTER, (_, list: string) => `/${list}/${placeOf(list, to)}`);
    });
    const add = (to: object, extensions: unknown) => {
      if (!isRecord(extensions)) return;
      Object.keys(extensions).forEach((n) => used.add(n));
      Reflect.set(to, 'extensions', { ...fieldsOf(Reflect.get(to, 'extensions')), ...extensions });
    };
    add(def, own.extensions);
    const target: unknown = Reflect.get(def, 'target');
    if (own.target && isRecord(target)) {
      add(target, own.target);
      if ('KHR_animation_pointer' in fieldsOf(own.target)) target.path = 'pointer';
    }
    if (own.endless) Reflect.deleteProperty(fieldsOf(Reflect.get(def, 'perspective')), 'zfar');
    if (isRecord(own.asset)) Object.assign(json.asset, own.asset);
    const required = listOf(own.required).flatMap((n) => stringOf(n) ?? []);
    if (required.length > 0) json.extensionsRequired = [...new Set([...(json.extensionsRequired ?? []), ...required])];
  }
  // The names glTF-Transform makes up for morph targets that have none are their numbers
  for (const mesh of json.meshes ?? []) {
    const { targetNames, ...extras } = fieldsOf(mesh.extras);
    if (Array.isArray(targetNames) && targetNames.every((n, i) => n === String(i))) {
      if (Object.keys(extras).length > 0) mesh.extras = extras;
      else delete mesh.extras;
    }
  }
  json.extensionsUsed = [...used];
  if (json.extensionsUsed.length === 0) delete json.extensionsUsed;
  json.extensionsRequired = json.extensionsRequired?.filter((n) => n !== NAME && used.has(n));
  if (!json.extensionsRequired?.length) delete json.extensionsRequired;
  return out;
}
