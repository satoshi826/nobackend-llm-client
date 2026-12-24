// The materials of the selected object: its look picked from the presets, then its values
import { Segmented, Select } from '../../../../../components/ui';
import { ColorField, NumberField, PropRow, Section } from '../../../../../components/ui/dense';
import { Switch } from '../../../../../components/settings/settings-ui';
import { formatNumber } from '../../../../../lib/i18n';
import { hexOf, linearOf } from '../../../../../lib/scene/color';
import { same } from '../../../../../lib/scene/merge';
import { ALPHA_MODES, materialsUnder, type MaterialPath, type MaterialValues } from '../../../../../lib/scene/model';
import { applyPreset, MATERIAL_DEFAULTS, type Preset } from '../../../../../lib/scene/presets';
import type { Editor } from '../../../core/editor';
import type { EditorStore } from '../../../store';
import { ICONS } from '../../../icons';
import { t } from '../../../texts';
import { Empty, ModeMark } from '../../../workspace/parts';
import { OtherSection, TrackRows } from './facts';
import { MaterialPicker } from './MaterialPicker';
import { TextureSection } from './TextureSection';

/** The rows the command search finds */
export const MATERIAL_FIELDS = [
  'material.preset',
  'material.color',
  'material.metallic',
  'material.roughness',
  'material.transmission',
  'material.ior',
  'material.dispersion',
  'material.scatter',
  'material.clearcoat',
  'material.sheen',
  'material.specular',
  'material.anisotropy',
  'material.iridescence',
  'material.diffuseTransmission',
  'material.emission',
  'material.opacity',
  'material.alphaMode',
  'material.doubleSided',
  'material.unlit'
] as const;

/** The rows under More */
const MORE: readonly string[] = MATERIAL_FIELDS.slice(MATERIAL_FIELDS.indexOf('material.dispersion'), MATERIAL_FIELDS.indexOf('material.opacity'));
/** The rows under the opacity's group */
const ALPHA: readonly string[] = MATERIAL_FIELDS.slice(MATERIAL_FIELDS.indexOf('material.opacity'));

/** Under More and under the opacity's group, the values that open them where the file sets one */
const MORE_VALUES = [
  'thickness', 'attenuationColor', 'attenuationDistance', 'dispersion', 'scatter', 'scatterColor', 'scatterAnisotropy', 'clearcoat', 'clearcoatRoughness', 'sheenColor', 'sheenRoughness', 'specular',
  'specularColor', 'anisotropy', 'anisotropyRotation', 'iridescence', 'iridescenceIor', 'iridescenceThickness', 'diffuseTransmission', 'diffuseTransmissionColor', 'emissive', 'emissiveStrength'
] as const;
const ALPHA_VALUES = ['opacity', 'alphaMode', 'alphaCutoff', 'doubleSided', 'unlit'] as const;

/** The material the panel shows: the one chosen among the selected object's, else its first */
export function shownMaterial(store: EditorStore): string | undefined {
  const object = store.selected.value;
  const materials = object ? materialsUnder(store.scene.value, object) : [];
  const chosen = store.material.value;
  return chosen && materials.includes(chosen) ? chosen : materials[0];
}

/** Gives the material a preset's look, keeping its name (and its colour, where the preset has none of its own) */
export function applyLook(store: EditorStore, id: string, preset: Preset): void {
  store.update((s) => {
    const m = s.materials[id];
    return m ? { ...s, materials: { ...s.materials, [id]: applyPreset(m, preset) } } : s;
  });
}

