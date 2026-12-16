// The materials of the selected object: a preset in one press, then its values
import { Chip, ColorField, EmptyState, NumberField, PropRow, Section, Select } from '../../../../../components/ui';
import { Switch } from '../../../../../components/settings/settings-ui';
import { formatNumber } from '../../../../../lib/i18n';
import { hexOf, linearOf } from '../../../../../lib/scene/color';
import { materialsUnder, type MaterialValues } from '../../../../../lib/scene/model';
import { applyPreset, PRESETS, presetOf } from '../../../../../lib/scene/presets';
import type { Editor } from '../../../core/editor';
import { t } from '../../../texts';

/** The rows the command search finds */
export const MATERIAL_FIELDS = [
  'material.preset',
  'material.color',
  'material.metallic',
  'material.roughness',
  'material.transmission',
  'material.ior',
  'material.dispersion',
  'material.clearcoat',
  'material.sheen',
  'material.emission'
] as const;

/** The rows under More */
const MORE: readonly string[] = ['material.dispersion', 'material.clearcoat', 'material.sheen', 'material.emission'];

const two = (v: number) => formatNumber(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function MaterialPanel({ editor }: { editor: Editor }) {
  const { store } = editor;
  const state = store.scene.value;
  const object = store.selected.value;
  const materials = object ? materialsUnder(state, object) : [];
  const id = store.material.value && materials.includes(store.material.value) ? store.material.value : materials[0];
  const values = id ? state.materials[id] : undefined;
  if (!id || !values)
    return (
      <EmptyState compact class="py-6">
        {t(object ? 'material.noneHere' : 'object.none')}
      </EmptyState>
    );
  const set = (change: Partial<MaterialValues>, key: string) =>
    store.update((s) => {
      const m = s.materials[id];
      return m ? { ...s, materials: { ...s.materials, [id]: { ...m, ...change } } } : s;
    }, `${id}:${key}`);
  const unit = (key: 'metallic' | 'roughness' | 'transmission' | 'clearcoat' | 'clearcoatRoughness' | 'sheenRoughness') => (
    <NumberField label={t(`material.${key}`)} value={values[key]} min={0} max={1} format={two} onChange={(v) => set({ [key]: v }, key)} />
  );
  const active = presetOf(values);
  const glass = values.transmission > 0;
  return (
    <>
      <Section title={values.name || t('material.title')}>
        {materials.length > 1 && (
          <PropRow label={t('material.which')}>
            <Select compact aria-label={t('material.which')} class="w-full" value={id} onChange={(e) => (store.material.value = e.currentTarget.value)}>
              {materials.map((m) => (
                <option key={m} value={m}>
                  {state.materials[m]?.name ?? m}
                </option>
              ))}
            </Select>
          </PropRow>
        )}
        <PropRow label={t('material.preset')} field="material.preset" below>
          <div class="flex flex-wrap gap-1" role="group" aria-label={t('material.preset')}>
            {PRESETS.map((p) => (
              <Chip key={p} on={active === p} aria-pressed={active === p} class="h-6 px-2.5 pointer-coarse:h-8" onClick={() => store.update((s) => ({ ...s, materials: { ...s.materials, [id]: applyPreset(values, p) } }))}>
                {t(`preset.${p}`)}
              </Chip>
            ))}
          </div>
        </PropRow>
        <PropRow label={t('material.color')} field="material.color">
          <ColorField label={t('material.color')} value={hexOf(values.baseColor)} onChange={(hex) => set({ baseColor: linearOf(hex) }, 'color')} />
        </PropRow>
        <PropRow label={t('material.metallic')} field="material.metallic">
          {unit('metallic')}
        </PropRow>
        <PropRow label={t('material.roughness')} field="material.roughness">
          {unit('roughness')}
        </PropRow>
        <PropRow label={t('material.transmission')} field="material.transmission">
          {unit('transmission')}
        </PropRow>
        <PropRow label={t('material.ior')} field="material.ior" help={t('material.iorHelp')}>
          <NumberField label={t('material.ior')} value={values.ior} min={1} max={2.5} format={two} onChange={(v) => set({ ior: v }, 'ior')} />
        </PropRow>
      </Section>
      <Section title={t('material.more')} defaultOpen={false} openWhen={MORE.some((f) => f === editor.reveal.value)}>
        {glass && (
          <>
            <PropRow label={t('material.solid')}>
              <Switch label={t('material.solid')} checked={values.thickness > 0} onChange={(on) => set({ thickness: on ? 0.01 : 0 }, 'solid')} />
            </PropRow>
            <PropRow label={t('material.tint')}>
              <ColorField label={t('material.tint')} value={hexOf(values.attenuationColor)} onChange={(hex) => set({ attenuationColor: linearOf(hex), attenuationDistance: values.attenuationDistance || 0.05 }, 'tint')} />
            </PropRow>
            <PropRow label={t('material.tintDistance')} help={t('material.tintDistanceHelp')}>
              <NumberField label={t('material.tintDistance')} value={values.attenuationDistance * 100} min={0} step={0.05} unit="cm" format={(v) => (v > 0 ? formatNumber(v, { maximumFractionDigits: 1 }) : t('material.none'))} onChange={(v) => set({ attenuationDistance: v / 100 }, 'tintDistance')} />
            </PropRow>
            <PropRow label={t('material.dispersion')} field="material.dispersion" help={t('material.dispersionHelp')}>
              <NumberField label={t('material.dispersion')} value={values.dispersion} min={0} max={1} format={two} onChange={(v) => set({ dispersion: v }, 'dispersion')} />
            </PropRow>
          </>
        )}
        <PropRow label={t('material.clearcoat')} field="material.clearcoat">
          {unit('clearcoat')}
        </PropRow>
        {values.clearcoat > 0 && <PropRow label={t('material.clearcoatRoughness')}>{unit('clearcoatRoughness')}</PropRow>}
        <PropRow label={t('material.sheen')} field="material.sheen">
          <ColorField label={t('material.sheen')} value={hexOf(values.sheenColor)} onChange={(hex) => set({ sheenColor: linearOf(hex) }, 'sheen')} />
        </PropRow>
        {values.sheenColor.some((c) => c > 0) && <PropRow label={t('material.sheenRoughness')}>{unit('sheenRoughness')}</PropRow>}
        <PropRow label={t('material.emission')} field="material.emission">
          <ColorField label={t('material.emission')} value={hexOf(values.emissive)} onChange={(hex) => set({ emissive: linearOf(hex) }, 'emission')} />
        </PropRow>
        {values.emissive.some((c) => c > 0) && (
          <PropRow label={t('material.emissionStrength')}>
            <NumberField label={t('material.emissionStrength')} value={values.emissiveStrength} min={0} step={0.05} digits={1} onChange={(v) => set({ emissiveStrength: v }, 'emissionStrength')} />
          </PropRow>
        )}
      </Section>
    </>
  );
}
