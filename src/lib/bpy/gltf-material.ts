// A material as Blender's glTF exporter writes it: the Principled BSDF's values and the images its links lead to, in
// glTF's PBR and its extensions; and which color attribute shows on the mesh
import { obj, type Json } from './gltfread';
import type { OwnMaterial } from './own';
import { asType } from './flat';
import { evalNotes } from './eval-notes';
import { channelsOf, encodePicture, pixelsOf, pngOfFile } from './image-file';
import { at, f32 } from './math';
import { crc32 } from './png';
import { Image, linkedInput, NodeGroup, type Material, type NodeLink, type ShaderNode, unsupported } from './scene';



/** The file's textures, gathered from its materials */
export class Textures {
  readonly textures: Json[] = [];
  readonly samplers: Json[] = [];
  readonly images: Json[] = [];
  private readonly made = new Map<string, number>();
  private readonly store: (file: Uint8Array) => number;
  private readonly used: Set<string>;
  private readonly jpeg?: { quality: number };
  private readonly drawn: Map<Image, number>;
  /** store: puts a file's bytes in the glTF, giving its buffer view; drawn: is given the crc of the PNG that holds an image a script or a bake drew, just as it is; jpeg: what has no alpha becomes a JPEG */
  constructor(store: (file: Uint8Array) => number, used: Set<string>, drawn: Map<Image, number>, jpeg?: { quality: number }) {
    this.store = store;
    this.used = used;
    this.drawn = drawn;
    this.jpeg = jpeg;
  }

