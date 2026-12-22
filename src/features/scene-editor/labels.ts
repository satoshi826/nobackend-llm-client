// A scene's value as the editor's panels name it ("Oak · Roughness", "Shot camera · Focal length"), for telling the
// user about a value changed elsewhere
import type { Owner } from '../../lib/scene/merge';
import type { ChangeKind } from '../../lib/scene/turn';
import { morphAt, TEXTURE_VALUES, type Ease, type SceneState, type TextureValue, type TrackTarget } from '../../lib/scene/model';
import { isOneOf } from '../../lib/parse';
import type { IconSpec } from './core/editor';
import { ICONS } from './icons';
import { t } from './texts';

type Key = Parameters<typeof t>[0];

/** How a key goes on to the next one: its name, and its curve */
export const EASE_NAMES = { linear: 'anim.linear', step: 'anim.step', in: 'anim.easeIn', out: 'anim.easeOut', inOut: 'anim.easeInOut', spline: 'anim.spline' } as const satisfies Record<Ease, Key>;
export const EASE_ICONS = { linear: ICONS.easeLinear, step: ICONS.easeStep, in: ICONS.easeIn, out: ICONS.easeOut, inOut: ICONS.easeInOut, spline: ICONS.easeSpline } as const satisfies Record<Ease, IconSpec>;

const FIELDS: Record<Owner['kind'], Partial<Record<string, Key>>> = {
  object: {
    translation: 'object.position', rotation: 'object.rotation', scale: 'object.scale', materials: 'panel.material', visible: 'object.visible', weights: 'morph', morphs: 'morph', skin: 'skin', facts: 'other', fixedTo: 'object.fixedTo',
    light: 'light.kind', 'light.color': 'light.color', 'light.intensity': 'light.intensity', 'light.range': 'light.range', 'light.innerCone': 'light.innerCone', 'light.outerCone': 'light.outerCone',
    lens: 'panel.camera', 'lens.fovY': 'camera.focalLength', 'lens.near': 'lens.near', 'lens.far': 'lens.far', 'lens.halfWidth': 'lens.width', 'lens.halfHeight': 'lens.height'
  },
  material: {
    baseColor: 'material.color',
    metallic: 'material.metallic',
    roughness: 'material.roughness',
    transmission: 'material.transmission',
    ior: 'material.ior',
    thickness: 'material.thickness',
    attenuationColor: 'material.tint',
    attenuationDistance: 'material.tintDistance',
    dispersion: 'material.dispersion',
    clearcoat: 'material.clearcoat',
    clearcoatRoughness: 'material.clearcoatRoughness',
    sheenColor: 'material.sheen',
    sheenRoughness: 'material.sheenRoughness',
    specular: 'material.specular',
    specularColor: 'material.specularColor',
    anisotropy: 'material.anisotropy',
    anisotropyRotation: 'material.anisotropyRotation',
    iridescence: 'material.iridescence',
    iridescenceIor: 'material.iridescenceIor',
    iridescenceThickness: 'material.iridescenceThickness',
    diffuseTransmission: 'material.diffuseTransmission',
    diffuseTransmissionColor: 'material.diffuseTransmissionColor',
    scatter: 'material.scatter',
    scatterColor: 'material.scatterColor',
    scatterAnisotropy: 'material.scatterAnisotropy',
    emissive: 'material.emission',
    emissiveStrength: 'material.emissionStrength',
    opacity: 'material.opacity',
    alphaMode: 'material.alphaMode',
    alphaCutoff: 'material.alphaCutoff',
    doubleSided: 'material.doubleSided',
    unlit: 'material.unlit',
    textures: 'texture',
    facts: 'other'
  },
  camera: { position: 'camera.position', target: 'camera.target', fovY: 'camera.focalLength', fStop: 'camera.fStop', focusDistance: 'camera.focusDistance', focusOn: 'camera.focusOn', facts: 'other' },
  sun: { on: 'light.sunOn', azimuth: 'light.azimuth', elevation: 'light.elevation', angularDiameter: 'light.size', intensity: 'light.sunIntensity', color: 'light.sunColor', facts: 'other' },
  render: { width: 'output.width', height: 'output.height', samples: 'output.samples', bounces: 'output.bounces', exposure: 'output.exposure', toneMapping: 'output.toneMapping' },
  environment: {},
  background: {},
  animation: {},
  file: { scenes: 'file.scenes', unused: 'file.unused', facts: 'other' }
};

const TEXTURES: Partial<Record<string, Key>> = {
  baseColorTexture: 'texture.baseColorTexture',
  metallicRoughnessTexture: 'texture.metallicRoughnessTexture',
  normalTexture: 'texture.normalTexture',
  occlusionTexture: 'texture.occlusionTexture',
  emissiveTexture: 'texture.emissiveTexture',
  transmissionTexture: 'material.transmission',
  thicknessTexture: 'material.thickness',
  clearcoatTexture: 'material.clearcoat',
  clearcoatRoughnessTexture: 'material.clearcoatRoughness',
  sheenColorTexture: 'material.sheen',
  sheenRoughnessTexture: 'material.sheenRoughness',
  specularTexture: 'material.specular',
  specularColorTexture: 'material.specularColor',
  anisotropyTexture: 'material.anisotropy',
  iridescenceTexture: 'material.iridescence',
  iridescenceThicknessTexture: 'material.iridescenceThickness',
  diffuseTransmissionTexture: 'material.diffuseTransmission',
  diffuseTransmissionColorTexture: 'material.diffuseTransmissionColor'
};
/** What a material's texture is for, by the file's name for it (that name, for one the editor does not know) */
export function textureName(slot: string): string {
  const key = TEXTURES[slot];
  return key ? t(key) : slot;
}
const TEXTURE_NAMES = { offset: 'anim.uvOffset', rotation: 'anim.uvRotation', scale: 'anim.uvScale', strength: 'anim.textureStrength' } as const satisfies Record<TextureValue, Key>;

/** A value a track animates, as its panel names it */
export function targetName(target: TrackTarget, state: SceneState): string {
  const morph = 'object' in target ? morphAt(target.path) : undefined;
  if ('object' in target && morph !== undefined) return state.objects[target.object]?.morphs[morph] ?? String(morph);
  const [kind, field] =
    'object' in target ? (['object', target.path] as const) : 'material' in target ? (['material', target.path] as const) : 'camera' in target ? (['camera', target.camera] as const) : (['sun', target.sun] as const);
  const key = FIELDS[kind][field];
  if (key) return t(key);
  const [slot = '', value = ''] = field.split('.');
  return isOneOf(TEXTURE_VALUES, value) ? t('anim.ofTexture', { texture: textureName(slot), value: t(TEXTURE_NAMES[value]) }) : field;
}

const OWNERS: Record<Exclude<Owner['kind'], 'object' | 'material'>, Key> = {
  camera: 'camera.shot',
  sun: 'light.sun',
  render: 'panel.output',
  environment: 'light.environment',
  background: 'light.background',
  animation: 'anim.timeline',
  file: 'file'
};

/** The value's owner and field as the panels name them; the field left out for a part changed as a whole */
export function valueLabel(of: Owner, field: string): string {
  const owner = of.kind === 'object' || of.kind === 'material' ? (of.name ?? '') : t(OWNERS[of.kind]);
  const key = FIELDS[of.kind][field];
  return key ? `${owner} · ${t(key)}` : owner;
}

/** The ways a thing changed, in words */
export const kindsText = (kinds: readonly ChangeKind[]) => kinds.map((k) => t(`changed.${k}`)).join(t('changed.and'));