const two = (v: number) => formatNumber(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const DEG = 180 / Math.PI;
// Rounded first, so that a tiny negative angle is 0°, not -0°
const degrees = (v: number) => `${formatNumber(Math.round(v) || 0)}°`;

export function MaterialPanel({ editor }: { editor: Editor }) {
  const { store } = editor;
  const state = store.scene.value;
  const object = store.selected.value;
  const materials = object ? materialsUnder(state, object) : [];
  const id = shownMaterial(store);
  const values = id ? state.materials[id] : undefined;
  if (!id || !values)
    return <Empty icon={ICONS.material}>{t(object ? 'material.noneHere' : 'object.none')}</Empty>;
  const set = (change: Partial<MaterialValues>, key: string) =>
    store.update((s) => {
      const m = s.materials[id];
      return m ? { ...s, materials: { ...s.materials, [id]: { ...m, ...change } } } : s;
    }, `${id}:${key}`);
  const mark = (path: MaterialPath) => <ModeMark editor={editor} target={{ material: id, path }} />;
  const unit = (key: 'metallic' | 'roughness' | 'transmission' | 'clearcoat' | 'clearcoatRoughness' | 'sheenRoughness' | 'specular' | 'anisotropy' | 'iridescence' | 'diffuseTransmission' | 'scatter') => (
    <NumberField label={t(`material.${key}`)} value={values[key]} min={0} max={1} format={two} onChange={(v) => set({ [key]: v }, key)} />
  );
  /** Whether one of the values is not at its default: then it shows, wherever it does nothing now */
  const given = (...keys: readonly (keyof typeof MATERIAL_DEFAULTS)[]) => keys.some((k) => !same(values[k], MATERIAL_DEFAULTS[k]));
  const glass = values.transmission > 0 || given('thickness', 'attenuationColor', 'attenuationDistance', 'dispersion', 'scatter', 'scatterColor', 'scatterAnisotropy');
  const colour = (key: 'specularColor' | 'diffuseTransmissionColor' | 'scatterColor') => (
    <ColorField label={t(`material.${key}`)} value={hexOf(values[key])} onChange={(hex) => set({ [key]: linearOf(hex) }, key)} />
  );
  return (
    <>
      <Section title={t('material.surface')}>
        {materials.length > 1 && (
          <PropRow label={t('material.which')} edits={false}>
            <Select compact aria-label={t('material.which')} class="w-full" value={id} onChange={(e) => (store.material.value = e.currentTarget.value)}>
              {materials.map((m) => (
                <option key={m} value={m}>
                  {state.materials[m]?.name ?? m}
                </option>
              ))}
            </Select>
          </PropRow>
        )}
        <PropRow label={t('material.preset')} field="material.preset">
          <MaterialPicker values={values} onPick={(p) => applyLook(store, id, p)} />
        </PropRow>
        <PropRow label={t('material.color')} mark={mark('baseColor')} field="material.color">
          <ColorField label={t('material.color')} value={hexOf(values.baseColor)} onChange={(hex) => set({ baseColor: linearOf(hex) }, 'color')} />
        </PropRow>
        <PropRow label={t('material.metallic')} mark={mark('metallic')} field="material.metallic">
          {unit('metallic')}
        </PropRow>
        <PropRow label={t('material.roughness')} mark={mark('roughness')} field="material.roughness">
          {unit('roughness')}
        </PropRow>
        <PropRow label={t('material.transmission')} mark={mark('transmission')} field="material.transmission">
          {unit('transmission')}
        </PropRow>
        <PropRow label={t('material.ior')} mark={mark('ior')} field="material.ior" help={t('material.iorHelp')}>
          <NumberField label={t('material.ior')} value={values.ior} min={1} max={2.5} format={two} onChange={(v) => set({ ior: v }, 'ior')} />
        </PropRow>
      </Section>
      <Section key={`${id}:more`} title={t('material.more')} defaultOpen={given(...MORE_VALUES)} openWhen={MORE.some((f) => f === editor.reveal.value)}>
        {glass && (
          <>
            <PropRow label={t('material.solid')}>
              <Switch label={t('material.solid')} checked={values.thickness > 0} onChange={(on) => set({ thickness: on ? 0.01 : 0 }, 'solid')} />
            </PropRow>
            {values.thickness > 0 && (
              <PropRow label={t('material.thickness')} mark={mark('thickness')}>
                <NumberField label={t('material.thickness')} value={values.thickness * 100} min={0.01} step={0.05} unit="cm" onChange={(v) => set({ thickness: v / 100 }, 'thickness')} />
              </PropRow>
            )}
            <PropRow label={t('material.tint')} mark={mark('attenuationColor')}>
              <ColorField label={t('material.tint')} value={hexOf(values.attenuationColor)} onChange={(hex) => set({ attenuationColor: linearOf(hex), attenuationDistance: values.attenuationDistance || 0.05 }, 'tint')} />
            </PropRow>
            <PropRow label={t('material.tintDistance')} mark={mark('attenuationDistance')} help={t('material.tintDistanceHelp')}>
              <NumberField label={t('material.tintDistance')} value={values.attenuationDistance * 100} min={0} step={0.05} unit="cm" format={(v) => (v > 0 ? formatNumber(v, { maximumFractionDigits: 1 }) : t('material.none'))} onChange={(v) => set({ attenuationDistance: v / 100 }, 'tintDistance')} />
            </PropRow>
            <PropRow label={t('material.dispersion')} mark={mark('dispersion')} field="material.dispersion" help={t('material.dispersionHelp')}>
              <NumberField label={t('material.dispersion')} value={values.dispersion} min={0} max={1} format={two} onChange={(v) => set({ dispersion: v }, 'dispersion')} />
            </PropRow>
            <PropRow label={t('material.scatter')} mark={mark('scatter')} field="material.scatter" help={t('material.scatterHelp')}>
              {unit('scatter')}
            </PropRow>
            {(values.scatter > 0 || given('scatterColor', 'scatterAnisotropy')) && (
              <>
                <PropRow label={t('material.scatterColor')} mark={mark('scatterColor')}>{colour('scatterColor')}</PropRow>
                <PropRow label={t('material.scatterAnisotropy')} mark={mark('scatterAnisotropy')} help={t('material.scatterAnisotropyHelp')}>
                  <NumberField label={t('material.scatterAnisotropy')} value={values.scatterAnisotropy} min={-1} max={1} format={two} onChange={(v) => set({ scatterAnisotropy: v }, 'scatterAnisotropy')} />
                </PropRow>
              </>
            )}
          </>
        )}
        <PropRow label={t('material.clearcoat')} mark={mark('clearcoat')} field="material.clearcoat">
          {unit('clearcoat')}
        </PropRow>
        {(values.clearcoat > 0 || given('clearcoatRoughness')) && <PropRow label={t('material.clearcoatRoughness')} mark={mark('clearcoatRoughness')}>{unit('clearcoatRoughness')}</PropRow>}
        <PropRow label={t('material.sheen')} mark={mark('sheenColor')} field="material.sheen">
          <ColorField label={t('material.sheen')} value={hexOf(values.sheenColor)} onChange={(hex) => set({ sheenColor: linearOf(hex) }, 'sheen')} />
        </PropRow>
        {(values.sheenColor.some((c) => c > 0) || given('sheenRoughness')) && <PropRow label={t('material.sheenRoughness')} mark={mark('sheenRoughness')}>{unit('sheenRoughness')}</PropRow>}
        {/* The dielectric's: a metal reflects in its own colour, and glass as its index gives */}
        {((values.metallic < 1 && values.transmission < 1) || given('specular', 'specularColor')) && (
          <>
            <PropRow label={t('material.specular')} mark={mark('specular')} field="material.specular" help={t('material.specularHelp')}>
              {unit('specular')}
            </PropRow>
            {(values.specular > 0 || given('specularColor')) && <PropRow label={t('material.specularColor')} mark={mark('specularColor')}>{colour('specularColor')}</PropRow>}
          </>
        )}
        <PropRow label={t('material.anisotropy')} mark={mark('anisotropy')} field="material.anisotropy" help={t('material.anisotropyHelp')}>
          {unit('anisotropy')}
        </PropRow>
        {(values.anisotropy > 0 || given('anisotropyRotation')) && (
          <PropRow label={t('material.anisotropyRotation')} mark={mark('anisotropyRotation')}>
            <NumberField label={t('material.anisotropyRotation')} value={values.anisotropyRotation * DEG} min={-180} max={180} step={1} format={degrees} onChange={(v) => set({ anisotropyRotation: v / DEG }, 'anisotropyRotation')} />
          </PropRow>
        )}
        <PropRow label={t('material.iridescence')} mark={mark('iridescence')} field="material.iridescence" help={t('material.iridescenceHelp')}>
          {unit('iridescence')}
        </PropRow>
        {(values.iridescence > 0 || given('iridescenceIor', 'iridescenceThickness')) && (
          <>
            <PropRow label={t('material.iridescenceThickness')} mark={mark('iridescenceThickness')}>
              <NumberField label={t('material.iridescenceThickness')} value={values.iridescenceThickness} min={0} max={1200} step={5} unit="nm" format={(v) => formatNumber(Math.round(v))} onChange={(v) => set({ iridescenceThickness: v }, 'iridescenceThickness')} />
            </PropRow>
            <PropRow label={t('material.iridescenceIor')} mark={mark('iridescenceIor')}>
              <NumberField label={t('material.iridescenceIor')} value={values.iridescenceIor} min={1} max={2.5} format={two} onChange={(v) => set({ iridescenceIor: v }, 'iridescenceIor')} />
            </PropRow>
          </>
        )}
        {/* The diffuse part's: glass has none */}
        {(values.transmission < 1 || given('diffuseTransmission', 'diffuseTransmissionColor')) && (
          <>
            <PropRow label={t('material.diffuseTransmission')} mark={mark('diffuseTransmission')} field="material.diffuseTransmission" help={t('material.diffuseTransmissionHelp')}>
              {unit('diffuseTransmission')}
            </PropRow>
            {(values.diffuseTransmission > 0 || given('diffuseTransmissionColor')) && <PropRow label={t('material.diffuseTransmissionColor')} mark={mark('diffuseTransmissionColor')}>{colour('diffuseTransmissionColor')}</PropRow>}
          </>
        )}
        <PropRow label={t('material.emission')} mark={mark('emissive')} field="material.emission">
          <ColorField label={t('material.emission')} value={hexOf(values.emissive)} onChange={(hex) => set({ emissive: linearOf(hex) }, 'emission')} />
        </PropRow>
        {(values.emissive.some((c) => c > 0) || given('emissiveStrength')) && (
          <PropRow label={t('material.emissionStrength')} mark={mark('emissiveStrength')}>
            <NumberField label={t('material.emissionStrength')} value={values.emissiveStrength} min={0} step={0.05} digits={1} onChange={(v) => set({ emissiveStrength: v }, 'emissionStrength')} />
          </PropRow>
        )}
      </Section>
      <Section key={`${id}:alpha`} title={t('material.alpha')} defaultOpen={given(...ALPHA_VALUES)} openWhen={ALPHA.some((f) => f === editor.reveal.value)}>
        <PropRow label={t('material.opacity')} mark={mark('opacity')} field="material.opacity">
          {/* Made less than whole, it shows: an opaque material would ignore it */}
          <NumberField label={t('material.opacity')} value={values.opacity} min={0} max={1} format={two} onChange={(v) => set({ opacity: v, ...(v < 1 && values.alphaMode === 'opaque' ? { alphaMode: 'blend' } : {}) }, 'opacity')} />
        </PropRow>
        <PropRow label={t('material.alphaMode')} field="material.alphaMode" help={t('material.alphaModeHelp')} below>
          <Segmented stretch size="sm" label={t('material.alphaMode')} items={ALPHA_MODES.map((m) => ({ id: m, label: t(`material.${m}`) }))} value={values.alphaMode} onChange={(alphaMode) => set({ alphaMode }, 'alphaMode')} />
        </PropRow>
        {(values.alphaMode === 'mask' || given('alphaCutoff')) && (
          <PropRow label={t('material.alphaCutoff')} mark={mark('alphaCutoff')}>
            <NumberField label={t('material.alphaCutoff')} value={values.alphaCutoff} min={0} max={1} format={two} onChange={(v) => set({ alphaCutoff: v }, 'alphaCutoff')} />
          </PropRow>
        )}
        <PropRow label={t('material.doubleSided')} field="material.doubleSided">
          <Switch label={t('material.doubleSided')} checked={values.doubleSided} onChange={(on) => set({ doubleSided: on }, 'doubleSided')} />
        </PropRow>
        <PropRow label={t('material.unlit')} field="material.unlit" help={t('material.unlitHelp')}>
          <Switch label={t('material.unlit')} checked={values.unlit} onChange={(on) => set({ unlit: on }, 'unlit')} />
        </PropRow>
      </Section>
      <TextureSection key={`${id}:textures`} store={store} material={id} textures={values.textures} />
      <TrackRows key={`${id}:tracks`} state={state} of={(x) => 'material' in x && x.material === id} />
      <OtherSection key={`${id}:other`} facts={values.facts} />
    </>
  );
}
