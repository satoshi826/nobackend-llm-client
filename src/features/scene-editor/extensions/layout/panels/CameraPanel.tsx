// The shot's camera: its lens, where it stands, and depth of field. The view has its own camera; this one moves only
// while the view looks through it, or when it is set to the view.
import { NumberField, PropRow, Section, Vec3Field } from '../../../../../components/ui';
import { Switch } from '../../../../../components/settings/settings-ui';
import { formatNumber } from '../../../../../lib/i18n';
import { focalLength, type CameraState } from '../../../../../lib/scene/model';
import type { Editor } from '../../../core/editor';
import { t } from '../../../texts';
import { CommandButton } from '../../../workspace/parts';

export function CameraPanel({ editor }: { editor: Editor }) {
  const { store } = editor;
  const camera = store.scene.value.camera;
  const set = (change: Partial<CameraState>, key: string) => store.update((s) => ({ ...s, camera: { ...s.camera, ...change } }), `camera:${key}`);
  const blur = camera.fStop > 0;
  return (
    <>
      <Section title={t('camera.shot')}>
        <div class="flex flex-wrap gap-1.5 pb-1">
          <CommandButton editor={editor} id="view.through" />
          {!store.through.value && <CommandButton editor={editor} id="camera.toView" />}
        </div>
        <PropRow label={t('camera.focalLength')} field="camera.focalLength" help={t('camera.focalLengthHelp')}>
          <NumberField label={t('camera.focalLength')} value={focalLength(camera.fovY)} min={8} max={400} step={0.5} unit="mm" format={(v) => formatNumber(Math.round(v))} onChange={(mm) => set({ fovY: (2 * Math.atan(12 / mm) * 180) / Math.PI }, 'fov')} />
        </PropRow>
        <PropRow label={t('camera.position')} field="camera.position">
          <Vec3Field label={t('camera.position')} value={camera.position} onChange={(v) => set({ position: v }, 'position')} step={0.005} />
        </PropRow>
        <PropRow label={t('camera.target')} field="camera.target">
          <Vec3Field label={t('camera.target')} value={camera.target} onChange={(v) => set({ target: v }, 'target')} step={0.005} />
        </PropRow>
      </Section>
      <Section title={t('camera.depth')}>
        <PropRow label={t('camera.blur')} field="camera.blur" help={t('camera.depthHelp')}>
          <Switch label={t('camera.blur')} checked={blur} onChange={(on) => {
              set({ fStop: on ? 2.8 : 0 }, 'blur');
              if (!on) store.pickFocus(false);
            }}
          />
        </PropRow>
        {blur && (
          <>
            <PropRow label={t('camera.fStop')} field="camera.fStop" help={t('camera.fStopHelp')}>
              <NumberField label={t('camera.fStop')} value={camera.fStop} min={0.7} max={32} step={0.02} format={(v) => `f/${formatNumber(v, { maximumFractionDigits: 1 })}`} onChange={(v) => set({ fStop: v }, 'fStop')} />
            </PropRow>
            <PropRow label={t('camera.focusDistance')} field="camera.focusDistance">
              <NumberField label={t('camera.focusDistance')} value={camera.focusDistance} min={0.001} step={0.005} unit="m" onChange={(v) => set({ focusDistance: v }, 'focus')} />
            </PropRow>
            <div class="flex flex-wrap gap-1.5 pt-1">
              <CommandButton editor={editor} id="camera.pickFocus" />
              <CommandButton editor={editor} id="camera.focusTarget" />
            </div>
          </>
        )}
      </Section>
    </>
  );
}
