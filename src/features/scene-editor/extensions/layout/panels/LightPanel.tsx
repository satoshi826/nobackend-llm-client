// The light: the environment (a sky, a studio, or an HDR picture), the sun, and what the camera sees behind the scene
import { Segmented } from '../../../../../components/ui';
import { ColorField, NumberField, PropRow, Section } from '../../../../../components/ui/dense';
import { Switch } from '../../../../../components/settings/settings-ui';
import { formatNumber } from '../../../../../lib/i18n';
import { hexOf, linearOf } from '../../../../../lib/scene/color';
import { same } from '../../../../../lib/scene/merge';
import { DEFAULT_SUN, ENVIRONMENTS, reachable, type SceneState } from '../../../../../lib/scene/model';
import type { Editor } from '../../../core/editor';
import { t } from '../../../texts';
import { ICONS } from '../../../icons';
import { CommandButton, ModeMark } from '../../../workspace/parts';
import { ObjectLinks, OtherSection, TrackRows } from './facts';

const deg = (v: number) => `${formatNumber(v, { maximumFractionDigits: 1 })}°`;
const one = (v: number) => formatNumber(v, { minimumFractionDigits: 1, maximumFractionDigits: 2 });

export function LightPanel({ editor }: { editor: Editor }) {
  const { store } = editor;
  const scene = store.scene.value;
  const { environment, sun, background } = scene;
  const update = (change: (s: SceneState) => SceneState, key: string) => store.update(change, `light:${key}`);
  const image = store.environmentImage.value;
  const others = reachable(scene).flatMap((id) => {
    const o = scene.objects[id];
    return o?.light ? [{ id, name: o.name, detail: t(`light.${o.light.kind}`), icon: ICONS.lamp }] : [];
  });
  const missing = environment.type === 'image' && image?.name !== environment.image;
  return (
    <>
      <Section title={t('light.environment')}>
        <PropRow label={t('light.environment')} field="light.environment" below>
          <Segmented
            stretch
            size="sm"
            label={t('light.environment')}
            items={ENVIRONMENTS.map((id) => ({ id, label: t(`environment.${id}`) }))}
            value={environment.type}
            onChange={(type) => {
              if (type === 'image' && !image) editor.pick('environment');
              else update((s) => ({ ...s, environment: { ...s.environment, type, ...(type === 'image' && image ? { image: image.name } : {}) } }), 'type');
            }}
          />
        </PropRow>
        {environment.type === 'image' && (
          <div class="flex items-center gap-2 py-0.5">
            <span class="min-w-0 flex-1 truncate text-xs text-muted">{missing ? t('light.imageMissing', { name: environment.image ?? '' }) : environment.image}</span>
            <CommandButton editor={editor} id="light.loadImage" />
          </div>
        )}
        <PropRow label={t('light.intensity')} field="light.intensity">
          <NumberField label={t('light.intensity')} value={environment.intensity} min={0} max={4} format={one} onChange={(v) => update((s) => ({ ...s, environment: { ...s.environment, intensity: v } }), 'intensity')} />
        </PropRow>
        {(environment.type === 'image' || environment.rotation !== 0) && (
          <PropRow label={t('light.rotation')} field="light.rotation">
            <NumberField label={t('light.rotation')} value={environment.rotation} min={-180} max={180} format={deg} onChange={(v) => update((s) => ({ ...s, environment: { ...s.environment, rotation: v } }), 'rotation')} />
          </PropRow>
        )}
      </Section>
      {(environment.type !== 'image' || !same(sun, DEFAULT_SUN)) && (
        <Section title={t('light.sun')}>
          <PropRow label={t('light.sunOn')} field="light.sunOn">
            <Switch label={t('light.sunOn')} checked={sun.on} onChange={(on) => update((s) => ({ ...s, sun: { ...s.sun, on } }), 'sunOn')} />
          </PropRow>
          {(sun.on || !same({ ...sun, on: true }, DEFAULT_SUN)) && (
            <>
              <PropRow label={t('light.azimuth')} mark={<ModeMark editor={editor} target={{ sun: 'azimuth' }} />} field="light.azimuth">
                <NumberField label={t('light.azimuth')} value={sun.azimuth} min={-180} max={180} format={deg} onChange={(v) => update((s) => ({ ...s, sun: { ...s.sun, azimuth: v } }), 'azimuth')} />
              </PropRow>
              <PropRow label={t('light.elevation')} mark={<ModeMark editor={editor} target={{ sun: 'elevation' }} />} field="light.elevation">
                <NumberField label={t('light.elevation')} value={sun.elevation} min={0} max={90} format={deg} onChange={(v) => update((s) => ({ ...s, sun: { ...s.sun, elevation: v } }), 'elevation')} />
              </PropRow>
              <PropRow label={t('light.size')} mark={<ModeMark editor={editor} target={{ sun: 'angularDiameter' }} />} field="light.size" help={t('light.sizeHelp')}>
                <NumberField label={t('light.size')} value={sun.angularDiameter} min={0.1} max={20} format={deg} onChange={(v) => update((s) => ({ ...s, sun: { ...s.sun, angularDiameter: v } }), 'size')} />
              </PropRow>
              <PropRow label={t('light.sunIntensity')} mark={<ModeMark editor={editor} target={{ sun: 'intensity' }} />} field="light.sunIntensity">
                <NumberField label={t('light.sunIntensity')} value={sun.intensity} min={0} max={20} format={one} onChange={(v) => update((s) => ({ ...s, sun: { ...s.sun, intensity: v } }), 'sunIntensity')} />
              </PropRow>
              <PropRow label={t('light.sunColor')} mark={<ModeMark editor={editor} target={{ sun: 'color' }} />} field="light.sunColor">
                <ColorField label={t('light.sunColor')} value={hexOf(sun.color)} onChange={(hex) => update((s) => ({ ...s, sun: { ...s.sun, color: linearOf(hex) } }), 'sunColor')} />
              </PropRow>
            </>
          )}
        </Section>
      )}
      <Section title={t('light.background')}>
        <PropRow label={t('light.background')} field="light.background" below>
          <Segmented
            stretch
            size="sm"
            label={t('light.background')}
            items={[
              { id: 'environment', label: t('background.environment') },
              { id: 'color', label: t('background.color') }
            ]}
            value={background.type}
            onChange={(type) => update((s) => ({ ...s, background: type === 'color' ? { type, color: [0.8, 0.8, 0.8] } : { type } }), 'background')}
          />
        </PropRow>
        {background.type === 'color' && (
          <PropRow label={t('background.color')}>
            <ColorField label={t('background.color')} value={hexOf(background.color)} onChange={(hex) => update((s) => ({ ...s, background: { type: 'color', color: linearOf(hex) } }), 'backgroundColor')} />
          </PropRow>
        )}
      </Section>
      <TrackRows state={scene} of={(x) => 'sun' in x} />
      {others.length > 0 && (
        <Section title={t('light.others')}>
          <ObjectLinks editor={editor} items={others} />
        </Section>
      )}
      <OtherSection key={scene.assets[0]} facts={scene.file.sun} />
    </>
  );
}
