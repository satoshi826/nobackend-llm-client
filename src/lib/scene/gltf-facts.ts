// What a file sets that the editor has no value for, as names and values to show: every thing's JSON, less what the
// editor shows elsewhere (SHOWN). So whatever a file says of a thing, in its extras or in an extension nobody knows, is
// among its facts. Names are the file's own, without the `extensions` between them ('KHR_materials_variants.variants').
import { ImageUtils, type Document, type GLTF, type Property, type Texture } from '@gltf-transform/core';
import { fieldsOf, finiteOf, isRecord, listOf, stringOf } from '../parse';
import type { Fact, FileFacts, TextureFact, TextureWrap } from './model';

/** By thing, what is shown as the editor's own values (or is only where the data lies) */
const SHOWN = {
  file: ['asset.version', 'scene', 'scenes', 'nodes', 'cameras', 'skins', 'textures', 'images', 'samplers', 'materials', 'meshes', 'animations', 'accessors', 'bufferViews', 'buffers', 'extensionsUsed', 'KHR_lights_punctual'],
  scene: ['nodes', 'extras.environment', 'extras.background', 'extras.render', 'extras.sun', 'extras.animation'],
  animation: ['name', 'channels', 'samplers', 'extras.length', 'extras.camera'],
  object: ['name', 'mesh', 'camera', 'skin', 'children', 'translation', 'rotation', 'scale', 'weights', 'KHR_lights_punctual', 'KHR_node_visibility.visible', 'EXT_mesh_gpu_instancing'],
  mesh: ['name', 'primitives', 'weights', 'extras.targetNames'],
  primitive: ['attributes', 'indices', 'material', 'mode', 'targets'],
  light: ['type', 'color', 'intensity', 'range', 'spot.innerConeAngle', 'spot.outerConeAngle'],
  lens: ['type', 'perspective.yfov', 'perspective.znear', 'perspective.zfar', 'orthographic'],
  skin: ['name', 'joints', 'inverseBindMatrices'],
  camera: ['camera', 'translation', 'rotation', 'children'],
  shot: ['type', 'perspective.yfov', 'extras.fStop', 'extras.focusDistance', 'extras.target', 'extras.focusOn'],
  sun: ['rotation', 'children', 'KHR_lights_punctual'],
  sunLight: ['type', 'color', 'intensity', 'extras.angularDiameter'],
  hanging: ['children', 'KHR_lights_punctual.light'],
  material: [
    'name', 'alphaMode', 'alphaCutoff', 'doubleSided', 'emissiveFactor',
    'pbrMetallicRoughness.baseColorFactor', 'pbrMetallicRoughness.metallicFactor', 'pbrMetallicRoughness.roughnessFactor',
    'KHR_materials_unlit', 'KHR_materials_transmission.transmissionFactor', 'KHR_materials_ior.ior',
    'KHR_materials_volume.thicknessFactor', 'KHR_materials_volume.attenuationDistance', 'KHR_materials_volume.attenuationColor',
    'KHR_materials_dispersion.dispersion', 'KHR_materials_clearcoat.clearcoatFactor', 'KHR_materials_clearcoat.clearcoatRoughnessFactor',
    'KHR_materials_sheen.sheenColorFactor', 'KHR_materials_sheen.sheenRoughnessFactor',
    'KHR_materials_specular.specularFactor', 'KHR_materials_specular.specularColorFactor',
    'KHR_materials_anisotropy.anisotropyStrength', 'KHR_materials_anisotropy.anisotropyRotation',
    'KHR_materials_iridescence.iridescenceFactor', 'KHR_materials_iridescence.iridescenceIor', 'KHR_materials_iridescence.iridescenceThicknessMaximum',
    'KHR_materials_diffuse_transmission.diffuseTransmissionFactor', 'KHR_materials_diffuse_transmission.diffuseTransmissionColorFactor',
    'KHR_materials_scatter.scatterStrengthFactor', 'KHR_materials_scatter.multiscatterColorFactor', 'KHR_materials_scatter.scatterAnisotropy',
    'KHR_materials_emissive_strength.emissiveStrength'
  ],
  texture: ['index', 'texCoord', 'scale', 'strength', 'KHR_texture_transform'],
  sampler: ['wrapS', 'wrapT', 'magFilter'],
  image: ['name', 'mimeType', 'bufferView', 'uri']
} as const;

