// Plugins for three.js's GLTFLoader, for glTF extensions its loader leaves out (loader.register(nodeVisibility)).
// A plugin is a plain object with a name and the loader's hooks, as three.js's own are: nothing of three.js is
// imported, and what is read of the loader's parser is written down here. Extensions three.js has no field for are
// left in each material's userData, where extract.ts reads them.
import { readImage, type ImagePixels } from './extract.ts';

interface TextureInfo {
  index: number;
  texCoord?: number;
  extensions?: Record<string, unknown>;
}

interface SpecularGlossiness {
  diffuseFactor?: number[];
  diffuseTexture?: TextureInfo;
  specularFactor?: number[];
  glossinessFactor?: number;
  specularGlossinessTexture?: TextureInfo;
}

interface MaterialDef {
  pbrMetallicRoughness?: Record<string, unknown>;
  extensions?: Record<string, unknown>;
}

interface TextureLike {
  image: unknown;
  /** Where three.js keeps the image; a texture and its clones share it */
  source: object;
  clone(): { source: unknown; colorSpace?: string; needsUpdate?: boolean };
}

export interface ParserLike {
  json: { nodes?: { extensions?: Record<string, unknown> }[]; materials?: MaterialDef[] };
  /**
   * What each object, material and texture the loader made came from: a node's object has `nodes`, a material
   * `materials` (also each copy the loader makes of a material for a mesh)
   */
  associations: Map<{ visible?: boolean; userData?: Record<string, unknown> }, { nodes?: number; materials?: number } | undefined>;
  assignTexture(params: Record<string, unknown>, name: string, info: TextureInfo, colorSpace?: string): Promise<TextureLike | null>;
}

/** KHR_node_visibility: a node that is not visible is not drawn, nor is anything under it */
export function nodeVisibility(parser: ParserLike) {
  return {
    name: 'KHR_node_visibility',
    afterRoot(): null {
      for (const [object, made] of parser.associations) {
        const nodes = made?.nodes;
        const visibility = nodes === undefined ? undefined : parser.json.nodes?.[nodes]?.extensions?.KHR_node_visibility;
        if (typeof visibility === 'object' && visibility !== null && 'visible' in visibility && visibility.visible === false) object.visible = false;
      }
      return null;
    }
  };
}

/** Another of three.js's Source, the class of `source`, which is not imported, that holds `data` */
const sourceLike = (source: object, data: unknown): unknown => Reflect.construct(source.constructor, [data]);

/** The share of light a dielectric of index 1.5 reflects head-on, which glTF's specular colour multiplies */
const F0 = 0.04;

/**
 * The roughness of a picture of glossiness in alpha (KHR_materials_pbrSpecularGlossiness), times `glossiness`: r, g,
 * b, a bytes with it in green, as glTF's metallic-roughness texture keeps it, and opaque
 */
export function roughnessOf(image: ImagePixels, glossiness: number): Uint8ClampedArray<ArrayBuffer> {
  const data = new Uint8ClampedArray(image.width * image.height * 4);
  for (let i = 0; i < image.width * image.height; i++) {
    data[i * 4 + 1] = Math.round(255 - glossiness * (image.data[i * 4 + 3] ?? 255));
    data[i * 4 + 3] = 255;
  }
  return data;
}

/**
 * KHR_materials_pbrSpecularGlossiness, in the terms three.js's loader reads: each such material is written over, before
 * the file is read, as metallic-roughness (diffuse as the base colour, metallic 0, roughness 1 − glossiness) with
 * KHR_materials_specular, whose colour times 0.04 (the share for the default index 1.5) is the specular colour, its
 * texture the specular texture. Glossiness kept in the specular texture's alpha becomes a roughness texture made here.
 * What the two models share is carried exactly; what differs is how the diffuse part gives way to the shiny layer
 * (by 1 − the largest of the specular colour, against the layer's Fresnel term).
 */
export function specularGlossiness(parser: ParserLike) {
  const name = 'KHR_materials_pbrSpecularGlossiness';
  /** The materials whose glossiness comes from a texture's alpha, with the factor that multiplies it */
  const glossy = new Map<number, { texture: TextureInfo; glossiness: number }>();
  return {
    name,
    beforeRoot(): null {
      parser.json.materials?.forEach((material, index) => {
        const found = material.extensions?.[name];
        if (typeof found !== 'object' || found === null) return;
        const old: SpecularGlossiness = found;
        const glossiness = old.glossinessFactor ?? 1;
        const texture = old.specularGlossinessTexture;
        if (texture) glossy.set(index, { texture, glossiness });
        material.pbrMetallicRoughness = {
          baseColorFactor: old.diffuseFactor ?? [1, 1, 1, 1],
          ...(old.diffuseTexture ? { baseColorTexture: old.diffuseTexture } : {}),
          metallicFactor: 0,
          roughnessFactor: texture ? 1 : 1 - glossiness
        };
        const specular = (old.specularFactor ?? [1, 1, 1]).map((c) => c / F0);
        const rest = Object.entries(material.extensions ?? {}).filter(([key]) => key !== name);
        material.extensions = { ...Object.fromEntries(rest), KHR_materials_specular: { specularColorFactor: specular, ...(texture ? { specularColorTexture: texture } : {}) } };
      });
      return null;
    },
    extendMaterialParams(index: number, params: Record<string, unknown>): Promise<void> | null {
      const found = glossy.get(index);
      if (!found) return null;
      return parser.assignTexture({}, 'map', found.texture).then((texture) => {
        const pixels = texture && readImage(texture.image);
        if (!texture || !pixels || typeof ImageData === 'undefined') return;
        // The texture's sampling and placement, with a picture of its own
        const made = texture.clone();
        made.source = sourceLike(texture.source, new ImageData(roughnessOf(pixels, found.glossiness), pixels.width, pixels.height));
        made.colorSpace = '';
        made.needsUpdate = true;
        params.roughnessMap = made;
      });
    }
  };
}

