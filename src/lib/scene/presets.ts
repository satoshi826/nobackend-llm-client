// Material presets: a few looks set in one press. A preset sets every value the editor changes back to glTF's
// default, then its own; the material's name stays, and its colour too unless the preset has one of its own (a
// metal's colour is what it reflects). Textures stay: the values multiply them. So does what goes with the mesh or
// with a texture's alpha rather than with the look: what the opacity does, and whether the back is seen.
import type { MaterialValues, Vec3 } from './model';

/** glTF's defaults for every value but the name */
export const MATERIAL_DEFAULTS: Omit<MaterialValues, 'name'> = {
  baseColor: [1, 1, 1],
  metallic: 1,
  roughness: 1,
  transmission: 0,
  ior: 1.5,
  thickness: 0,
  attenuationColor: [1, 1, 1],
  attenuationDistance: 0,
  dispersion: 0,
  clearcoat: 0,
  clearcoatRoughness: 0,
  sheenColor: [0, 0, 0],
  sheenRoughness: 0,
  specular: 1,
  specularColor: [1, 1, 1],
  anisotropy: 0,
  anisotropyRotation: 0,
  iridescence: 0,
  iridescenceIor: 1.3,
  iridescenceThickness: 400,
  diffuseTransmission: 0,
  diffuseTransmissionColor: [1, 1, 1],
  scatter: 0,
  scatterColor: [1, 1, 1],
  scatterAnisotropy: 0,
  emissive: [0, 0, 0],
  emissiveStrength: 1,
  opacity: 1,
  alphaMode: 'opaque',
  alphaCutoff: 0.5,
  doubleSided: false,
  unlit: false,
  textures: [],
  facts: []
};

export const PRESETS = [
  'glass',
  'frostedGlass',
  'tintedGlass',
  'diamond',
  'water',
  'gold',
  'silver',
  'copper',
  'chrome',
  'aluminium',
  'plastic',
  'matte',
  'ceramic',
  'fabric',
  'glowing',
  'brushed',
  'iridescent',
  'wax',
  'jade',
  'rubber'
] as const;
export type Preset = (typeof PRESETS)[number];

/** A solid's thickness: any value above 0 makes the mesh bound a solid (glTF reads it only as a hint) */
const SOLID = 0.01;
const dielectric = { metallic: 0 };
const solidGlass = { ...dielectric, roughness: 0, transmission: 1, thickness: SOLID };
/** Reflectance of metals at normal incidence, linear sRGB (from measured indices of refraction) */
const metal = (baseColor: Vec3, roughness: number) => ({ metallic: 1, baseColor, roughness });

const VALUES: Record<Preset, Partial<Omit<MaterialValues, 'name'>>> = {
  glass: { ...solidGlass, baseColor: [1, 1, 1] },
  frostedGlass: { ...solidGlass, baseColor: [1, 1, 1], roughness: 0.3 },
  tintedGlass: { ...solidGlass, baseColor: [1, 1, 1], attenuationColor: [0.45, 0.75, 0.55], attenuationDistance: 0.05 },
  // Diamond's Abbe number is about 55
  diamond: { ...solidGlass, baseColor: [1, 1, 1], ior: 2.42, dispersion: 20 / 55 },
  water: { ...solidGlass, baseColor: [1, 1, 1], ior: 1.33 },
  gold: metal([1, 0.766, 0.336], 0.12),
  silver: metal([0.972, 0.96, 0.915], 0.08),
  copper: metal([0.955, 0.638, 0.538], 0.18),
  chrome: metal([0.55, 0.556, 0.554], 0.03),
  aluminium: metal([0.913, 0.922, 0.924], 0.35),
  plastic: { ...dielectric, roughness: 0.25 },
  matte: { ...dielectric, roughness: 0.9 },
  ceramic: { ...dielectric, roughness: 0.5, clearcoat: 1, clearcoatRoughness: 0.03 },
  fabric: { ...dielectric, roughness: 0.9, sheenColor: [1, 1, 1], sheenRoughness: 0.5 },
  glowing: { ...dielectric, roughness: 0.5, emissive: [1, 1, 1], emissiveStrength: 8 },
  // Aluminium whose highlights are drawn out along the texture's u, as brushing across it does
  brushed: { ...metal([0.913, 0.922, 0.924], 0.3), anisotropy: 0.8 },
  // A film like a beetle's wing over a dark metal, which its colours tint more than they would a bright one
  iridescent: { ...metal([0.3, 0.3, 0.3], 0.15), iridescence: 1, iridescenceIor: 1.6, iridescenceThickness: 550 },
  // Light passes through and leaves warm, as through a candle
  wax: { ...dielectric, roughness: 0.4, diffuseTransmission: 0.6, diffuseTransmissionColor: [1, 0.7, 0.4] },
  // A solid that scatters the light it lets in, green: its attenuation sets how dense it is (grey, so every colour
  // alike, thin enough for light to come back out of a body of a metre within a few bounces), the scatter its colour
  jade: { ...solidGlass, baseColor: [1, 1, 1], roughness: 0.2, attenuationColor: [0.2, 0.2, 0.2], attenuationDistance: 0.3, scatter: 1, scatterColor: [0.2, 0.65, 0.32] },
  // Rough enough to blur, and reflecting less than plastic does
  rubber: { ...dielectric, roughness: 0.45, specular: 0.3 }
};

/** The material with a preset's look */
export function applyPreset(material: MaterialValues, preset: Preset): MaterialValues {
  const { name, baseColor, alphaMode, alphaCutoff, doubleSided, textures, facts } = material;
  return { ...MATERIAL_DEFAULTS, name, baseColor, alphaMode, alphaCutoff, doubleSided, textures, facts, ...VALUES[preset] };
}

/** Every number of a material's look, in one order (a file holds them as 32-bit floats) */
const numbers = (m: MaterialValues): number[] =>
  Object.values({ ...MATERIAL_DEFAULTS, ...m, unlit: Number(m.unlit) })
    .flat()
    .filter((v) => typeof v === 'number');

/** The preset whose look the material has now, if any */
export function presetOf(material: MaterialValues): Preset | undefined {
  const now = numbers(material);
  return PRESETS.find((p) => numbers(applyPreset(material, p)).every((x, i) => Math.abs(x - (now[i] ?? NaN)) < 1e-4));
}