/** A fact's text at most, and the facts of one thing: a file may hold a table in its extras */
const TEXT = 500;
const FACTS = 200;

const text = (v: unknown): string => {
  const t = typeof v === 'number' ? String(Number(v.toPrecision(6))) : typeof v === 'string' ? v : Array.isArray(v) ? v.map(text).join(', ') : v === undefined ? '' : JSON.stringify(v);
  return t.length > TEXT ? `${t.slice(0, TEXT)}…` : t;
};

const isPlain = (v: unknown): boolean => v === null || typeof v !== 'object' || (Array.isArray(v) && v.every(isPlain));

/** The values of a thing that are not in `shown`, under their names; `as` gives what one is to be read as, where not as it is */
function facts(def: unknown, shown: readonly string[], prefix = '', as?: (key: string, v: unknown) => unknown): Fact[] {
  const out: Fact[] = [];
  const visit = (raw: unknown, key: string, name: string) => {
    if (shown.includes(name) || raw === undefined) return;
    const v = as?.(key, raw) ?? raw;
    const named = Array.isArray(v) && v.every((x) => isRecord(x) && Object.keys(x).join() === 'name') ? v.map((x) => fieldsOf(x).name) : v;
    if (isPlain(named)) out.push({ name: prefix + name, value: text(named) });
    else if (Object.keys(fieldsOf(v)).length === 0 && !Array.isArray(v)) out.push({ name: prefix + name, value: '' });
    else children(v, name);
  };
  const children = (v: unknown, name: string) => {
    for (const [k, x] of Object.entries(Array.isArray(v) ? Object.fromEntries(v.entries()) : fieldsOf(v))) {
      if (k === 'extensions') children(x, name);
      else visit(x, k, name ? `${name}.${k}` : k);
    }
  };
  children(def, '');
  return out.length > FACTS ? [...out.slice(0, FACTS), { name: '…', value: `+${out.length - FACTS}` }] : out;
}

const WRAPS: Record<number, TextureWrap> = { 33071: 'clamp', 33648: 'mirror', 10497: 'repeat' };
const FILTERS: Record<number, string> = { 9728: 'NEAREST', 9729: 'LINEAR', 9984: 'NEAREST_MIPMAP_NEAREST', 9985: 'LINEAR_MIPMAP_NEAREST', 9986: 'NEAREST_MIPMAP_LINEAR', 9987: 'LINEAR_MIPMAP_LINEAR' };
const pair = (v: unknown, missing: number): [number, number] => {
  const [x, y] = listOf(v);
  return [finiteOf(x) ?? missing, finiteOf(y) ?? missing];
};

/** Of a picture: its size ('' for one that is broken or of a kind unknown), its bytes, and a number for them, another one for others */
function measured(texture: Texture): { size: string; bytes: number; sum: number } {
  const bytes = texture.getImage() ?? new Uint8Array();
  let sum = 0x811c9dc5;
  for (const b of bytes) sum = Math.imul(sum ^ b, 0x01000193) >>> 0;
  let size = '';
  try {
    size = ImageUtils.getSize(bytes, texture.getMimeType())?.join(' × ') ?? '';
  } catch {
    // broken
  }
  return { size, bytes: bytes.byteLength, sum };
}

export interface Facts {
  /** Of an object's node, with its mesh, light, camera and skin */
  object(node: number): Fact[];
  material(index: number): { textures: TextureFact[]; facts: Fact[] };
  file: FileFacts;
}

/**
 * The facts of a document as written (`json`, its indices the document's). camera, sun: the nodes that are the
 * editor's own; scene: the one it edits
 */
