// The picture: its size, how long the path tracer works on it, and how light becomes colour (which the preview shows too)
import { Chip, Segmented } from '../../../../../components/ui';
import { NumberField, PropRow, Section } from '../../../../../components/ui/dense';
import { formatNumber } from '../../../../../lib/i18n';
import { exposureOf, RENDER_RANGES, TONE_MAPPINGS, type RenderSettings } from '../../../../../lib/scene/model';
import type { Editor } from '../../../core/editor';
import { t } from '../../../texts';

/** Shapes of picture, as width over height */
const SHAPES = [
  ['3:2', 3 / 2],
  ['4:3', 4 / 3],
  ['1:1', 1],
  ['4:5', 4 / 5],
  ['16:9', 16 / 9]
] as const;
const { side: SIDE, samples: SAMPLES, bounces: BOUNCES, exposure: EXPOSURE } = RENDER_RANGES;

export function OutputPanel({ editor }: { editor: Editor }) {
  const { store } = editor;
  const render = store.scene.value.render;
  const set = (change: Partial<RenderSettings>, key: string) => store.update((s) => ({ ...s, render: { ...s.render, ...change } }), `render:${key}`);
  const side = Math.max(render.width, render.height);
  const shape = (ratio: number) => (ratio >= 1 ? { width: side, height: Math.round(side / ratio) } : { width: Math.round(side * ratio), height: side });
  return (
    <>
      <Section title={t('output.size')}>
        <PropRow label={t('output.shape')} field="output.size" below>
          <div class="flex flex-wrap gap-1" role="group" aria-label={t('output.shape')}>
            {SHAPES.map(([name, ratio]) => {
              const on = Math.abs(render.width / render.height - ratio) < 0.01;
              return (
                <Chip key={name} on={on} aria-pressed={on} class="h-6 px-2.5 pointer-coarse:h-8" onClick={() => !on && set(shape(ratio), 'shape')}>
                  {name}
                </Chip>
              );
            })}
          </div>
        </PropRow>
        <PropRow label={t('output.width')}>
          <NumberField label={t('output.width')} value={render.width} min={SIDE[0]} max={SIDE[1]} step={4} digits={0} unit="px" format={(v) => formatNumber(Math.round(v))} onChange={(v) => set({ width: Math.round(v) }, 'width')} />
        </PropRow>
        <PropRow label={t('output.height')}>
          <NumberField label={t('output.height')} value={render.height} min={SIDE[0]} max={SIDE[1]} step={4} digits={0} unit="px" format={(v) => formatNumber(Math.round(v))} onChange={(v) => set({ height: Math.round(v) }, 'height')} />
        </PropRow>
      </Section>
      <Section title={t('output.quality')}>
        <PropRow label={t('output.samples')} field="output.samples" help={t('output.samplesHelp')}>
          <NumberField label={t('output.samples')} value={render.samples} min={SAMPLES[0]} step={4} digits={0} format={(v) => formatNumber(Math.round(v))} onChange={(v) => set({ samples: Math.min(Math.round(v), SAMPLES[1]) }, 'samples')} />
        </PropRow>
        <PropRow label={t('output.bounces')} field="output.bounces" help={t('output.bouncesHelp')}>
          <NumberField label={t('output.bounces')} value={render.bounces} min={BOUNCES[0]} max={BOUNCES[1]} step={1} digits={0} format={(v) => formatNumber(Math.round(v))} onChange={(v) => set({ bounces: Math.round(v) }, 'bounces')} />
        </PropRow>
      </Section>
      <Section title={t('output.look')}>
        <PropRow label={t('output.exposure')} field="output.exposure">
          <NumberField label={t('output.exposure')} value={exposureOf(store.scene.value)} min={EXPOSURE[0]} max={EXPOSURE[1]} unit="EV" format={(v) => `${v > 0 ? '+' : ''}${formatNumber(v, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`} onChange={(v) => set({ exposure: v }, 'exposure')} />
        </PropRow>
        <PropRow label={t('output.toneMapping')} field="output.toneMapping" help={t('output.toneMappingHelp')} below>
          <Segmented stretch size="sm" label={t('output.toneMapping')} items={TONE_MAPPINGS.map((id) => ({ id, label: t(`tone.${id}`) }))} value={render.toneMapping} onChange={(toneMapping) => set({ toneMapping }, 'tone')} />
        </PropRow>
      </Section>
    </>
  );
}
