// The materials of a glTF as Blender's importer makes them: a Principled BSDF whose inputs are the file's factors, or
// fed by its textures through the nodes that multiply, split and place them, which the exporter reads back
import { arr, isJson, numOr, obj, type GltfFile, type Json } from './gltfread';
import { readImage } from './image-file';
import { f32, f32v } from './math';
import { crc32 } from './png';
import { numbered, ShaderNode, Material, Blend, type Image, type SocketValue } from './scene';

/** The UV maps and color attributes of an imported mesh, by their number in the glTF */
export const uvMapName = (i: number): string => numberedName('UVMap', i);
export const colorName = (i: number): string => numberedName('Color', i);
const numberedName = (name: string, i: number): string => (i ? `${name}.${String(i).padStart(3, '0')}` : name);

/** A socket of a node: an input something is linked to, or an output */
export interface Socket {
  node: ShaderNode;
  id: string;
}
type Space = Image['colorspace'];
interface NodeOptions {
  label?: string;
  props?: Record<string, unknown>;
  inputs?: Record<string, SocketValue>;
}

/** The inputs of the group in which materials keep what glTF has and the Principled BSDF has not */
export const OUTPUT_GROUP = 'glTF Material Output';
const GROUP_INPUTS: [string, number][] = [['Occlusion', 0], ['Thickness', 0], ['Dispersion', 0], ['Iridescence Factor', 0], ['Iridescence Thickness Minimum', 100]];

const WRAPS: Record<number, string> = { 33071: 'EXTEND', 33648: 'MIRROR' };
const numbers = (v: unknown, d: number[]): number[] => {
  const a = arr(v);
  return a.length === d.length ? a.map((x, i) => numOr(x, d[i] ?? 0)) : d;
};

export class Materials {
  private readonly blend: Blend;
  private readonly file: GltfFile;
  private readonly notes: Set<string>;
  private readonly made = new Map<string, Material>();
  private readonly images = new Map<number, Image | undefined>();
  /** notes: told what of the materials is left out */
  constructor(blend: Blend, file: GltfFile, notes: Set<string>) {
    this.blend = blend;
    this.file = file;
    this.notes = notes;
  }