const numberOf = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const colourOf = (value: unknown): number[] | undefined => (Array.isArray(value) && value.length === 3 && value.every((v) => typeof v === 'number') ? value : undefined);
const infoOf = (value: unknown): TextureInfo | undefined => (typeof value === 'object' && value !== null && 'index' in value && typeof value.index === 'number' ? { ...value, index: value.index } : undefined);

/**
 * A plugin that puts in each material's userData what `read` makes of the material's extension `name`: values, and
 * the textures the loader makes, under the names `read` gives them. It does so once the file is read, since the
 * loader copies a material for some meshes and copies its userData as JSON, which a texture does not survive.
 */
function intoUserData(parser: ParserLike, name: string, read: (extension: Record<string, unknown>, made: Record<string, unknown>) => (Promise<unknown> | undefined)[]) {
  const made = new Map<number, Promise<Record<string, unknown>>>();
  const of = (index: number): Promise<Record<string, unknown>> | undefined => {
    const extension = parser.json.materials?.[index]?.extensions?.[name];
    if (typeof extension !== 'object' || extension === null) return undefined;
    const known = made.get(index);
    if (known) return known;
    const values: Record<string, unknown> = {};
    const reading = Promise.all(read({ ...extension }, values).filter((loading) => loading !== undefined)).then(() => values);
    made.set(index, reading);
    return reading;
  };
  return {
    name,
    afterRoot(): Promise<void> {
      const pending: Promise<void>[] = [];
      // A copy: loading the textures adds to the associations
      for (const [object, from] of Array.from(parser.associations)) {
        const values = from?.materials === undefined ? undefined : of(from.materials);
        if (values)
          pending.push(
            values.then((found) => {
              object.userData = { ...object.userData, ...found };
            })
          );
      }
      return Promise.all(pending).then(() => undefined);
    }
  };
}

/**
 * KHR_materials_diffuse_transmission: diffuseTransmission (0 without it), diffuseTransmissionColor ([r, g, b], white
 * without it), diffuseTransmissionMap (its alpha multiplies diffuseTransmission), diffuseTransmissionColorMap
 */
export function diffuseTransmission(parser: ParserLike) {
  return intoUserData(parser, 'KHR_materials_diffuse_transmission', (found, made) => {
    made.diffuseTransmission = numberOf(found.diffuseTransmissionFactor) ?? 0;
    made.diffuseTransmissionColor = colourOf(found.diffuseTransmissionColorFactor) ?? [1, 1, 1];
    const [strength, colour] = [infoOf(found.diffuseTransmissionTexture), infoOf(found.diffuseTransmissionColorTexture)];
    return [strength && parser.assignTexture(made, 'diffuseTransmissionMap', strength), colour && parser.assignTexture(made, 'diffuseTransmissionColorMap', colour, 'srgb')];
  });
}

/**
 * KHR_materials_scatter (a draft, as the sample models have it): scatterColor (multiscatterColorFactor, [r, g, b],
 * white without it), scatterStrength (scatterStrengthFactor, 0 without it), scatterAnisotropy (0 without it),
 * scatterColorMap (multiscatterColorTexture), scatterStrengthMap (scatterStrengthTexture)
 */
export function scatter(parser: ParserLike) {
  return intoUserData(parser, 'KHR_materials_scatter', (found, made) => {
    made.scatterColor = colourOf(found.multiscatterColorFactor) ?? [1, 1, 1];
    made.scatterStrength = numberOf(found.scatterStrengthFactor) ?? 0;
    made.scatterAnisotropy = numberOf(found.scatterAnisotropy) ?? 0;
    const [colour, strength] = [infoOf(found.multiscatterColorTexture), infoOf(found.scatterStrengthTexture)];
    return [colour && parser.assignTexture(made, 'scatterColorMap', colour, 'srgb'), strength && parser.assignTexture(made, 'scatterStrengthMap', strength)];
  });
}
