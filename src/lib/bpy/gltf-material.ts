// A material as Blender's glTF exporter writes it: the Principled BSDF's values and the images its links lead to, in
// glTF's PBR and its extensions; and which color attribute shows on the mesh
import type { Json } from './gltfread';
import { pixelsOf } from './image-file';
import { at, f32 } from './math';
import { png } from './png';
import { Image, linkedInput, NodeGroup, type Material, type NodeLink, type ShaderNode, unsupported } from './scene';



/** The file's textures, gathered from its materials */
export class Textures {
  readonly textures: Json[] = [];
  readonly samplers: Json[] = [];
  readonly images: Json[] = [];
  private readonly made = new Map<string, number>();
  private readonly store: (file: Uint8Array) => number;
  private readonly used: Set<string>;
  /** What puts a file's bytes in the glTF, giving its buffer view */
  constructor(store: (file: Uint8Array) => number, used: Set<string>) {
    this.store = store;
    this.used = used;
  }

  /** A texture's index: an image with the way a node reads it */
  add(node: ShaderNode, sources: Source[]): number {
    const sampler = this.keep(this.samplers, samplerOf(node));
    const source = this.image(sources);
    // glTF itself has PNG and JPEG only
    if (this.images[source]?.mimeType !== 'image/webp') return this.keep(this.textures, { sampler, source });
    this.used.add('EXT_texture_webp');
    return this.keep(this.textures, { extensions: { EXT_texture_webp: { source } }, sampler });
  }

  private keep(list: Json[], item: Json): number {
    const key = JSON.stringify(item);
    const have = list.findIndex((x) => JSON.stringify(x) === key);
    return have >= 0 ? have : list.push(item) - 1;
  }

