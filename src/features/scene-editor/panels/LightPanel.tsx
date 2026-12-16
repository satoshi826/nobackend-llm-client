// The light: the environment (a sky, a studio, or an HDR picture), the sun, and what the camera sees behind the scene
import { useRef } from 'preact/hooks';
import { Button, Icon, Segmented, Slider } from '../../../components/ui';
import { Group, Row, Switch } from '../../../components/settings/settings-ui';
import { formatNumber } from '../../../lib/i18n';
import { ENVIRONMENTS, type SceneState } from '../../../lib/scene/model';
import { t } from '../texts';
import type { EditorStore } from '../store';
import { ColorField } from './fields';

const deg = (v: number) => `${formatNumber(v, { maximumFractionDigits: 1 })}°`;
const one = (v: number) => formatNumber(v, { minimumFractionDigits: 1, maximumFractionDigits: 2 });

export function LightPanel({ store }: { store: EditorStore }) {
  const state = store.scene.value;
  const { environment, sun, background } = state;
  const file = useRef<HTMLInputElement>(null);
  const update = (change: (s: SceneState) => SceneState, key: string) => store.update(change, `light:${key}`);
  const image = store.environmentImage.value;
  const missing = environment.type === 'image' && image?.name !== environment.image;
  return (
    <div class="space-y-8">
      <Group title={t('light.environment')}>
        <Row
          below={
            <Segmented
              stretch
              label={t('light.environment')}
              items={ENVIRONMENTS.map((id) => ({ id, label: t(`environment.${id}`) }))}
              value={environment.type}
              onChange={(type) => {
                if (type === 'image' && !image) file.current?.click();
                else update((s) => ({ ...s, environment: { ...s.environment, type, ...(type === 'image' && image ? { image: image.name } : {}) } }), 'type');
              }}
            />
          }
        />
        {environment.type === 'image' && (
          <Row
            label={missing ? t('light.imageMissing', { name: environment.image ?? '' }) : (environment.image ?? '')}
            control={
              <Button variant="outline" onClick={() => file.current?.click()}>
                <Icon name="upload" />
                {t('light.loadImage')}
              </Button>
            }
          />
        )}
        <Row below={<Slider label={t('light.intensity')} value={environment.intensity} min={0} max={4} step={0.05} format={one} onChange={(v) => update((s) => ({ ...s, environment: { ...s.environment, intensity: v } }), 'intensity')} />} />
        {environment.type === 'image' && (
          <Row below={<Slider label={t('light.rotation')} value={environment.rotation} min={-180} max={180} step={1} format={deg} onChange={(v) => update((s) => ({ ...s, environment: { ...s.environment, rotation: v } }), 'rotation')} />} />
        )}
        <input ref={file} type="file" accept=".hdr" class="hidden" onChange={(e) => {
          const f = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (f) void store.loadEnvironment(f);
        }} />
      </Group>
      {environment.type !== 'image' && (
        <Group title={t('light.sun')}>
          <Row label={t('light.sunOn')} control={<Switch label={t('light.sunOn')} checked={sun.on} onChange={(on) => update((s) => ({ ...s, sun: { ...s.sun, on } }), 'sunOn')} />} />
          {sun.on && (
            <>
              <Row below={<Slider label={t('light.azimuth')} value={sun.azimuth} min={-180} max={180} step={1} format={deg} onChange={(v) => update((s) => ({ ...s, sun: { ...s.sun, azimuth: v } }), 'azimuth')} />} />
              <Row below={<Slider label={t('light.elevation')} value={sun.elevation} min={0} max={90} step={1} format={deg} onChange={(v) => update((s) => ({ ...s, sun: { ...s.sun, elevation: v } }), 'elevation')} />} />
              <Row below={<Slider label={t('light.size')} help={t('light.sizeHelp')} value={sun.angularDiameter} min={0.1} max={20} step={0.1} format={deg} onChange={(v) => update((s) => ({ ...s, sun: { ...s.sun, angularDiameter: v } }), 'size')} />} />
              <Row below={<Slider label={t('light.sunIntensity')} value={sun.intensity} min={0} max={20} step={0.1} format={one} onChange={(v) => update((s) => ({ ...s, sun: { ...s.sun, intensity: v } }), 'sunIntensity')} />} />
              <Row below={<ColorField label={t('light.sunColor')} value={sun.color} onChange={(v) => update((s) => ({ ...s, sun: { ...s.sun, color: v } }), 'sunColor')} />} />
            </>
          )}
        </Group>
      )}
      <Group title={t('light.background')}>
        <Row
          below={
            <Segmented
              stretch
              label={t('light.background')}
              items={[
                { id: 'environment', label: t('background.environment') },
                { id: 'color', label: t('background.color') }
              ]}
              value={background.type}
              onChange={(type) => update((s) => ({ ...s, background: type === 'color' ? { type, color: [0.8, 0.8, 0.8] } : { type } }), 'background')}
            />
          }
        />
        {background.type === 'color' && (
          <Row below={<ColorField label={t('background.color')} value={background.color} onChange={(color) => update((s) => ({ ...s, background: { type: 'color', color } }), 'backgroundColor')} />} />
        )}
      </Group>
    </div>
  );
}