  /** The material of this number in the file; colored: for faces with a color attribute, which it shows then. None: what shows those colors where the file has no material */
  get(i: number | undefined, colored: boolean): Material {
    const key = `${i} ${colored}`;
    const have = this.made.get(key);
    if (have) return have;
    const json = i === undefined ? { name: 'DefaultMaterial', doubleSided: true, pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.5 } } : obj(arr(this.file.json.materials)[i]);
    const m = this.blend.newMaterial(typeof json.name === 'string' ? json.name : `Material_${i}`);
    this.made.set(key, m);
    this.fill(new Tree(m), json, colored);
    return m;
  }

  /** Makes those no mesh took */
  rest(): void {
    arr(this.file.json.materials).forEach((_, i) => {
      if (!this.made.has(`${i} false`) && !this.made.has(`${i} true`)) this.get(i, false);
    });
  }

  /** Has what the blend has already be what the file has of its name: the images with the same bytes, and the materials */
  useOwn(known: Set<number>): void {
    arr(this.file.json.images).map(obj).forEach((json, i) => {
      const bytes = this.file.picture(json)?.bytes;
      const crc = bytes && crc32(bytes);
      const same = this.blend.images.filter((x) => crc !== undefined && x.unchanged?.crc === crc);
      if (same[0]) this.images.set(i, same.find((x) => x.name === json.name) ?? same[0]);
    });
    arr(this.file.json.materials).map(obj).forEach(({ name }, i) => {
      const own = known.has(i) && this.blend.materials.find((m) => m.name === name);
      if (own) for (const colored of [false, true]) this.made.set(`${i} ${colored}`, own);
    });
  }

  /** Makes a material's nodes and settings anew, as the one of that number has them */
  renew(m: Material, i: number, colored: boolean): void {
    const { nodes, links } = new Material();
    Object.assign(m, { nodes, links });
    this.fill(new Tree(m), obj(arr(this.file.json.materials)[i]), colored);
  }

  fill(t: Tree, json: Json, colored: boolean): void {
    const { m } = t;
    m.useBackfaceCulling = json.doubleSided !== true;
    m.surfaceRenderMethod = json.alphaMode === 'BLEND' ? 'BLENDED' : 'DITHERED';
    if (isJson(json.extras)) for (const [k, v] of Object.entries(json.extras)) m.props.set(k, v);
    const ext = (name: string): Json | undefined => (isJson(obj(json.extensions)[`KHR_materials_${name}`]) ? obj(obj(json.extensions)[`KHR_materials_${name}`]) : undefined);
    if (ext('unlit')) {
      const { color, alpha } = this.unlit(t, json.alphaMode !== undefined && json.alphaMode !== 'OPAQUE');
      this.base(t, json, obj(json.pbrMetallicRoughness), color, alpha, colored);
      return;
    }
    const bsdf = m.surfaceBsdf();
    if (!bsdf) return;
    const input = (id: string): Socket => ({ node: bsdf, id });
    const set = (id: string, v: SocketValue) => give(input(id), v);
    /** A factor and its texture, which a socket takes multiplied */
    const value = (to: Socket, factor: number | number[], label: string, info: unknown, name: string, from: string, space: Space): boolean => {
      const image = this.image(info, space);
      if (!image) give(to, factor);
      else this.texture(t, obj(info), image, name, from, t.times(to, factor, label));
      return !!image;
    };
    const normal = (to: Socket, info: unknown, name: string) => {
      const image = this.image(info, 'Non-Color');
      if (!image) return;
      const map = t.node('ShaderNodeNormalMap', { props: { uv_map: uvMapName(numOr(obj(info).texCoord, 0)) }, inputs: { Strength: numOr(obj(info).scale, 1) } });
      t.link({ node: map, id: 'Normal' }, to);
      this.texture(t, obj(info), image, name, 'Color', { node: map, id: 'Color' });
    };

    const ior = ext('ior');
    if (ior) set('IOR', numOr(ior.ior, 1.5));
    const anisotropy = ext('anisotropy');
    if (anisotropy) {
      set('Anisotropic', numOr(anisotropy.anisotropyStrength, 0));
      set('Anisotropic Rotation', numOr(anisotropy.anisotropyRotation, 0) / (2 * Math.PI));
      if (anisotropy.anisotropyTexture) this.notes.add('anisotropy textures');
    }
    const film = ext('iridescence');
    if (film) {
      set('Thin Film Thickness', numOr(film.iridescenceThicknessMaximum, 400));
      set('Thin Film IOR', numOr(film.iridescenceIor, 1.3));
      give(groupInput(this.blend, t, 'Iridescence Factor'), numOr(film.iridescenceFactor, 0));
      give(groupInput(this.blend, t, 'Iridescence Thickness Minimum'), numOr(film.iridescenceThicknessMinimum, 100));
      if (film.iridescenceTexture ?? film.iridescenceThicknessTexture) this.notes.add('iridescence textures');
    }
    const dispersion = ext('dispersion');
    if (dispersion) give(groupInput(this.blend, t, 'Dispersion'), numOr(dispersion.dispersion, 0));
    const volume = ext('volume');
    if (volume && Object.keys(volume).length) {
      const distance = numOr(volume.attenuationDistance, 0);
      const node = t.node('ShaderNodeVolumeAbsorption', { inputs: { Color: [...numbers(volume.attenuationColor, [1, 1, 1]), 1], Density: distance ? 1 / distance : 0 } });
      const out = m.nodes.find((n) => n.idname === 'ShaderNodeOutputMaterial');
      if (out) t.link({ node, id: 'Volume' }, { node: out, id: 'Volume' });
    }

    const glow = numbers(json.emissiveFactor, [0, 0, 0]);
    const lit = glow.some((x) => x > 0);
    if (lit || json.emissiveTexture) {
      const has = this.image(json.emissiveTexture, 'sRGB') !== undefined;
      value(input('Emission Color'), has && !lit ? [1, 1, 1] : glow, 'Emissive Factor', json.emissiveTexture, 'EMISSIVE', 'Color', 'sRGB');
      set('Emission Strength', lit ? numOr(ext('emissive_strength')?.emissiveStrength, 1) : 0);
    }
    const old = ext('pbrSpecularGlossiness');
    if (old) {
      this.base(t, json, { baseColorFactor: old.diffuseFactor, baseColorTexture: old.diffuseTexture }, input('Base Color'), input('Alpha'), colored, 'DIFFUSE');
      set('Metallic', 0);
      set('IOR', 1000);
      set('Roughness', 1 - numOr(old.glossinessFactor, 1));
      set('Specular Tint', [...numbers(old.specularFactor, [1, 1, 1]), 1]);
      if (old.specularGlossinessTexture) this.notes.add('specular-glossiness textures');
    } else {
      const pbr = obj(json.pbrMetallicRoughness);
      this.base(t, json, pbr, input('Base Color'), input('Alpha'), colored);
      const [metallic, roughness] = [numOr(pbr.metallicFactor, 1), numOr(pbr.roughnessFactor, 1)];
      const image = this.image(pbr.metallicRoughnessTexture, 'Non-Color');
      if (image) {
        const [blue, green] = [t.times(input('Metallic'), metallic, 'Metallic Factor'), t.times(input('Roughness'), roughness, 'Roughness Factor')];
        const split = t.node('ShaderNodeSeparateColor');
        t.link({ node: split, id: 'Blue' }, blue);
        t.link({ node: split, id: 'Green' }, green);
        this.texture(t, obj(pbr.metallicRoughnessTexture), image, 'METALLIC ROUGHNESS', 'Color', { node: split, id: 'Color' });
      } else {
        set('Metallic', metallic);
        set('Roughness', roughness);
      }
    }
    normal(input('Normal'), json.normalTexture, 'NORMAL MAP');
    const occlusion = this.image(json.occlusionTexture, 'Non-Color');
    if (occlusion) {
      const strength = numOr(obj(json.occlusionTexture).strength, 1);
      const mix = strength === 1 ? undefined : t.node('ShaderNodeMix', { label: 'Occlusion Strength', props: { data_type: 'RGBA' }, inputs: { Factor_Float: strength, A_Color: [1, 1, 1, 1] } });
      const to = groupInput(this.blend, t, 'Occlusion');
      if (mix) t.link({ node: mix, id: 'Result_Color' }, to);
      this.texture(t, obj(json.occlusionTexture), occlusion, 'OCCLUSION', 'Red', mix ? { node: mix, id: 'B_Color' } : to);
    }
    const coat = ext('clearcoat');
    if (coat) {
      value(input('Coat Weight'), numOr(coat.clearcoatFactor, 0), 'Clearcoat Factor', coat.clearcoatTexture, 'CLEARCOAT', 'Red', 'Non-Color');
      value(input('Coat Roughness'), numOr(coat.clearcoatRoughnessFactor, 0), 'Clearcoat Roughness Factor', coat.clearcoatRoughnessTexture, 'CLEARCOAT ROUGHNESS', 'Green', 'Non-Color');
      normal(input('Coat Normal'), coat.clearcoatNormalTexture, 'CLEARCOAT NORMAL');
    }
    const through = ext('transmission');
    if (through) value(input('Transmission Weight'), numOr(through.transmissionFactor, 0), 'Transmission Factor', through.transmissionTexture, 'TRANSMISSION', 'Red', 'Non-Color');
    if (volume && Object.keys(volume).length) value(groupInput(this.blend, t, 'Thickness'), numOr(volume.thicknessFactor, 0), 'Thickness Factor', volume.thicknessTexture, 'THICKNESS', 'Green', 'Non-Color');
    const specular = ext('specular');
    if (specular) {
      value(input('Specular IOR Level'), numOr(specular.specularFactor, 1) / 2, 'Specular Factor', specular.specularTexture, 'SPECULAR', 'Alpha', 'sRGB');
      value(input('Specular Tint'), numbers(specular.specularColorFactor, [1, 1, 1]), 'Specular Color Factor', specular.specularColorTexture, 'SPECULAR COLOR', 'Color', 'sRGB');
    }
    const sheen = ext('sheen');
    if (sheen) {
      set('Sheen Weight', 1);
      value(input('Sheen Tint'), numbers(sheen.sheenColorFactor, [0, 0, 0]), 'Sheen Color Factor', sheen.sheenColorTexture, 'SHEEN COLOR', 'Color', 'sRGB');
      value(input('Sheen Roughness'), numOr(sheen.sheenRoughnessFactor, 0), 'Sheen Roughness Factor', sheen.sheenRoughnessTexture, 'SHEEN ROUGHNESS', 'Alpha', 'sRGB');
    }
    const other = Object.keys(obj(json.extensions)).filter((k) => !READ.has(k));
    if (other.length) this.notes.add(`materials' ${other.join(', ')}`);
  }

  /** An unlit surface: seen by the camera it shines in its color, and light goes through it. What takes its color and alpha */
  private unlit(t: Tree, clear: boolean): { color: Socket; alpha: Socket | undefined } {
    const { m } = t;
    const bsdf = m.surfaceBsdf();
    m.nodes = m.nodes.filter((n) => n !== bsdf);
    m.links = [];
    const [out] = m.nodes;
    const emission = t.node('ShaderNodeEmission');
    const path = t.node('ShaderNodeLightPath');
    const glass = t.node('ShaderNodeBsdfTransparent');
    const mix = t.node('ShaderNodeMixShader');
    t.link({ node: path, id: 'Is Camera Ray' }, { node: mix, id: 'Fac' });
    t.link({ node: glass, id: 'BSDF' }, { node: mix, id: 'Shader' });
    t.link({ node: emission, id: 'Emission' }, { node: mix, id: 'Shader_001' });
    const fade = clear ? t.node('ShaderNodeMixShader') : undefined;
    if (fade) {
      t.link({ node: glass, id: 'BSDF' }, { node: fade, id: 'Shader' });
      t.link({ node: mix, id: 'Shader' }, { node: fade, id: 'Shader_001' });
    }
    if (out) t.link({ node: fade ?? mix, id: 'Shader' }, { node: out, id: 'Surface' });
    return { color: { node: emission, id: 'Color' }, alpha: fade && { node: fade, id: 'Fac' } };
  }

  /** The color and, unless it is opaque, the alpha of a surface: the factor, times the vertices' color, times the texture */
  private base(t: Tree, json: Json, { baseColorFactor, baseColorTexture }: Json, color: Socket, alpha: Socket | undefined, colored: boolean, name = 'BASE COLOR'): void {
    const [r = 1, g = 1, b = 1, a = 1] = numbers(baseColorFactor, [1, 1, 1, 1]);
    const image = this.image(baseColorTexture, 'sRGB');
    const clipped = json.alphaMode === 'MASK';
    const cutoff = numOr(json.alphaCutoff, 0.5);
    let fades = clipped || json.alphaMode === 'BLEND' ? alpha : undefined;
    if (!image && !colored) {
      give(color, [r, g, b, 1]);
      if (fades) give(fades, clipped ? Number(a >= cutoff) : a);
      return;
    }
    if (fades && clipped) {
      // 0 below the cutoff, 1 from there
      const not = t.node('ShaderNodeMath', { props: { operation: 'SUBTRACT' }, inputs: { Value: 1 } });
      t.link({ node: not, id: 'Value' }, fades);
      const less = t.node('ShaderNodeMath', { props: { operation: 'LESS_THAN' }, inputs: { Value_001: cutoff } });
      t.link({ node: less, id: 'Value' }, { node: not, id: 'Value_001' });
      fades = { node: less, id: 'Value' };
    }
    let shows = t.times(color, [r, g, b], 'Color Factor');
    fades &&= t.times(fades, a, 'Alpha Factor');
    if (colored) {
      const [mix, mixAlpha] = image ? [t.multiply(shows, 'Mix Vertex Color'), fades && t.multiply(fades, 'Mix Vertex Alpha')] : [undefined, undefined];
      const attribute = t.node('ShaderNodeAttribute', { props: { attribute_name: colorName(0) } });
      t.link({ node: attribute, id: 'Color' }, mix?.[1] ?? shows);
      if (fades) t.link({ node: attribute, id: 'Alpha' }, mixAlpha?.[1] ?? fades);
      if (mix) [shows] = mix;
      if (mixAlpha) [fades] = mixAlpha;
    }
    if (!image) return;
    const node = this.texture(t, obj(baseColorTexture), image, name, 'Color', shows);
    if (fades) t.link({ node, id: 'Alpha' }, fades);
  }

  /** An Image Texture for a glTF texture, whose output `from` (or that channel of its color) goes to `to` */
  private texture(t: Tree, info: Json, image: Image, label: string, from: string, to: Socket): ShaderNode {
    let target = to;
    if (from !== 'Color' && from !== 'Alpha') {
      const split = t.node('ShaderNodeSeparateColor');
      t.link({ node: split, id: from }, to);
      target = { node: split, id: 'Color' };
    }
    const sampler = obj(arr(this.file.json.samplers)[numOr(obj(arr(this.file.json.textures)[numOr(info.index, -1)]).sampler, -1)]);
    const wraps = [sampler.wrapS, sampler.wrapT].map((w) => WRAPS[numOr(w, 0)] ?? 'REPEAT');
    const [wrap = 'REPEAT'] = wraps;
    const same = wrap === wraps[1];
    const node = t.node('ShaderNodeTexImage', { label, props: { image, interpolation: sampler.magFilter === 9728 ? 'Closest' : 'Linear', extension: same ? wrap : 'EXTEND' } });
    t.link({ node, id: from === 'Alpha' ? 'Alpha' : 'Color' }, target);
    let place: Socket = { node, id: 'Vector' };
    if (!same) {
      // The two ways the picture goes on, one for each axis
      const join = t.node('ShaderNodeCombineXYZ');
      t.link({ node: join, id: 'Vector' }, place);
      const axes = wraps.map((w, i): Socket => {
        const axis = { node: join, id: i ? 'Y' : 'X' };
        if (w === 'EXTEND') return axis;
        const math = t.node('ShaderNodeMath', w === 'MIRROR' ? { props: { operation: 'PINGPONG' }, inputs: { Value_001: 1 } } : { props: { operation: 'WRAP' }, inputs: { Value_001: 0, Value_002: 1 } });
        t.link({ node: math, id: 'Value' }, axis);
        return { node: math, id: 'Value' };
      });
      const split = t.node('ShaderNodeSeparateXYZ');
      axes.forEach((axis, i) => t.link({ node: split, id: i ? 'Y' : 'X' }, axis));
      place = { node: split, id: 'Vector' };
    }
    const moved = obj(info.extensions).KHR_texture_transform;
    const map = numOr(obj(moved).texCoord, numOr(info.texCoord, 0));
    if (moved !== undefined) {
      const [[x = 0, y = 0], [sx = 1, sy = 1], turn] = [numbers(obj(moved).offset, [0, 0]), numbers(obj(moved).scale, [1, 1]), numOr(obj(moved).rotation, 0)];
      // glTF's V runs down
      const mapping = t.node('ShaderNodeMapping', { inputs: { Location: [x + Math.sin(turn) * sy, 1 - y - Math.cos(turn) * sy, 0], Rotation: [0, 0, turn], Scale: [sx, sy, 1] } });
      t.link({ node: mapping, id: 'Vector' }, place);
      place = { node: mapping, id: 'Vector' };
    }
    if (map || !same || moved !== undefined) t.link({ node: t.node('ShaderNodeUVMap', { props: { uv_map: uvMapName(map) } }), id: 'UV' }, place);
    return node;
  }

  /** The image of a texture, or none when there is none to read */
  private image(info: unknown, space: Space): Image | undefined {
    if (!isJson(info)) return undefined;
    const texture = obj(arr(this.file.json.textures)[numOr(info.index, -1)]);
    const i = numOr(texture.source, numOr(obj(obj(texture.extensions).EXT_texture_webp).source, -1));
    if (!this.images.has(i)) this.images.set(i, this.read(i));
    const image = this.images.get(i);
    if (image && image.colorspace !== space) image.colorspace = space;
    return image;
  }

  private read(i: number): Image | undefined {
    const json = obj(arr(this.file.json.images)[i]);
    const file = this.file.picture(json);
    const read = file && readImage(file.bytes);
    const named = typeof json.uri === 'string' && !json.uri.startsWith('data:') ? decodeURIComponent(json.uri) : '';
    if (!read) {
      this.notes.add(file || !named ? 'images of a kind this bpy cannot read' : `image ${named} (no such file beside it)`);
      return undefined;
    }
    return Object.assign(this.blend.newImage(typeof json.name === 'string' && json.name ? json.name : named.replace(/^.*\//, '') || `Image_${i}`), read, { path: file.path, alphaMode: 'CHANNEL_PACKED', held: true });
  }
}

/** A material of a glTF by itself, in no blend */
export function materialAlone(file: GltfFile, json: Json): Material {
  const m = new Material();
  new Materials(new Blend(), file, new Set()).fill(new Tree(m), json, false);
  return m;
}

/** An input of the material's group node for what the Principled BSDF has not, made when it is first asked for */
export function groupInput(blend: Blend, t: Tree, input: string): Socket {
  let group = blend.node_groups.find((g) => g.name === OUTPUT_GROUP);
  if (!group) {
    group = blend.newNodeGroup(OUTPUT_GROUP);
    group.sockets = GROUP_INPUTS.map(([n, d], i) => ({ n, id: `Socket_${i}`, t: 'VALUE', d, out: false, props: new Map() }));
    group.next = GROUP_INPUTS.length;
  }
  const node = t.m.nodes.find((n) => n.props.get('node_tree') === group) ?? t.node('ShaderNodeGroup', { props: { node_tree: group } });
  return { node, id: group.sockets.find((s) => s.n === input)?.id ?? '' };
}

/** The extensions of materials that are read */
export const READ = new Set(['unlit', 'ior', 'anisotropy', 'iridescence', 'dispersion', 'volume', 'emissive_strength', 'pbrSpecularGlossiness', 'clearcoat', 'transmission', 'specular', 'sheen'].map((k) => `KHR_materials_${k}`));

export const give = ({ node, id }: Socket, v: SocketValue) => node.inputs.set(id, Array.isArray(v) ? f32v(v.length === 3 && node.inputs.get(id) instanceof Array && node.kind.inputs.some((s) => s.id === id && s.t === 'RGBA') ? [...v, 1] : v) : typeof v === 'number' ? f32(v) : v);

/** A material's nodes, added from the surface outward */
export class Tree {
  readonly m: Material;
  constructor(m: Material) {
    this.m = m;
  }
  node(idname: string, { label = '', props = {}, inputs = {} }: NodeOptions = {}): ShaderNode {
    const kind = new ShaderNode('', idname);
    kind.name = numbered(kind.kind.name, (x) => this.m.nodes.some((n) => n.name === x));
    kind.label = label;
    for (const [k, v] of Object.entries(props)) kind.props.set(k, v);
    kind.fillInputs();
    for (const [id, v] of Object.entries(inputs)) give({ node: kind, id }, v);
    this.m.nodes.push(kind);
    return kind;
  }
  link(from: Socket, to: Socket): void {
    this.m.links.push({ from: from.node, fromSocket: from.id, to: to.node, toSocket: to.id });
  }
  /** What takes the two that are multiplied into a socket, colors or numbers */
  multiply(to: Socket, label: string): [Socket, Socket] {
    if (to.node.kind.inputs.some((s) => s.id === to.id && s.t === 'RGBA')) {
      const node = this.node('ShaderNodeMix', { label, props: { data_type: 'RGBA', blend_type: 'MULTIPLY' }, inputs: { Factor_Float: 1 } });
      this.link({ node, id: 'Result_Color' }, to);
      return [{ node, id: 'A_Color' }, { node, id: 'B_Color' }];
    }
    const node = this.node('ShaderNodeMath', { label, props: { operation: 'MULTIPLY' } });
    this.link({ node, id: 'Value' }, to);
    return [{ node, id: 'Value' }, { node, id: 'Value_001' }];
  }
  /** What takes a texture that a socket gets times a factor: the socket itself when that is 1 */
  times(to: Socket, by: number | number[], label: string): Socket {
    if ([by].flat().every((x) => x === 1)) return to;
    const [a, b] = this.multiply(to, label);
    give(b, by);
    return a;
  }
}
