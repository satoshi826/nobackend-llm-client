// Which value of a material or a light a KHR_animation_pointer names, as the rest of the pointer from the thing
// (gltf-keep.ts pointed: 'pbrMetallicRoughness/roughnessFactor'), and the other way. One the editor has no value for is none.
import { LIGHT_PATHS, MATERIAL_PATHS, TEXTURE_VALUES, type LightPath, type MaterialPath, type TextureValue } from './model';

/** The base colour with its alpha, which the editor has as two values: the colour, and the opacity */
export const BASE_COLOR = 'pbrMetallicRoughness/baseColorFactor';

const MATERIAL: Record<(typeof MATERIAL_PATHS)[number], string> = {
  baseColor: BASE_COLOR,
  opacity: BASE_COLOR,
  metallic: 'pbrMetallicRoughness/metallicFactor',
  roughness: 'pbrMetallicRoughness/roughnessFactor',
  emissive: 'emissiveFactor',
  alphaCutoff: 'alphaCutoff',
  transmission: 'extensions/KHR_materials_transmission/transmissionFactor',
  ior: 'extensions/KHR_materials_ior/ior',
  thickness: 'extensions/KHR_materials_volume/thicknessFactor',
  attenuationColor: 'extensions/KHR_materials_volume/attenuationColor',
  attenuationDistance: 'extensions/KHR_materials_volume/attenuationDistance',
  dispersion: 'extensions/KHR_materials_dispersion/dispersion',
  clearcoat: 'extensions/KHR_materials_clearcoat/clearcoatFactor',
  clearcoatRoughness: 'extensions/KHR_materials_clearcoat/clearcoatRoughnessFactor',
  sheenColor: 'extensions/KHR_materials_sheen/sheenColorFactor',
  sheenRoughness: 'extensions/KHR_materials_sheen/sheenRoughnessFactor',
  specular: 'extensions/KHR_materials_specular/specularFactor',
  specularColor: 'extensions/KHR_materials_specular/specularColorFactor',
  anisotropy: 'extensions/KHR_materials_anisotropy/anisotropyStrength',
  anisotropyRotation: 'extensions/KHR_materials_anisotropy/anisotropyRotation',
  iridescence: 'extensions/KHR_materials_iridescence/iridescenceFactor',
  iridescenceIor: 'extensions/KHR_materials_iridescence/iridescenceIor',
  iridescenceThickness: 'extensions/KHR_materials_iridescence/iridescenceThicknessMaximum',
  diffuseTransmission: 'extensions/KHR_materials_diffuse_transmission/diffuseTransmissionFactor',
  diffuseTransmissionColor: 'extensions/KHR_materials_diffuse_transmission/diffuseTransmissionColorFactor',
  scatter: 'extensions/KHR_materials_scatter/scatterStrengthFactor',
  scatterColor: 'extensions/KHR_materials_scatter/multiscatterColorFactor',
  scatterAnisotropy: 'extensions/KHR_materials_scatter/scatterAnisotropy',
  emissiveStrength: 'extensions/KHR_materials_emissive_strength/emissiveStrength'
};

/** Where each texture the editor draws hangs in a material */
const TEXTURES: Record<string, string> = {
  baseColorTexture: 'pbrMetallicRoughness/',
  metallicRoughnessTexture: 'pbrMetallicRoughness/',
  normalTexture: '',
  occlusionTexture: '',
  emissiveTexture: '',
  transmissionTexture: 'extensions/KHR_materials_transmission/',
  thicknessTexture: 'extensions/KHR_materials_volume/',
  clearcoatTexture: 'extensions/KHR_materials_clearcoat/',
  clearcoatRoughnessTexture: 'extensions/KHR_materials_clearcoat/',
  clearcoatNormalTexture: 'extensions/KHR_materials_clearcoat/',
  sheenColorTexture: 'extensions/KHR_materials_sheen/',
  sheenRoughnessTexture: 'extensions/KHR_materials_sheen/',
  specularTexture: 'extensions/KHR_materials_specular/',
  specularColorTexture: 'extensions/KHR_materials_specular/',
  anisotropyTexture: 'extensions/KHR_materials_anisotropy/',
  iridescenceTexture: 'extensions/KHR_materials_iridescence/',
  iridescenceThicknessTexture: 'extensions/KHR_materials_iridescence/'
};
/** The textures with a strength, by what glTF calls it */
const STRENGTHS: Record<string, string> = { normalTexture: 'scale', clearcoatNormalTexture: 'scale', occlusionTexture: 'strength' };

const texturePointer = (slot: string, value: TextureValue): string | undefined => {
  const last = value === 'strength' ? STRENGTHS[slot] : `extensions/KHR_texture_transform/${value}`;
  return last && `${TEXTURES[slot]}${slot}/${last}`;
};

const LIGHT: Record<LightPath, string> = { color: 'color', intensity: 'intensity', range: 'range', innerCone: 'spot/innerConeAngle', outerCone: 'spot/outerConeAngle' };

/** Each value of a material that can be pointed at, by its pointer */
const MATERIAL_AT = new Map<string, MaterialPath>([
  ...MATERIAL_PATHS.filter((p) => p !== 'opacity').map((p) => [MATERIAL[p], p] as const),
  ...Object.keys(TEXTURES).flatMap((slot) =>
    TEXTURE_VALUES.flatMap((value) => {
      const pointer = texturePointer(slot, value);
      return pointer ? [[pointer, `${slot}.${value}`] as const] : [];
    })
  )
]);
const POINTER_AT = new Map([...MATERIAL_AT].map(([pointer, path]) => [path, pointer]));

/** The material's value a pointer names: the base colour for the one that holds the opacity too */
export const materialPathAt = (pointer: string): MaterialPath | undefined => MATERIAL_AT.get(pointer);
export const materialPointer = (path: MaterialPath): string | undefined => (path === 'opacity' ? BASE_COLOR : POINTER_AT.get(path));
export const lightPathAt = (pointer: string): LightPath | undefined => LIGHT_PATHS.find((p) => LIGHT[p] === pointer);
export const lightPointer = (path: LightPath): string => LIGHT[path];

const DEG = 180 / Math.PI;
/** What a value of the editor's is, of the file's: the editor has these angles in degrees */
export const inDegrees = (path: string): number => (/(Cone|Texture\.rotation)$/.test(path) ? DEG : 1);
