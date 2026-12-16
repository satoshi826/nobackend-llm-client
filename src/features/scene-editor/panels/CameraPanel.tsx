// The camera: its lens (field of view as a focal length), and depth of field (f-number and where it is sharp)
import { Button, Icon, Slider } from '../../../components/ui';
import { Group, Row, Switch } from '../../../components/settings/settings-ui';
import { formatNumber } from '../../../lib/i18n';
import { focalLength, type CameraState } from '../../../lib/scene/model';
import { t } from '../texts';
import type { EditorStore } from '../store';
import { NumberField, Vec3Field } from './fields';

/** f-numbers on the slider, a third of a stop apart as lenses have them */
const STOPS = [1.4, 1.6, 1.8, 2, 2.2, 2.5, 2.8, 3.2, 3.5, 4, 4.5, 5, 5.6, 6.3, 7.1, 8, 9, 10, 11, 13, 14, 16, 18, 20, 22];
const nearestStop = (f: number): number => STOPS.reduce((best, s, i) => (Math.abs(s - f) < Math.abs((STOPS[best] ?? 0) - f) ? i : best), 0);

export function CameraPanel({ store }: { store: EditorStore }) {
  const camera = store.scene.value.camera;
  const set = (change: Partial<CameraState>, key: string) => store.update((s) => ({ ...s, camera: { ...s.camera, ...change } }), `camera:${key}`);
  const blur = camera.fStop > 0;
  const toTarget = Math.hypot(...camera.position.map((p, i) => p - (camera.target[i] ?? 0)));
  return (
    <div class="space-y-8">
      <Group title={t('camera.lens')}>
        <Row
          below={
            <Slider
              label={t('camera.focalLength')}
              help={t('camera.focalLengthHelp')}
              value={focalLength(camera.fovY)}
              min={12}
              max={300}
              step={1}
              format={(v) => `${formatNumber(Math.round(v))} mm`}
              onChange={(mm) => set({ fovY: (2 * Math.atan(12 / mm) * 180) / Math.PI }, 'fov')}
            />
          }
        />
        <Row below={<Vec3Field label={t('camera.position')} unit="m" value={camera.position} onChange={(v) => set({ position: v }, 'position')} />} />
        <Row below={<Vec3Field label={t('camera.target')} unit="m" value={camera.target} onChange={(v) => set({ target: v }, 'target')} />} />
      </Group>
      <Group title={t('camera.depth')} help={t('camera.depthHelp')}>
        <Row label={t('camera.blur')} control={<Switch label={t('camera.blur')} checked={blur} onChange={(on) => set({ fStop: on ? 2.8 : 0, focusDistance: camera.focusDistance || toTarget }, 'blur')} />} />
        {blur && (
          <>
            <Row below={<Slider label={t('camera.fStop')} help={t('camera.fStopHelp')} value={nearestStop(camera.fStop)} min={0} max={STOPS.length - 1} step={1} format={(i) => `f/${formatNumber(STOPS[i] ?? 2.8)}`} onChange={(i) => set({ fStop: STOPS[i] ?? 2.8 }, 'fStop')} />} />
            <Row below={<NumberField label={t('camera.focusDistance')} unit="m" value={camera.focusDistance} min={0.001} step={0.01} onChange={(v) => set({ focusDistance: v }, 'focus')} />} />
            <Row
              below={
                <div class="flex flex-wrap gap-2">
                  <Button variant="outline" aria-pressed={store.pickingFocus.value} class={store.pickingFocus.value ? 'border-line-strong bg-accent-soft' : undefined} onClick={() => (store.pickingFocus.value = !store.pickingFocus.value)}>
                    <Icon name="search" />
                    {t('camera.pickFocus')}
                  </Button>
                  <Button variant="outline" onClick={() => set({ focusDistance: toTarget }, 'focus')}>
                    {t('camera.focusTarget')}
                  </Button>
                </div>
              }
            />
          </>
        )}
      </Group>
    </div>
  );
}
