// The shot's camera: its lens, where it stands, and depth of field. The view has its own camera; this one moves only
// while the view looks through it, or when it is set to the view.
import { Select } from '../../../../../components/ui';
import { NumberField, PropRow, Section, Vec3Field } from '../../../../../components/ui/dense';
import { Switch } from '../../../../../components/settings/settings-ui';
import { formatNumber } from '../../../../../lib/i18n';
import { focalLength, reachable, type CameraState } from '../../../../../lib/scene/model';
import type { Editor } from '../../../core/editor';
import { t } from '../../../texts';
import { ICONS } from '../../../icons';
import { CommandButton, ModeMark } from '../../../workspace/parts';
import { ObjectLinks, OtherSection, TrackRows } from './facts';

export function CameraPanel({ editor }: { editor: Editor }) {
  const { store } = editor;
  const camera = store.scene.value.camera;
  const set = (change: Partial<CameraState>, key: string) => store.update((s) => ({ ...s, camera: { ...s.camera, ...change } }), `camera:${key}`);
  const blur = camera.fStop > 0;
  const scene = store.scene.value;
  // What the focus can follow: the objects a press selects, and the one it follows now
  const choices = [...new Set([...scene.roots, ...(camera.focusOn === null ? [] : [camera.focusOn])])].flatMap((id) => {
    const o = scene.objects[id];
    return o ? [{ id, name: o.name }] : [];
  });
  const toTarget = Math.hypot(...camera.position.map((p, i) => p - (camera.target[i] ?? 0)));
  const others = reachable(scene).flatMap((id) => {
    const o = scene.objects[id];
    return o?.lens ? [{ id, name: o.name, detail: t(`lens.${o.lens.kind}`), icon: ICONS.camera }] : [];
  });
  return (
    <>
      <Section title={t('camera.shot')}>
        <div class="flex flex-wrap gap-1.5 pb-1">
          <CommandButton editor={editor} id="view.through" />
          {!store.through.value && <CommandButton editor={editor} id="camera.toView" />}
        </div>
        <PropRow label={t('camera.focalLength')} field="camera.focalLength" help={t('camera.focalLengthHelp')} mark={<ModeMark editor={editor} target={{ camera: 'fovY' }} />}>
          <NumberField label={t('camera.focalLength')} value={focalLength(camera.fovY)} min={8} max={400} step={0.5} unit="mm" format={(v) => formatNumber(Math.round(v))} onChange={(mm) => set({ fovY: (2 * Math.atan(12 / mm) * 180) / Math.PI }, 'fov')} />
        </PropRow>
        <PropRow label={t('camera.position')} field="camera.position" below="narrow" mark={<ModeMark editor={editor} target={{ camera: 'position' }} />}>
          <Vec3Field label={t('camera.position')} value={camera.position} onChange={(v) => set({ position: v }, 'position')} step={0.005} />
        </PropRow>
        <PropRow label={t('camera.target')} field="camera.target" below="narrow" mark={<ModeMark editor={editor} target={{ camera: 'target' }} />}>
          <Vec3Field label={t('camera.target')} value={camera.target} onChange={(v) => set({ target: v }, 'target')} step={0.005} />
        </PropRow>
      </Section>
      <Section title={t('camera.depth')}>
        <PropRow label={t('camera.blur')} field="camera.blur" help={t('camera.depthHelp')}>
          <Switch label={t('camera.blur')} checked={blur} onChange={(on) => {
              // Turned on with something selected, the focus follows it
              const follow = on && camera.focusOn === null ? store.selected.value : camera.focusOn;
              set({ fStop: on ? 2.8 : 0, focusOn: follow }, 'blur');
              if (!on) store.pickFocus(false);
            }}
          />
        </PropRow>
        {/* Without blur, what the file says of the focus */}
        {(blur || camera.focusOn !== null || Math.abs(camera.focusDistance - toTarget) > 1e-3) && (
          <>
            {blur && (
              <PropRow label={t('camera.fStop')} field="camera.fStop" help={t('camera.fStopHelp')} mark={<ModeMark editor={editor} target={{ camera: 'fStop' }} />}>
                <NumberField label={t('camera.fStop')} value={camera.fStop} min={0.7} max={32} step={0.02} format={(v) => `f/${formatNumber(v, { maximumFractionDigits: 1 })}`} onChange={(v) => set({ fStop: v }, 'fStop')} />
              </PropRow>
            )}
            <PropRow label={t('camera.focusOn')} field="camera.focusOn" help={t('camera.focusOnHelp')}>
              <Select compact class="w-full" aria-label={t('camera.focusOn')} value={camera.focusOn ?? ''} onChange={(e) => store.focusOn(e.currentTarget.value || null)}>
                <option value="">{t('camera.focusByDistance')}</option>
                {choices.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </PropRow>
            {/* Following an object, the distance shown is worked out; set by hand, the focus stays there */}
            <PropRow label={t('camera.focusDistance')} field="camera.focusDistance" mark={<ModeMark editor={editor} target={{ camera: 'focusDistance' }} />}>
              <NumberField label={t('camera.focusDistance')} value={store.shot().focusDistance} min={0.001} step={0.005} unit="m" onChange={(v) => set({ focusDistance: v, focusOn: null }, 'focus')} />
            </PropRow>
            <div class="flex flex-wrap gap-1.5 pt-1">
              <CommandButton editor={editor} id="camera.pickFocus" />
              <CommandButton editor={editor} id="camera.focusTarget" />
            </div>
          </>
        )}
      </Section>
      <TrackRows state={scene} of={(x) => 'camera' in x} />
      {others.length > 0 && (
        <Section title={t('camera.others')}>
          <ObjectLinks editor={editor} items={others} />
        </Section>
      )}
      <OtherSection key={scene.assets[0]} facts={scene.file.camera} />
    </>
  );
}
