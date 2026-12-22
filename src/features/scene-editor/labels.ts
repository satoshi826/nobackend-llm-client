// A scene's value as the editor's panels name it ("Oak · Roughness", "Shot camera · Focal length"), for telling the
// user about a value changed elsewhere
import type { Owner } from '../../lib/scene/merge';
import type { ChangeKind } from '../../lib/scene/turn';
import { t } from './texts';

type Key = Parameters<typeof t>[0];

const FIELDS: Record<Owner['kind'], Partial<Record<string, Key>>> = {
  object: { translation: 'object.position', rotation: 'object.rotation', scale: 'object.scale', materials: 'panel.material' },
  material: {
    baseColor: 'material.color',
    metallic: 'material.metallic',
    roughness: 'material.roughness',
    transmission: 'material.transmission',
    ior: 'material.ior',
    thickness: 'material.solid',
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
    emissiveStrength: 'material.emissionStrength'
  },
  camera: { position: 'camera.position', target: 'camera.target', fovY: 'camera.focalLength', fStop: 'camera.fStop', focusDistance: 'camera.focusDistance', focusOn: 'camera.focusOn' },
  sun: { on: 'light.sunOn', azimuth: 'light.azimuth', elevation: 'light.elevation', angularDiameter: 'light.size', intensity: 'light.sunIntensity', color: 'light.sunColor' },
  render: { width: 'output.width', height: 'output.height', samples: 'output.samples', bounces: 'output.bounces', exposure: 'output.exposure', toneMapping: 'output.toneMapping' },
  environment: {},
  background: {},
  animation: {}
};

const OWNERS: Record<Exclude<Owner['kind'], 'object' | 'material'>, Key> = {
  camera: 'camera.shot',
  sun: 'light.sun',
  render: 'panel.output',
  environment: 'light.environment',
  background: 'light.background',
  animation: 'anim.timeline'
};

/** The value's owner and field as the panels name them; the field left out for a part changed as a whole */
export function valueLabel(of: Owner, field: string): string {
  const owner = of.kind === 'object' || of.kind === 'material' ? (of.name ?? '') : t(OWNERS[of.kind]);
  const key = FIELDS[of.kind][field];
  return key ? `${owner} · ${t(key)}` : owner;
}

/** The ways a thing changed, in words */
export const kindsText = (kinds: readonly ChangeKind[]) => kinds.map((k) => t(`changed.${k}`)).join(t('changed.and'));