export function readFacts(doc: Document, json: GLTF.IGLTF, { scene, camera, sun }: { scene: number; camera: number; sun: number }): Facts {
  const root = doc.getRoot();
  const nameAt = (list: readonly { name?: string }[] | undefined, i: unknown) => (typeof i === 'number' ? list?.[i]?.name || `#${i}` : undefined);
  const variants = listOf(fieldsOf(json.extensions?.KHR_materials_variants).variants).map((v) => stringOf(fieldsOf(v).name) ?? '');
  const lights = listOf(fieldsOf(json.extensions?.KHR_lights_punctual).lights);
  const lightOf = (node: number) => lights[finiteOf(fieldsOf(json.nodes?.[node]?.extensions?.KHR_lights_punctual).light) ?? -1];
  /** What a thing named by its index is called */
  const named = (key: string, v: unknown): unknown => {
    if (key === 'material') return nameAt(json.materials, v);
    if (key === 'mesh') return nameAt(json.meshes, v);
    if (key === 'camera') return nameAt(json.cameras, v);
    if (key === 'skin') return nameAt(json.skins, v);
    if (key === 'skeleton') return nameAt(json.nodes, v);
    if (key === 'variants' && listOf(v).every((x) => typeof x === 'number')) return listOf(v).map((x) => variants[Number(x)] ?? x);
    return undefined;
  };
  const of = (def: unknown, shown: readonly string[], prefix = '') => facts(def, shown, prefix, named);
  /** What hangs under a node that is no object, all of it: nothing else shows it */
  const under = (node: number, prefix = ''): Fact[] =>
    (json.nodes?.[node]?.children ?? []).flatMap((c) => {
      const name = `${prefix}${nameAt(json.nodes, c) ?? ''}`;
      return [{ name, value: '' }, ...of({ ...json.nodes?.[c], name: undefined }, SHOWN.hanging, `${name}.`), ...of(lightOf(c), [], `${name}.light.`), ...under(c, `${name}.`)];
    });
  const mesh = (index: number | undefined): Fact[] => {
    const def = index === undefined ? undefined : json.meshes?.[index];
    const custom = [...new Set((def?.primitives ?? []).flatMap((p) => Object.keys(p.attributes)))].filter((a) => a.startsWith('_') || a === 'TANGENT');
    return [
      ...of(def, SHOWN.mesh, 'mesh.'),
      ...(custom.length > 0 ? [{ name: 'mesh.attributes', value: custom.join(', ') }] : []),
      ...(def?.primitives ?? []).flatMap((p, i) => of(p, SHOWN.primitive, `mesh.primitives.${i}.`))
    ];
  };

  // A picture is often laid for several values
  const pictures = new Map<Texture, ReturnType<typeof measured>>();
  const pictureOf = (texture: Texture | undefined) => {
    if (!texture) return { size: '', bytes: 0, sum: 0 };
    const known = pictures.get(texture) ?? measured(texture);
    pictures.set(texture, known);
    return known;
  };

  const textureOf = (slot: string, def: GLTF.ITextureInfo): { texture: TextureFact; facts: Fact[] } => {
    const laid = json.textures?.[def.index];
    // The picture an extension holds (EXT_texture_webp) takes the place of the plain one
    const source = Object.values(fieldsOf(laid?.extensions)).map((x) => finiteOf(fieldsOf(x).source)).find((x) => x !== undefined) ?? laid?.source ?? -1;
    const image = json.images?.[source];
    const texture = root.listTextures()[source];
    const picture = pictureOf(texture);
    const sampler = json.samplers?.[laid?.sampler ?? -1];
    const place = fieldsOf(def.extensions?.KHR_texture_transform);
    return {
      texture: {
        slot,
        name: image?.name || image?.uri || '',
        size: picture.size,
        type: texture?.getMimeType() ?? '',
        bytes: picture.bytes,
        sum: picture.sum,
        uv: finiteOf(place.texCoord) ?? def.texCoord ?? 0,
        offset: pair(place.offset, 0),
        rotation: ((finiteOf(place.rotation) ?? 0) * 180) / Math.PI,
        scale: pair(place.scale, 1),
        strength: finiteOf(Reflect.get(def, 'scale')) ?? finiteOf(Reflect.get(def, 'strength')) ?? 1,
        wrap: [WRAPS[sampler?.wrapS ?? 10497] ?? 'repeat', WRAPS[sampler?.wrapT ?? 10497] ?? 'repeat'],
        pixelated: sampler?.magFilter === 9728
      },
      facts: [
        ...of(def, SHOWN.texture, `${slot}.`),
        ...facts(sampler, SHOWN.sampler, `${slot}.sampler.`, (key, v) => (key === 'minFilter' ? FILTERS[Number(v)] : undefined)),
        ...of(image, SHOWN.image, `${slot}.image.`)
      ]
    };
  };

  /** A material's textures wherever they hang in it, and the rest of it */
  const material = (index: number) => {
    const found: { slot: string; def: GLTF.ITextureInfo }[] = [];
    const without = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(without);
      if (!isRecord(v)) return v;
      return Object.fromEntries(
        Object.entries(v).flatMap(([k, x]) => {
          const at = finiteOf(fieldsOf(x).index);
          if (at === undefined || !/texture$/i.test(k) || !isRecord(x)) return [[k, k === 'extras' ? x : without(x)]];
          found.push({ slot: k, def: { ...x, index: at } });
          return [];
        })
      );
    };
    const rest = without(json.materials?.[index]);
    const textures = found.map(({ slot, def }) => textureOf(slot, def));
    // An extension or a part left with nothing once its textures are out says nothing more
    const left = of(rest, SHOWN.material).filter((f) => f.value !== '' || !found.length || !/^(KHR_|pbrMetallicRoughness)/.test(f.name));
    return { textures: textures.map((t) => t.texture), facts: [...left, ...textures.flatMap((t) => t.facts)] };
  };

  const reached = new Set<Property>();
  root.listScenes().forEach((s) => s.traverse((n) => reached.add(n)));
  const spare = (p: Property) => p.listParents().every((q) => q === root);
  const unused = (kind: FileFacts['unused'][number]['kind'], things: readonly Property[], is: (p: Property) => boolean = spare) =>
    things.flatMap((p, i) => (is(p) ? [{ kind, name: p.getName() || `#${i}` }] : []));

  const shot = json.cameras?.[json.nodes?.[camera]?.camera ?? -1];
  return {
    object: (i) => {
      const node = json.nodes?.[i];
      return [
        ...of(node, SHOWN.object),
        ...mesh(node?.mesh),
        ...of(lightOf(i), SHOWN.light, 'light.'),
        ...of(json.cameras?.[node?.camera ?? -1], SHOWN.lens, 'camera.'),
        ...of(json.skins?.[node?.skin ?? -1], SHOWN.skin, 'skin.')
      ];
    },
    material,
    file: {
      scenes: (json.scenes ?? []).flatMap((s, i) => {
        const nodes: string[] = [];
        root.listScenes()[i]?.traverse((n) => nodes.push(n.getName() || `#${root.listNodes().indexOf(n)}`));
        return i === scene ? [] : [{ name: s.name || `#${i}`, nodes: nodes.length > FACTS ? [...nodes.slice(0, FACTS), `+${nodes.length - FACTS}`] : nodes }];
      }),
      unused: [
        ...unused('node', root.listNodes(), (n) => !reached.has(n)),
        ...unused('mesh', root.listMeshes()),
        ...unused('material', root.listMaterials()),
        ...unused('texture', root.listTextures()),
        ...unused('camera', root.listCameras()),
        ...unused('skin', root.listSkins()),
        ...unused('light', root.listExtensionsUsed().flatMap((e) => e.listProperties()).filter((p) => p.propertyType === 'Light'), (p) => p.listParents().length === 0)
      ],
      camera: camera < 0 ? [] : [...of(json.nodes?.[camera], SHOWN.camera), ...of(lightOf(camera), [], 'light.'), ...of(shot, SHOWN.shot, 'camera.'), ...under(camera)],
      sun: sun < 0 ? [] : [...of(json.nodes?.[sun], SHOWN.sun), ...of(lightOf(sun), SHOWN.sunLight, 'light.'), ...(sun === camera ? [] : under(sun))],
      facts: [
        ...of(json, SHOWN.file),
        ...of(json.scenes?.[scene], SHOWN.scene, 'scene.'),
        ...(json.animations ?? []).flatMap((a, i) => of(a, SHOWN.animation, `${a.name || `Animation ${i + 1}`}.`))
      ]
    }
  };
}
