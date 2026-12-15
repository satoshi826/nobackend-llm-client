// Plugins for three.js's GLTFLoader, for two glTF extensions its loader leaves out (loader.register(nodeVisibility)).
// A plugin is a plain object with a name and the loader's hooks, as three.js's own are: nothing of three.js is
// imported, and what is read of the loader's parser is written down here.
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
  source: { constructor: new (data: unknown) => object };
  clone(): { source: object; colorSpace?: string; needsUpdate?: boolean };
}

export interface ParserLike {
  json: { nodes?: { extensions?: Record<string, unknown> }[]; materials?: MaterialDef[] };
  /** What each object, material and texture the loader made came from: a node's object has `nodes` */
  associations: Map<{ visible?: boolean }, { nodes?: number } | undefined>;
  assignTexture(params: Record<string, unknown>, name: string, info: TextureInfo, colorSpace?: string): Promise<TextureLike | null>;
}

/** KHR_node_visibility: a node that is not visible is not drawn, nor is anything under it */
export function nodeVisibility(parser: ParserLike) {
  return {
    name: 'KHR_node_visibility',
    afterRoot(): void {
      for (const [object, made] of parser.associations) {
        const nodes = made?.nodes;
        const visibility = nodes === undefined ? undefined : parser.json.nodes?.[nodes]?.extensions?.KHR_node_visibility;
        if (typeof visibility === 'object' && visibility !== null && 'visible' in visibility && visibility.visible === false) object.visible = false;
      }
    }
  };
}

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
        made.source = new texture.source.constructor(new ImageData(roughnessOf(pixels, found.glossiness), pixels.width, pixels.height));
        made.colorSpace = '';
        made.needsUpdate = true;
        params.roughnessMap = made;
      });
    }
  };
}