  /** A texture's index: an image with the way it is read */
  add(sampling: Json, sources: Source[]): number {
    const sampler = this.keep(this.samplers, sampling);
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
    // A picture read from a file goes by the file's name, without the extension of a kind glTF holds; one read twice is one
    const name = images.map((i) => (i.path ? i.path.replace(/^.*\//, '').replace(/\.(png|jpe?g|webp)$/i, '') : i.name)).join('-');
    const id = (i: Image): string => (i.unchanged ? `${i.path || i.name} ${i.unchanged.crc}` : `${i.name}|`);
    // Alpha that nothing is linked to does not keep an image from being a JPEG
    const jpeg = sources.some((s) => s.to === 3) ? undefined : this.jpeg;
    const key = whole ? `${id(first)}${jpeg ? ' JPEG' : ''}` : sources.map((s) => `${id(s.image)} ${s.from}>${s.to}`).join();
    const have = this.made.get(key);
    if (have !== undefined) return have;
    const keep = ({ format, bytes }: { format: string; bytes: Uint8Array }): number => {
      const index = this.images.push({ bufferView: this.store(bytes), mimeType: `image/${format.toLowerCase()}`, name }) - 1;
      this.made.set(key, index);
      return index;
    };
    const file = whole ? first.unchanged : undefined;
    if (file && jpeg && file.format === 'WEBP') evalNotes.add(`Warning: ${name} is in the file as the WebP it was read from: this bpy cannot read a WebP to make a JPEG of it.`);
    // glTF holds these three: a file of another kind is written anew from its pixels
    const held = file && (file.format === 'PNG' || file.format === 'JPEG' || file.format === 'WEBP');
    if (held && !(jpeg && file.format === 'PNG')) return keep(file);
    const { width, height } = first;
    if (images.some((i) => i.width !== width || i.height !== height)) throw unsupported(`Exporting images of different sizes in one texture (${name})`, 'Make them the same size.');
    if (whole) {
      const kept = file && !jpeg ? pngOfFile(file, first.alpha) : undefined;
      if (kept) return keep({ format: 'PNG', bytes: kept });
      const made = encodePicture(width, height, channelsOf(first), jpeg);
      if ((!file || held) && made.format === 'PNG' && first.pixels instanceof Uint8Array && first.colorspace !== 'Linear Rec.709' && (first.alpha || first.pixels.every((x, i) => i % 4 < 3 || x === 255))) this.drawn.set(first, crc32(made.bytes));
      return keep(made);
    }
    const channels = Array.from({ length: sources.some((s) => s.to === 3) ? 4 : 3 }, (_, c) => {
      const s = sources.find((x) => x.to === c) ?? sources.find((x) => x.to === undefined && c < 3);
      return { pixels: s && pixelsOf(s.image), from: s?.from ?? c };
    });
    return keep(encodePicture(width, height, channels, jpeg));
  }
}

/** An image's channel and where it goes in the texture; without them, its color as it is */
interface Source {
  image: Image;
  from?: number;
  to?: number;
}

export const linkTo = (m: Material, node: ShaderNode, socket: string): NodeLink | undefined => m.links.find((l) => l.to === node && l.toSocket === socket);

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
export function multiplied(n: ShaderNode): [string, string] | undefined {
  if (n.idname === 'ShaderNodeMix') return n.props.get('data_type') === 'RGBA' && n.props.get('blend_type') === 'MULTIPLY' && n.inputs.get('Factor_Float') === 1 ? ['A_Color', 'B_Color'] : undefined;
  return n.idname === 'ShaderNodeMath' && n.props.get('operation') === 'MULTIPLY' ? ['Value', 'Value_001'] : undefined;
}

/** What makes a material's surface, as Blender's exporter picks it: of shaders that are mixed the last of each kind, in full */
interface Shaders {
  bsdf?: ShaderNode;
  emission?: ShaderNode;
  background?: ShaderNode;
  /** A color in a shader's place, which shines as it is: the output it goes into */
  color?: ShaderNode;
  all: ShaderNode[];
}
export function shadersOf(m: Material): Shaders {
  const out = m.output;
  const all = new Set<ShaderNode>();
  const look = (n: ShaderNode): void => {
    if (all.has(n)) return;
    all.add(n);
    for (const { id, t } of n.kind.inputs) {
      const link = t === 'SHADER' ? linkTo(m, n, id) : undefined;
      if (link && kindOf(link) === 'SHADER') look(link.from);
    }
  };
  if (!out) return { all: [] };
  look(out);
  const last = (idname: string): ShaderNode | undefined => [...all].findLast((n) => n.idname === idname);
  const surface = linkTo(m, out, 'Surface');
  return { bsdf: last('ShaderNodeBsdfPrincipled'), emission: last('ShaderNodeEmission'), background: last('ShaderNodeBackground'), ...(surface && kindOf(surface) !== 'SHADER' && { color: out }), all: [...all].slice(1) };
}
const kindOf = ({ from, fromSocket }: NodeLink): string => from.kind.outputs.find((o) => o.id === fromSocket)?.t ?? '';

/** A socket's value, when no texture or attribute has a part in it: its own, a constant node's, or their product */
export function constant(m: Material, node: ShaderNode, socket: string): number[] | undefined {
  const link = linkTo(m, node, socket);
  const { from } = link ?? {};
  if (from && multiplied(from)) {
    const [a, b] = (multiplied(from) ?? []).map((s) => constant(m, from, s));
    return a && b && a.map((x, i) => f32(x * at(b, i)));
  }
  const own = from?.idname === 'ShaderNodeRGB' || from?.idname === 'ShaderNodeValue' ? from.outputValue(link?.fromSocket ?? '') : undefined;
  const v = !link ? node.inputs.get(socket) : own === undefined ? undefined : asType(own, kindOf(link), node.kind.inputs.find((s) => s.id === socket)?.t ?? '');
  return typeof v === 'number' ? [v] : Array.isArray(v) ? v : undefined;
}

/** What a socket's texture or attribute is multiplied by: the constant beside it */
export function factor(m: Material, node: ShaderNode, socket: string): number[] | undefined {
  const from = linkTo(m, node, socket)?.from;
  return from && multiplied(from)?.flatMap((s) => [constant(m, from, s)]).find(Boolean);
}

/** What feeds an alpha, and where it is cut off when the nodes there make it 0 or 1 */
interface Alpha {
  node: ShaderNode;
  socket: string;
  cutoff?: number;
}
function alphaOf(m: Material, node: ShaderNode, socket: string): Alpha {
  const from = linkTo(m, node, socket)?.from;
  if (from?.idname !== 'ShaderNodeMath') return { node, socket };
  const [operation, a, b] = [from.props.get('operation'), constant(m, from, 'Value')?.[0], constant(m, from, 'Value_001')?.[0]];
  if (operation === 'ROUND') return { node: from, socket: 'Value', cutoff: 0.5 };
  if (operation === 'GREATER_THAN' && b !== undefined) return { node: from, socket: 'Value', cutoff: b };
  // 1 - (alpha < cutoff), or 1 - (cutoff > alpha)
  const less = operation === 'SUBTRACT' && a === 1 ? linkTo(m, from, 'Value_001')?.from : undefined;
  if (less?.idname !== 'ShaderNodeMath') return { node, socket };
  const [compares, first, second] = [less.props.get('operation'), constant(m, less, 'Value')?.[0], constant(m, less, 'Value_001')?.[0]];
  if (compares === 'LESS_THAN' && second !== undefined) return { node: less, socket: 'Value', cutoff: second };
  if (compares === 'GREATER_THAN' && first !== undefined) return { node: less, socket: 'Value_001', cutoff: first };
  return { node, socket };
}

/** An unlit surface as its importer makes one: a camera ray meets the emission, others go through; and how much of all that shows */
function unlitOf(m: Material): { color: ShaderNode; alpha?: Alpha } | undefined {
  const out = m.output;
  const surface = out && linkTo(m, out, 'Surface')?.from;
  /** The second shader of a mix whose first is transparent */
  const over = (n: ShaderNode | undefined): ShaderNode | undefined => (n?.idname === 'ShaderNodeMixShader' && linkTo(m, n, 'Shader')?.from.idname === 'ShaderNodeBsdfTransparent' ? linkTo(m, n, 'Shader_001')?.from : undefined);
  const seen = (n: ShaderNode | undefined): ShaderNode | undefined => {
    const [ray, shader] = [n && linkTo(m, n, 'Fac'), over(n)];
    return ray?.from.idname === 'ShaderNodeLightPath' && ray.fromSocket === 'Is Camera Ray' && shader?.idname === 'ShaderNodeEmission' ? shader : undefined;
  };
  const whole = seen(surface);
  if (whole) return { color: whole };
  const color = surface && seen(over(surface));
  return color && { color, alpha: alphaOf(m, surface, 'Fac') };
}

/** Where a material's color and alpha come in */
function inputsOf(m: Material): { color: ShaderNode; id: string; alpha?: Alpha } | undefined {
  const { bsdf, emission, background, color } = shadersOf(m);
  if (bsdf) return { color: bsdf, id: 'Base Color', alpha: alphaOf(m, bsdf, 'Alpha') };
  const unlit = unlitOf(m) ?? (!emission && background && { color: background });
  return unlit ? { ...unlit, id: 'Color' } : color && { color, id: 'Surface' };
}

/** The color attribute that feeds a socket straight or multiplied: its name, '' for the one renders show */
function colorAttribute(m: Material, node: ShaderNode, socket: string): string | undefined {
  const link = linkTo(m, node, socket);
  if (!link) return undefined;
  const { from } = link;
  if (from.idname === 'ShaderNodeVertexColor') return String(from.props.get('layer_name'));
  if (from.idname === 'ShaderNodeAttribute') return from.props.get('attribute_type') === 'GEOMETRY' ? String(from.props.get('attribute_name')) : undefined;
  const pair = multiplied(from);
  return pair ? (colorAttribute(m, from, pair[0]) ?? colorAttribute(m, from, pair[1])) : undefined;
}

/** The color attributes a material uses: for its color, and for its alpha */
export function usedColors(m: Material): { color?: string; alpha: boolean } {
  const inputs = inputsOf(m);
  return inputs ? { color: colorAttribute(m, inputs.color, inputs.id), alpha: !!inputs.alpha && colorAttribute(m, inputs.alpha.node, inputs.alpha.socket) !== undefined } : { alpha: false };
}

const uvName = (n: ShaderNode): string | undefined => (n.idname === 'ShaderNodeUVMap' ? String(n.props.get('uv_map')) : n.idname === 'ShaderNodeAttribute' ? String(n.props.get('attribute_name')) : undefined);
/** A mesh's UV maps, and which one is taken when none is named */
export interface UvMaps {
  names: string[];
  shown: number;
}
/** Whether a material names UV maps, whose place depends on the mesh */
export const namesUvs = (m: Material): boolean => m.nodes.some((n) => uvName(n) !== undefined);

const WRAPS: Record<string, number | undefined> = { EXTEND: 33071, CLIP: 33071, MIRROR: 33648 };
/** How a node reads its image: its filter and how the image goes on past its edges, and where: which UV map, moved as a Mapping node says */
function sampling(m: Material, node: ShaderNode, uvs: UvMaps): { sampler: Json; place: Json } {
  const near = node.props.get('interpolation') === 'Closest';
  let wraps = [0, 1].map(() => WRAPS[String(node.props.get('extension'))] ?? 10497);
  let from = linkTo(m, node, 'Vector')?.from;
  if (from?.idname === 'ShaderNodeCombineXYZ') {
    // Each axis in a way of its own: a Math node that wraps it
    const join = from;
    const axes = ['X', 'Y'].map((id) => {
      const axis = linkTo(m, join, id)?.from;
      const wrap = axis?.idname === 'ShaderNodeMath' ? { WRAP: 10497, PINGPONG: 33648 }[String(axis.props.get('operation'))] : undefined;
      return { wrap, split: wrap && axis ? linkTo(m, axis, 'Value')?.from : axis };
    });
    if (axes.every((x) => x.split?.idname === 'ShaderNodeSeparateXYZ' && x.split === axes[0]?.split)) {
      wraps = wraps.map((w, i) => axes[i]?.wrap ?? w);
      from = axes[0]?.split && linkTo(m, axes[0].split, 'Vector')?.from;
    }
  }
  const [wrapS, wrapT] = wraps;
  const sampler = { magFilter: near ? 9728 : 9729, minFilter: near ? 9984 : 9987, ...((wrapS !== 10497 || wrapT !== 10497) && { wrapS, wrapT }) };
  const place: Json = {};
  if (from?.idname === 'ShaderNodeMapping') {
    const vectors = ['Location', 'Rotation', 'Scale'].map((k) => {
      if (from && linkedInput(m, from, k)) throw unsupported(`Exporting a Mapping node whose ${k} is linked`, 'Give it as a value.');
      const v = from?.inputs.get(k);
      return Array.isArray(v) ? v : [0, 0, 0];
    });
    const transform = mapped(vectors, String(from.props.get('vector_type')));
    if (Object.keys(transform).length) place.extensions = { KHR_texture_transform: transform };
    from = linkTo(m, from, 'Vector')?.from;
  }
  const layer = (from && uvName(from) && uvs.names.indexOf(uvName(from) ?? '')) || uvs.shown;
  if (layer > 0) place.texCoord = layer;
  return { sampler, place };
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
 * solid is, where light does not come in, and more. Nothing when it is 0
 */
function fromGroup(m: Material, name: string): { group: ShaderNode; id: string; image?: Found; linked: boolean; value: unknown } | undefined {
  const group = m.nodes.find((n) => /^gltf (material output|settings)/i.test(nameOf(n.props.get('node_tree'))));
  const id = group?.kind.inputs.find((s) => s.n === name)?.id;
  if (!group || id === undefined) return undefined;
  const linked = linkedInput(m, group, id);
  const value = group.inputs.get(id);
  return linked || value !== 0 ? { group, id, image: imageAt(m, group, id), linked, value } : undefined;
}

/** How light fades in a solid, by the Volume Absorption at the output: the color left after a distance. Its own values count, not what is linked to them */
function absorption(m: Material): Json {
  const out = m.output;
  const node = out && linkTo(m, out, 'Volume')?.from;
  if (node?.idname !== 'ShaderNodeVolumeAbsorption') return {};
  const [color, density] = [node.inputs.get('Color'), node.inputs.get('Density')];
  return { attenuationColor: Array.isArray(color) ? color.slice(0, 3) : [1, 1, 1], ...(typeof density === 'number' && density !== 0 && { attenuationDistance: 1 / density }) };
}

/** Nodes that draw something over a surface, or change what does, and that no part of a glTF stands for */
const DRAWS = new Set([...['Brick', 'Checker', 'Gabor', 'Gradient', 'Magic', 'Noise', 'Voronoi', 'Wave', 'WhiteNoise'].map((k) => `Tex${k}`), 'Bump', 'AmbientOcclusion', 'BrightContrast', 'Fresnel', 'Gamma', 'HueSaturation', 'Invert', 'LayerWeight', 'MixRGB', 'ObjectInfo', 'RGBCurve', 'ValToRGB', 'Wireframe'].map((k) => `ShaderNode${k}`));
/** What a material's nodes draw on its surface that is not in the file, and the shaders that are not: the names of the nodes' types */
export function lost(m: Material): { drawn: string[]; shaders: string[] } {
  const seen = new Set<ShaderNode>();
  const look = (n: ShaderNode, into?: string): void => {
    if (seen.has(n)) return;
    seen.add(n);
    for (const l of m.links) if (l.to === n && (!into || l.toSocket === into)) look(l.from);
  };
  const out = m.output;
  if (out) look(out, 'Surface');
  const { bsdf, emission, background, all } = shadersOf(m);
  // Added to a Principled BSDF, an Emission is in the file as it is
  const kept = unlitOf(m) ? all : [bsdf ?? emission ?? background, ...(bsdf && all.every((n) => n.idname !== 'ShaderNodeMixShader') ? [emission] : [])];
  const others = all.filter((n) => !kept.includes(n) && seen.has(n) && !/(Add|Mix)Shader$/.test(n.idname));
  const names = (nodes: ShaderNode[]): string[] => [...new Set(nodes.map((n) => n.kind.name))];
  return { drawn: names([...seen].filter((n) => DRAWS.has(n.idname) || (n.idname === 'ShaderNodeMix' && !multiplied(n)))), shaders: names(others) };
}

/** Inputs of the Principled BSDF whose images Blender's exporter writes, and this does not */
const NO_IMAGE = ['Sheen Weight', 'IOR', 'Anisotropic', 'Anisotropic Rotation'];

/** Emission as glTF has it: a factor up to 1, and what is above it as a strength */
function emission(json: Json, ext: Json, color: number[], strength: number): void {
  const light = color.slice(0, 3).map((c) => c * strength);
  const top = Math.max(...light);
  if (top <= 0) return;
  json.emissiveFactor = top > 1 ? light.map((c) => c / top) : light;
  if (top > 1) ext.KHR_materials_emissive_strength = { emissiveStrength: top };
}

/** A material as the exporter turns the shader that makes its surface into glTF's PBR and its extensions; uvs: its mesh's UV maps */
/** own: for the app's own views, with what glTF has no word for in its extras (own.ts OwnMaterial) */
export function materialJson(m: Material, used: Set<string>, textures: Pick<Textures, 'add'>, uvs: UvMaps, own = false): Json {
  const json: Json = {};
  const ext: Json = {};
  const texture = (found: Found, sources: Source[]): Json => {
    const { sampler, place } = sampling(m, found.node, uvs);
    if (place.extensions) used.add('KHR_texture_transform');
    return { index: textures.add(sampler, sources), ...place };
  };
  const whole = (found: Found): Json => texture(found, [{ image: found.image }]);
  /** The image whose channel `to` glTF reads: as it is, or with the channel linked put there */
  const channel = (found: Found, to: number): Json => (found.channel === undefined || found.channel === to ? whole(found) : texture(found, [{ image: found.image, from: found.channel, to }]));
  const normalMap = (node: ShaderNode, socket: string): Json | undefined => {
    const image = imageAt(m, node, socket);
    if (!image) return undefined;
    const map = linkTo(m, node, socket)?.from;
    const strength = map?.idname === 'ShaderNodeNormalMap' ? (constant(m, map, 'Strength')?.[0] ?? 1) : 1;
    return { ...whole(image), ...(strength !== 1 && { scale: strength }) };
  };
  const finish = (pbr: Json): Json => {
    if (Object.keys(ext).length) {
      json.extensions = ext;
      for (const k of Object.keys(ext)) used.add(k);
    }
    json.name = m.name;
    if (Object.keys(pbr).length) json.pbrMetallicRoughness = pbr;
    return json;
  };

  const inputs = inputsOf(m);
  /** The color and alpha, which glTF has in one texture */
  const surfaceColor = (): Json => {
    if (!inputs) return {};
    const { color: node, id, alpha } = inputs;
    const base = constant(m, node, id) ?? factor(m, node, id) ?? [1, 1, 1];
    const fixed = alpha ? constant(m, alpha.node, alpha.socket)?.[0] : 1;
    const { cutoff } = alpha ?? {};
    const clear = fixed ?? (alpha && factor(m, alpha.node, alpha.socket)?.[0]) ?? 1;
    if (cutoff !== undefined) {
      json.alphaMode = 'MASK';
      if (cutoff !== 0.5) json.alphaCutoff = cutoff;
    } else if (clear < 1 || fixed === undefined) json.alphaMode = 'BLEND';
    const color = [at(base, 0), at(base, 1), at(base, 2), cutoff !== undefined && fixed !== undefined ? Number(fixed >= cutoff) : clear];
    const colorImage = imageAt(m, node, id);
    const alphaImage = alpha && imageAt(m, alpha.node, alpha.socket);
    if (alphaImage && alphaImage.channel !== 3) throw unsupported("Exporting an image's color linked to Alpha", "Link the Image Texture's Alpha output.");
    const shown = colorImage ?? alphaImage;
    return {
      ...(color.some((x) => x !== 1) && { baseColorFactor: color }),
      ...(shown && { baseColorTexture: texture(shown, [...(colorImage ? [{ image: colorImage.image }] : []), ...(alphaImage ? [{ image: alphaImage.image, from: 3, to: 3 }] : [])]) })
    };
  };

  const { bsdf, emission: emitter } = shadersOf(m);
  const thickness = fromGroup(m, 'Thickness');
  // A solid shows its outside only
  const sides = thickness ? false : !m.useBackfaceCulling || undefined;
  if (sides !== undefined) json.doubleSided = sides;
  /** The light of an Emission node, or that of the Principled BSDF */
  const glow = (node: ShaderNode, color: string, strength: string): void => {
    const read = (id: string): number[] | undefined => constant(m, node, id) ?? factor(m, node, id);
    emission(json, ext, read(color) ?? [1, 1, 1], read(strength)?.[0] ?? 1);
    const image = imageAt(m, node, color);
    if (image) json.emissiveTexture = whole(image);
  };
  if (!bsdf && inputs) {
    ext.KHR_materials_unlit = {};
    // For readers that do not know the extension
    return finish({ ...surfaceColor(), metallicFactor: 0, roughnessFactor: 0.9 });
  }
  if (!bsdf) {
    if (emitter) glow(emitter, 'Color', 'Strength');
    // An Emission shader alone shines on black
    return finish(emitter ? { baseColorFactor: [0, 0, 0, 1] } : {});
  }
  for (const k of NO_IMAGE) if (imageAt(m, bsdf, k)) throw unsupported(`Exporting an image linked to ${k}`, 'Give it as a value.');

  /** An input's value: its constant, or what multiplies its texture; none leaves glTF's default */
  const value = (name: string): number[] | undefined => constant(m, bsdf, name) ?? factor(m, bsdf, name);
  const number = (name: string, d: number): number => value(name)?.[0] ?? d;
  const pbr = surfaceColor();
  if (emitter) glow(emitter, 'Color', 'Strength');
  else glow(bsdf, 'Emission Color', 'Emission Strength');

  /** A weight an extension has: nothing at 0, or when it is linked to what is neither a constant nor an image */
  const weight = (name: string): { factor: number; image?: Found } | undefined => {
    const image = imageAt(m, bsdf, name);
    const w = image ? number(name, 1) : (constant(m, bsdf, name)?.[0] ?? 0);
    return w > 0 ? { factor: w, image } : undefined;
  };
  const coat = weight('Coat Weight');
  const coatRough = imageAt(m, bsdf, 'Coat Roughness');
  const coatNormal = normalMap(bsdf, 'Coat Normal');
  if (coat || coatRough || coatNormal) {
    // The exporter leaves out the coat roughness at its Blender default, 0.03
    const rough = number('Coat Roughness', coatRough ? 1 : f32(0.03));
    ext.KHR_materials_clearcoat = {
      ...(coat && { clearcoatFactor: coat.factor }),
      ...(rough !== f32(0.03) && { clearcoatRoughnessFactor: rough }),
      ...(coat?.image && { clearcoatTexture: channel(coat.image, 0) }),
      ...(coatRough && { clearcoatRoughnessTexture: channel(coatRough, 1) }),
      ...(coatNormal && { clearcoatNormalTexture: coatNormal })
    };
  }
  const trans = weight('Transmission Weight');
  if (trans) ext.KHR_materials_transmission = { transmissionFactor: trans.factor, ...(trans.image && { transmissionTexture: channel(trans.image, 0) }) };
  if (trans && thickness) ext.KHR_materials_volume = { ...(thickness.image ? { thicknessFactor: factor(m, thickness.group, thickness.id)?.[0] ?? 1, thicknessTexture: channel(thickness.image, 1) } : !thickness.linked && { thicknessFactor: thickness.value }), ...absorption(m) };
  // Light under the surface: how much of what meets it goes in, and how far red, green and blue get there, in metres
  const under = own && !trans ? weight('Subsurface Weight') : undefined;
  if (under) {
    const scale = number('Subsurface Scale', 0.05);
    const [r = 1, g = 0.2, b = 0.1] = constant(m, bsdf, 'Subsurface Radius') ?? [];
    const radius: NonNullable<OwnMaterial['subsurface']>['radius'] = [r * scale, g * scale, b * scale];
    const turn = number('Subsurface Anisotropy', 0);
    json.extras = { ...obj(json.extras), ...({ subsurface: { weight: under.factor, radius, ...(turn !== 0 && { anisotropy: turn }) } } satisfies OwnMaterial) };
  }
  const dispersion = fromGroup(m, 'Dispersion');
  if (ext.KHR_materials_volume && typeof dispersion?.value === 'number' && !dispersion.linked) ext.KHR_materials_dispersion = { dispersion: dispersion.value };
  const film = fromGroup(m, 'Iridescence Factor');
  if (film && !film.linked) {
    const [filmIor, thick] = [number('Thin Film IOR', f32(1.33)), number('Thin Film Thickness', 400)];
    ext.KHR_materials_iridescence = { iridescenceFactor: film.value, ...(filmIor !== f32(1.3) && { iridescenceIor: filmIor }), ...(thick !== 400 && { iridescenceThicknessMaximum: thick }) };
  }
  const occlusion = fromGroup(m, 'Occlusion');
  if (occlusion?.image) {
    // Mixed with white, as much of it as the other part is its strength
    const mix = linkTo(m, occlusion.group, occlusion.id)?.from;
    const mixed = mix?.idname === 'ShaderNodeMix' && mix.props.get('blend_type') === 'MIX' && constant(m, mix, 'A_Color')?.slice(0, 3).every((x) => x === 1);
    const strength = mixed ? (constant(m, mix, 'Factor_Float')?.[0] ?? 1) : 1;
    json.occlusionTexture = { ...channel(occlusion.image, 0), ...(strength !== 1 && { strength }) };
  }
  const [turn, along] = [number('Anisotropic Rotation', 0), number('Anisotropic', 0)];
  if (turn || along) ext.KHR_materials_anisotropy = { ...(along && { anisotropyStrength: along }), ...(turn && { anisotropyRotation: turn * 2 * Math.PI }) };
  const specImage = imageAt(m, bsdf, 'Specular IOR Level');
  const tintImage = imageAt(m, bsdf, 'Specular Tint');
  const spec = number('Specular IOR Level', 0.5) * 2;
  // glTF's factor goes up to 1: what is above it is in the color
  const over = specImage ? 1 : Math.max(1, spec);
  const tint = (value('Specular Tint') ?? [1, 1, 1]).slice(0, 3).map((x) => x * over);
  const specular = {
    ...(spec / over !== 1 && { specularFactor: spec / over }),
    ...(specImage && { specularTexture: channel(specImage, 3) }),
    ...(tint.some((x) => x !== 1) && { specularColorFactor: tint }),
    ...(tintImage && { specularColorTexture: whole(tintImage) })
  };
  if (Object.keys(specular).length) ext.KHR_materials_specular = specular;
  if ((constant(m, bsdf, 'Sheen Weight')?.[0] ?? 0) > 0) {
    const [colorImage, roughImage] = [imageAt(m, bsdf, 'Sheen Tint'), imageAt(m, bsdf, 'Sheen Roughness')];
    ext.KHR_materials_sheen = {
      sheenColorFactor: (value('Sheen Tint') ?? [1, 1, 1]).slice(0, 3),
      ...(colorImage && { sheenColorTexture: whole(colorImage) }),
      sheenRoughnessFactor: number('Sheen Roughness', roughImage ? 1 : 0.5),
      ...(roughImage && { sheenRoughnessTexture: channel(roughImage, 3) })
    };
  }
  const ior = constant(m, bsdf, 'IOR')?.[0] ?? 1.5;
  // The exporter writes the IOR only beside an extension that uses it, and for a solid
  if ((thickness || ext.KHR_materials_transmission !== undefined || ext.KHR_materials_specular !== undefined) && f32(ior) !== 1.5) ext.KHR_materials_ior = { ior };

  const normal = normalMap(bsdf, 'Normal');
  if (normal) json.normalTexture = normal;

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
