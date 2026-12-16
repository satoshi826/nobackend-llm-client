// A material: a preset in one press, then its values
import { Chip, Disclosure, Slider } from '../../../components/ui';
import { Row, Switch } from '../../../components/settings/settings-ui';
import { formatNumber } from '../../../lib/i18n';
import type { MaterialValues } from '../../../lib/scene/model';
import { applyPreset, PRESETS, presetOf } from '../../../lib/scene/presets';
import { t } from '../texts';
import type { EditorStore } from '../store';
import { ColorField } from './fields';

const two = (v: number) => formatNumber(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function MaterialPanel({ store, id }: { store: EditorStore; id: string }) {
  const values = store.scene.value.materials[id];
  if (!values) return null;
  const set = (change: Partial<MaterialValues>, key: string) => store.update((s) => ({ ...s, materials: { ...s.materials, [id]: { ...values, ...change } } }), `${id}:${key}`);
  const active = presetOf(values);
  const slider = (key: 'metallic' | 'roughness' | 'transmission' | 'clearcoat' | 'clearcoatRoughness' | 'sheenRoughness', label: string) => (
    <Slider label={label} value={values[key]} min={0} max={1} step={0.01} format={two} onChange={(v) => set({ [key]: v }, key)} />
  );
  const glass = values.transmission > 0;
  return (
    <>
      <Row
        label={t('material.preset')}
        below={
          <div class="flex flex-wrap gap-1.5" role="group" aria-label={t('material.preset')}>
            {PRESETS.map((p) => (
              <Chip key={p} on={active === p} aria-pressed={active === p} onClick={() => store.update((s) => ({ ...s, materials: { ...s.materials, [id]: applyPreset(values, p) } }))}>
                {t(`preset.${p}`)}
              </Chip>
            ))}
          </div>
        }
      />
      <Row below={<ColorField label={t('material.color')} value={values.baseColor} onChange={(v) => set({ baseColor: v }, 'color')} />} />
      <Row below={slider('metallic', t('material.metallic'))} />
      <Row below={slider('roughness', t('material.roughness'))} />
      <Row below={slider('transmission', t('material.transmission'))} />
      <Row below={<Slider label={t('material.ior')} help={t('material.iorHelp')} value={values.ior} min={1} max={2.5} step={0.01} format={two} onChange={(v) => set({ ior: v }, 'ior')} />} />
      <Row
        below={
          <Disclosure summary={t('material.more')}>
            <div class="space-y-4 pt-3">
              {glass && (
                <>
                  <div class="flex items-center justify-between gap-3 text-sm">
                    <span>{t('material.solid')}</span>
                    <Switch label={t('material.solid')} checked={values.thickness > 0} onChange={(on) => set({ thickness: on ? 0.01 : 0 }, 'solid')} />
                  </div>
                  <ColorField label={t('material.tint')} value={values.attenuationColor} onChange={(v) => set({ attenuationColor: v, attenuationDistance: values.attenuationDistance || 0.05 }, 'tint')} />
                  <Slider label={t('material.tintDistance')} help={t('material.tintDistanceHelp')} value={values.attenuationDistance} min={0} max={1} step={0.005} format={(v) => (v > 0 ? `${formatNumber(v * 100, { maximumFractionDigits: 1 })} cm` : t('material.none'))} onChange={(v) => set({ attenuationDistance: v }, 'tintDistance')} />
                  <Slider label={t('material.dispersion')} help={t('material.dispersionHelp')} value={values.dispersion} min={0} max={1} step={0.01} format={two} onChange={(v) => set({ dispersion: v }, 'dispersion')} />
                </>
              )}
              {slider('clearcoat', t('material.clearcoat'))}
              {values.clearcoat > 0 && slider('clearcoatRoughness', t('material.clearcoatRoughness'))}
              <ColorField label={t('material.sheen')} value={values.sheenColor} onChange={(v) => set({ sheenColor: v }, 'sheen')} />
              {values.sheenColor.some((c) => c > 0) && slider('sheenRoughness', t('material.sheenRoughness'))}
              <ColorField label={t('material.emission')} value={values.emissive} onChange={(v) => set({ emissive: v }, 'emission')} />
              {values.emissive.some((c) => c > 0) && (
                <Slider label={t('material.emissionStrength')} value={values.emissiveStrength} min={0} max={50} step={0.1} format={(v) => formatNumber(v, { maximumFractionDigits: 1 })} onChange={(v) => set({ emissiveStrength: v }, 'emissionStrength')} />
              )}
            </div>
          </Disclosure>
        }
      />
    </>
  );
}