  /** An image as it is, or one made of channels of others, white where none goes */
  private image(sources: Source[]): number {
    const images = [...new Set(sources.map((s) => s.image))];
    const [first] = images;
    if (!first) return -1;
    const whole = images.length === 1 && (sources.length > 1 || sources[0]?.from === undefined) && sources.every((s) => s.from === s.to);
    // A picture read from a file goes by the file's name, and one read twice is one
    const name = images.map((i) => (i.file ? i.path.replace(/^.*\//, '').replace(/\.[^.]*$/, '') : i.name)).join('-');
    const id = (i: Image): string => (i.unchanged ? `${i.path} ${i.unchanged.crc}` : `${i.name}|`);
    const key = whole ? id(first) : sources.map((s) => `${id(s.image)} ${s.from}>${s.to}`).join();
    const have = this.made.get(key);
    if (have !== undefined) return have;
    const keep = (bytes: Uint8Array, mimeType: string): number => {
      const index = this.images.push({ bufferView: this.store(bytes), mimeType, name }) - 1;
      this.made.set(key, index);
      return index;
    };
    if (whole && first.unchanged) return keep(first.unchanged.bytes, `image/${first.unchanged.format.toLowerCase()}`);
    const { width, height } = first;
    if (images.some((i) => i.width !== width || i.height !== height)) throw unsupported(`Exporting images of different sizes in one texture (${name})`, 'Make them the same size.');
    const alpha = whole ? first.alpha : sources.some((s) => s.to === 3);
    const channels = alpha ? 4 : 3;
    const out = new Uint8Array(width * height * channels).fill(255);
    for (let c = 0; c < channels; c++) {
      const s = whole ? { image: first, from: c } : (sources.find((x) => x.to === c) ?? sources.find((x) => x.to === undefined && c < 3));
      if (!s) continue;
      const pixels = whole ? s.image.written() : pixelsOf(s.image);
      // Blender's first row is the bottom one
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) out[((height - 1 - y) * width + x) * channels + c] = pixels[(y * width + x) * 4 + (s.from ?? c)] ?? 0;
    }
    return keep(png(width, height, channels, out), 'image/png');
  }
}

/** An image's channel and where it goes in the texture; without them, its color as it is */
interface Source {
  image: Image;
  from?: number;
  to?: number;
}

function samplerOf(node: ShaderNode): Json {
  const near = node.props.get('interpolation') === 'Closest';
  const wrap = { REPEAT: undefined, EXTEND: 33071, CLIP: 33071, MIRROR: 33648 }[String(node.props.get('extension'))];
  return { magFilter: near ? 9728 : 9729, minFilter: near ? 9984 : 9987, ...(wrap && { wrapS: wrap, wrapT: wrap }) };
}

const linkTo = (m: Material, node: ShaderNode, socket: string): NodeLink | undefined => m.links.find((l) => l.to === node && l.toSocket === socket);

/** An Image Texture an input's link leads to, whatever is between, and the channel a Separate Color takes from it */
interface Found {
  node: ShaderNode;
  image: Image;
  channel?: number;
}
function imageAt(m: Material, node: ShaderNode, socket: string, seen = new Set<NodeLink>()): Found | undefined {
  const link = linkTo(m, node, socket);
  if (!link || seen.has(link)) return undefined;
  seen.add(link);
  const { from } = link;
  const image = from.props.get('image');
  if (from.idname === 'ShaderNodeTexImage') return image instanceof Image ? { node: from, image, ...(link.fromSocket === 'Alpha' && { channel: 3 }) } : undefined;
  for (const { id } of from.kind.inputs) {
    const hit = imageAt(m, from, id, seen);
    if (hit) return from.idname === 'ShaderNodeSeparateColor' || from.idname === 'ShaderNodeSeparateXYZ' ? { ...hit, channel: from.kind.outputs.findIndex((o) => o.id === link.fromSocket) } : hit;
  }
  return undefined;
}

/** The nodes that multiply their two inputs in full, which the exporter takes apart: with a constant, it is the factor */
function multiplied(n: ShaderNode): [string, string] | undefined {
  if (n.idname === 'ShaderNodeMix') return n.props.get('data_type') === 'RGBA' && n.props.get('blend_type') === 'MULTIPLY' && n.inputs.get('Factor_Float') === 1 ? ['A_Color', 'B_Color'] : undefined;
  return n.idname === 'ShaderNodeMath' && n.props.get('operation') === 'MULTIPLY' ? ['Value', 'Value_001'] : undefined;
}

/** A socket's value, when no texture or attribute has a part in it: its own, a constant node's, or their product */
function constant(m: Material, node: ShaderNode, socket: string): number[] | undefined {
  const link = linkTo(m, node, socket);
  const { from } = link ?? {};
  if (from && multiplied(from)) {
    const [a, b] = (multiplied(from) ?? []).map((s) => constant(m, from, s));
    return a && b && a.map((x, i) => f32(x * at(b, i)));
  }
  const v = !link ? node.inputs.get(socket) : from?.idname === 'ShaderNodeRGB' || from?.idname === 'ShaderNodeValue' ? from.outputValue(link.fromSocket) : undefined;
  return typeof v === 'number' ? [v] : Array.isArray(v) ? v : undefined;
}

/** What a socket's texture or attribute is multiplied by: the constant beside it */
function factor(m: Material, node: ShaderNode, socket: string): number[] | undefined {
  const from = linkTo(m, node, socket)?.from;
  return from && multiplied(from)?.flatMap((s) => [constant(m, from, s)]).find(Boolean);
}

/** The color attribute that feeds a socket straight or multiplied: its name, '' for the one renders show */
function colorAttribute(m: Material, node: ShaderNode, socket: string): string | undefined {
  const link = linkTo(m, node, socket);
  if (!link) return undefined;
  const { from } = link;
  if (from.idname === 'ShaderNodeVertexColor') return String(from.props.get('layer_name'));
  if (from.idname === 'ShaderNodeAttribute') return from.props.get('attribute_type') === 'GEOMETRY' ? String(from.props.get('attribute_name')) : undefined;
  const pair = from.idname === 'ShaderNodeMix' && multiplied(from);
  return pair ? (colorAttribute(m, from, pair[0]) ?? colorAttribute(m, from, pair[1])) : undefined;
}

/** The color attributes a material uses: for its color, and for its alpha */
export function usedColors(m: Material): { color?: string; alpha: boolean } {
  const bsdf = m.surfaceBsdf();
  return bsdf ? { color: colorAttribute(m, bsdf, 'Base Color'), alpha: colorAttribute(m, bsdf, 'Alpha') !== undefined } : { alpha: false };
}

const uvName = (n: ShaderNode): string | undefined => (n.idname === 'ShaderNodeUVMap' ? String(n.props.get('uv_map')) : n.idname === 'ShaderNodeAttribute' ? String(n.props.get('attribute_name')) : undefined);
/** Whether a material names UV maps, whose place depends on the mesh */
export const namesUvs = (m: Material): boolean => m.nodes.some((n) => uvName(n) !== undefined);

/** Where on the image a node reads: which UV map, moved as a Mapping node says */
function placement(m: Material, node: ShaderNode, uvs: string[]): Json {
  let from = linkTo(m, node, 'Vector')?.from;
  const out: Json = {};
  if (from?.idname === 'ShaderNodeMapping') {
    const vectors = ['Location', 'Rotation', 'Scale'].map((k) => {
      if (from && linkedInput(m, from, k)) throw unsupported(`Exporting a Mapping node whose ${k} is linked`, 'Give it as a value.');
      const v = from?.inputs.get(k);
      return Array.isArray(v) ? v : [0, 0, 0];
    });
    const transform = mapped(vectors, String(from.props.get('vector_type')));
    if (Object.keys(transform).length) out.extensions = { KHR_texture_transform: transform };
    from = linkTo(m, from, 'Vector')?.from;
  }
  const layer = from ? uvs.indexOf(uvName(from) ?? '') : 0;
  if (layer > 0) out.texCoord = layer;
  return out;
}

/** A Mapping node's place, turn and size as KHR_texture_transform has them, whose V runs down */
function mapped([loc = [], rot = [], size = []]: number[][], type: string): Json {
  const [x, y, turn, sx, sy] = [at(loc, 0), at(loc, 1), at(rot, 2), at(size, 0), at(size, 1)];
  if ((type !== 'POINT' && type !== 'TEXTURE') || at(rot, 0) || at(rot, 1) || (type === 'TEXTURE' && turn)) throw unsupported('Exporting this Mapping node', "Use vector_type 'POINT', and turn about Z only.");
  const texture = type === 'TEXTURE';
  const scale = texture ? [1 / sx, 1 / sy] : [sx, sy];
  const offset = texture ? [-x / sx, 1 - (1 - y) / sy] : [x - Math.sin(turn) * sy, 1 - y - Math.cos(turn) * sy];
  return {
    ...(offset.some((v) => v !== 0) && { offset: offset.map((v) => v + 0) }),
    ...(turn && { rotation: turn }),
    ...(scale.some((v) => v !== 1) && { scale })
  };
}

const nameOf = (x: unknown): string => (x instanceof NodeGroup ? x.name : '');

/**
 * An input of the group glTF Material Output, which holds what glTF has and the Principled BSDF has not: how thick a
 * solid is, and where light does not come in. Nothing when it is 0
 */
function fromGroup(m: Material, name: string): { image?: Found; linked: boolean; value: unknown } | undefined {
  const group = m.nodes.find((n) => /^gltf (material output|settings)/i.test(nameOf(n.props.get('node_tree'))));
  const id = group?.kind.inputs.find((s) => s.n === name)?.id;
  if (!group || id === undefined) return undefined;
  const linked = linkedInput(m, group, id);
  const value = group.inputs.get(id);
  return linked || value !== 0 ? { image: imageAt(m, group, id), linked, value } : undefined;
}

/** How light fades in a solid, by the Volume Absorption at the output: the color left after a distance. Its own values count, not what is linked to them */
function absorption(m: Material): Json {
  const out = m.nodes.find((n) => n.idname === 'ShaderNodeOutputMaterial');
  const node = out && linkTo(m, out, 'Volume')?.from;
  if (node?.idname !== 'ShaderNodeVolumeAbsorption') return {};
  const [color, density] = [node.inputs.get('Color'), node.inputs.get('Density')];
  return { attenuationColor: Array.isArray(color) ? color.slice(0, 3) : [1, 1, 1], ...(typeof density === 'number' && density !== 0 && { attenuationDistance: 1 / density }) };
}

/** Inputs of the Principled BSDF whose images Blender's exporter writes, and this does not */
const NO_IMAGE = ['Coat Roughness', 'Coat Normal', 'Sheen Weight', 'Sheen Tint', 'Sheen Roughness', 'Specular Tint', 'IOR'];

/** Emission as glTF has it: a factor up to 1, and what is above it as a strength */
function emission(json: Json, ext: Json, color: number[], strength: number): void {
  const light = color.slice(0, 3).map((c) => c * strength);
  const top = Math.max(...light);
  if (top <= 0) return;
  json.emissiveFactor = top > 1 ? light.map((c) => c / top) : light;
  if (top > 1) ext.KHR_materials_emissive_strength = { emissiveStrength: top };
}

/** A material as the exporter turns the shader that makes its surface into glTF's PBR and its extensions; uvs: its mesh's UV maps */
export function materialJson(m: Material, used: Set<string>, textures: Textures, uvs: string[]): Json {
  const json: Json = {};
  const ext: Json = {};
  const texture = (found: Found, sources: Source[]): Json => {
    const info: Json = { index: textures.add(found.node, sources), ...placement(m, found.node, uvs) };
    if (info.extensions) used.add('KHR_texture_transform');
    return info;
  };
  const whole = (found: Found): Json => texture(found, [{ image: found.image }]);
  const finish = (pbr: Json): Json => {
    if (Object.keys(ext).length) {
      json.extensions = ext;
      for (const k of Object.keys(ext)) used.add(k);
    }
    json.name = m.name;
    json.pbrMetallicRoughness = pbr;
    return json;
  };

  const bsdf = m.surfaceBsdf();
  const emitter = m.surfaceNode('ShaderNodeEmission');
  const thickness = fromGroup(m, 'Thickness');
  // A solid shows its outside only
  const sides = thickness ? false : !m.useBackfaceCulling || undefined;
  if (!bsdf && emitter) {
    // An Emission shader as the surface: emissive only, on black
    if (sides !== undefined) json.doubleSided = sides;
    emission(json, ext, constant(m, emitter, 'Color') ?? factor(m, emitter, 'Color') ?? [1, 1, 1], (constant(m, emitter, 'Strength') ?? factor(m, emitter, 'Strength') ?? [1])[0] ?? 1);
    const image = imageAt(m, emitter, 'Color');
    if (image) json.emissiveTexture = whole(image);
    return finish({ baseColorFactor: [0, 0, 0, 1] });
  }
  if (!bsdf) {
    json.name = m.name;
    return json;
  }
  for (const k of NO_IMAGE) if (imageAt(m, bsdf, k)) throw unsupported(`Exporting an image linked to ${k}`, 'Give it as a value.');

  /** An input's value: its constant, or what multiplies its texture; none leaves glTF's default */
  const value = (name: string): number[] | undefined => constant(m, bsdf, name) ?? factor(m, bsdf, name);
  const number = (name: string, d: number): number => value(name)?.[0] ?? d;
  const base = value('Base Color') ?? [1, 1, 1];
  const alpha = number('Alpha', 1);
  if (alpha < 1 || !constant(m, bsdf, 'Alpha')) json.alphaMode = 'BLEND';
  if (sides !== undefined) json.doubleSided = sides;

  const glow = number('Emission Strength', 1);
  emission(json, ext, value('Emission Color') ?? [1, 1, 1], glow);
  const glowImage = imageAt(m, bsdf, 'Emission Color');
  if (glowImage) json.emissiveTexture = whole(glowImage);

  /** A weight an extension has: nothing at 0, or when it is linked to what is neither a constant nor an image */
  const weight = (name: string): { factor: number; image?: Found } | undefined => {
    const image = imageAt(m, bsdf, name);
    const w = image ? number(name, 1) : (constant(m, bsdf, name)?.[0] ?? 0);
    return w > 0 ? { factor: w, image } : undefined;
  };
  const coat = weight('Coat Weight');
  if (coat) {
    // The exporter leaves out the coat roughness at its Blender default, 0.03
    const rough = constant(m, bsdf, 'Coat Roughness')?.[0] ?? f32(0.03);
    ext.KHR_materials_clearcoat = { clearcoatFactor: coat.factor, ...(rough !== f32(0.03) && { clearcoatRoughnessFactor: rough }), ...(coat.image && { clearcoatTexture: whole(coat.image) }) };
  }
  const trans = weight('Transmission Weight');
  if (trans) ext.KHR_materials_transmission = { transmissionFactor: trans.factor, ...(trans.image && { transmissionTexture: whole(trans.image) }) };
  if (trans && thickness) ext.KHR_materials_volume = { ...(thickness.image ? { thicknessFactor: 1, thicknessTexture: whole(thickness.image) } : !thickness.linked && { thicknessFactor: thickness.value }), ...absorption(m) };
  const occlusion = fromGroup(m, 'Occlusion')?.image;
  if (occlusion) json.occlusionTexture = whole(occlusion);
  const specImage = imageAt(m, bsdf, 'Specular IOR Level');
  const spec = (constant(m, bsdf, 'Specular IOR Level')?.[0] ?? 0.5) * 2;
  const tint = (constant(m, bsdf, 'Specular Tint') ?? [1, 1, 1]).slice(0, 3).map((x) => x * spec);
  if (specImage || tint.some((x) => x !== 1)) ext.KHR_materials_specular = { ...(tint.some((x) => x !== 1) && { specularColorFactor: tint }), ...(specImage && { specularTexture: whole(specImage) }) };
  if ((constant(m, bsdf, 'Sheen Weight')?.[0] ?? 0) > 0) {
    ext.KHR_materials_sheen = { sheenColorFactor: (constant(m, bsdf, 'Sheen Tint') ?? [1, 1, 1]).slice(0, 3), sheenRoughnessFactor: constant(m, bsdf, 'Sheen Roughness')?.[0] ?? 0.5 };
  }
  const ior = constant(m, bsdf, 'IOR')?.[0] ?? 1.5;
  // The exporter writes the IOR only beside an extension that uses it, and for a solid
  if ((thickness || ext.KHR_materials_transmission !== undefined || ext.KHR_materials_specular !== undefined) && f32(ior) !== 1.5) ext.KHR_materials_ior = { ior };

  const normal = imageAt(m, bsdf, 'Normal');
  if (normal) {
    const map = linkTo(m, bsdf, 'Normal')?.from;
    const strength = map?.idname === 'ShaderNodeNormalMap' ? (constant(m, map, 'Strength')?.[0] ?? 1) : 1;
    json.normalTexture = { ...whole(normal), ...(strength !== 1 && { scale: strength }) };
  }

  const pbr: Json = {};
  const color = [at(base, 0), at(base, 1), at(base, 2), alpha];
  if (color.some((x) => x !== 1)) pbr.baseColorFactor = color;
  const colorImage = imageAt(m, bsdf, 'Base Color');
  const alphaImage = imageAt(m, bsdf, 'Alpha');
  if (alphaImage && alphaImage.channel !== 3) throw unsupported("Exporting an image's color linked to Alpha", "Link the Image Texture's Alpha output.");
  const shown = colorImage ?? alphaImage;
  if (shown) pbr.baseColorTexture = texture(shown, [...(colorImage ? [{ image: colorImage.image }] : []), ...(alphaImage ? [{ image: alphaImage.image, from: 3, to: 3 }] : [])]);
  const metallic = number('Metallic', 1);
  const roughness = number('Roughness', 1);
  if (metallic !== 1) pbr.metallicFactor = metallic;
  const metalImage = imageAt(m, bsdf, 'Metallic');
  const roughImage = imageAt(m, bsdf, 'Roughness');
  const surface = metalImage ?? roughImage;
  if (surface) pbr.metallicRoughnessTexture = texture(surface, [...(metalImage ? [{ image: metalImage.image, from: metalImage.channel ?? 2, to: 2 }] : []), ...(roughImage ? [{ image: roughImage.image, from: roughImage.channel ?? 1, to: 1 }] : [])]);
  if (roughness !== 1) pbr.roughnessFactor = roughness;
  return finish(pbr);
}
