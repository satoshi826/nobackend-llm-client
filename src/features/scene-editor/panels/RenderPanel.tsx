// The picture: its size, how long the path tracer works on it, and how light becomes colour (which the preview shows too)
import { Chip, Segmented, Slider } from '../../../components/ui';
import { Group, Row } from '../../../components/settings/settings-ui';
import { formatNumber } from '../../../lib/i18n';
import { TONE_MAPPINGS, type RenderSettings } from '../../../lib/scene/model';
import { t } from '../texts';
import type { EditorStore } from '../store';
import { NumberField } from './fields';

/** Shapes of picture, as width over height */
const SHAPES = [
  ['3:2', 3 / 2],
  ['4:3', 4 / 3],
  ['1:1', 1],
  ['4:5', 4 / 5],
  ['16:9', 16 / 9]
] as const;
const SAMPLES = [16, 32, 64, 128, 256, 512, 1024, 2048, 4096];
const MAX_SIDE = 4096;

export function RenderPanel({ store }: { store: EditorStore }) {
  const render = store.scene.value.render;
  const set = (change: Partial<RenderSettings>, key: string) => store.update((s) => ({ ...s, render: { ...s.render, ...change } }), `render:${key}`);
  const side = Math.max(render.width, render.height);
  const shape = (ratio: number) => (ratio >= 1 ? { width: side, height: Math.round(side / ratio) } : { width: Math.round(side * ratio), height: side });
  const samplesAt = SAMPLES.reduce((best, s, i) => (Math.abs(Math.log(s / render.samples)) < Math.abs(Math.log((SAMPLES[best] ?? 1) / render.samples)) ? i : best), 0);
  return (
    <div class="space-y-8">
      <Group title={t('render.size')}>
        <Row
          below={
            <div class="flex flex-wrap gap-1.5" role="group" aria-label={t('render.shape')}>
              {SHAPES.map(([name, ratio]) => {
                const on = Math.abs(render.width / render.height - ratio) < 0.01;
                return (
                  <Chip key={name} on={on} aria-pressed={on} onClick={() => set(shape(ratio), 'shape')}>
                    {name}
                  </Chip>
                );
              })}
            </div>
          }
        />
        <Row
          below={
            <div class="grid grid-cols-2 gap-3">
              <NumberField label={t('render.width')} unit="px" value={render.width} min={16} max={MAX_SIDE} step={1} digits={0} onChange={(v) => set({ width: Math.round(v) }, 'width')} />
              <NumberField label={t('render.height')} unit="px" value={render.height} min={16} max={MAX_SIDE} step={1} digits={0} onChange={(v) => set({ height: Math.round(v) }, 'height')} />
            </div>
          }
        />
      </Group>
      <Group title={t('render.quality')}>
        <Row below={<Slider label={t('render.samples')} help={t('render.samplesHelp')} value={samplesAt} min={0} max={SAMPLES.length - 1} step={1} format={(i) => formatNumber(SAMPLES[i] ?? 256)} onChange={(i) => set({ samples: SAMPLES[i] ?? 256 }, 'samples')} />} />
        <Row below={<Slider label={t('render.bounces')} help={t('render.bouncesHelp')} value={render.bounces} min={2} max={32} step={1} onChange={(v) => set({ bounces: v }, 'bounces')} />} />
      </Group>
      <Group title={t('render.look')}>
        <Row below={<Slider label={t('render.exposure')} value={render.exposure} min={-5} max={5} step={0.1} format={(v) => `${v > 0 ? '+' : ''}${formatNumber(v, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} EV`} onChange={(v) => set({ exposure: v }, 'exposure')} />} />
        <Row
          label={t('render.toneMapping')}
          help={t('render.toneMappingHelp')}
          below={<Segmented stretch label={t('render.toneMapping')} items={TONE_MAPPINGS.map((id) => ({ id, label: t(`tone.${id}`) }))} value={render.toneMapping} onChange={(toneMapping) => set({ toneMapping }, 'tone')} />}
        />
      </Group>
    </div>
  );
}
