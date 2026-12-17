// The selected object: where it is, how it is turned and sized
import { Euler, Quaternion } from 'three';
import { PropRow, Section, Vec3Field } from '../../../../../components/ui/dense';
import { formatNumber } from '../../../../../lib/i18n';
import type { SceneObject, Vec3 } from '../../../../../lib/scene/model';
import type { Editor } from '../../../core/editor';
import { t } from '../../../texts';
import { ICONS } from '../../../icons';
import { CommandButton, Empty, ModeMark } from '../../../workspace/parts';

const DEG = 180 / Math.PI;
const eulerOf = (q: SceneObject['rotation']): Vec3 => {
  const e = new Euler().setFromQuaternion(new Quaternion(...q));
  return [e.x * DEG, e.y * DEG, e.z * DEG];
};
const quatOf = (deg: Vec3): SceneObject['rotation'] => new Quaternion().setFromEuler(new Euler(deg[0] / DEG, deg[1] / DEG, deg[2] / DEG)).toArray();
// Rounded first, so that a tiny negative angle is 0°, not -0°
const degrees = (v: number) => `${formatNumber(Math.round(v * 10) / 10 || 0, { maximumFractionDigits: 1 })}°`;

export function ObjectPanel({ editor }: { editor: Editor }) {
  const { store } = editor;
  const id = store.selected.value;
  const object = id ? store.scene.value.objects[id] : undefined;
  if (!id || !object) return <Empty icon={ICONS.object}>{t('object.none')}</Empty>;
  const set = (change: Partial<SceneObject>, key: string) =>
    store.update((s) => {
      const o = s.objects[id];
      return o ? { ...s, objects: { ...s.objects, [id]: { ...o, ...change } } } : s;
    }, `${id}:${key}`);
  return (
    <Section title={t('object.transform')}>
      <PropRow label={t('object.position')} field="object.position" below="narrow" mark={<ModeMark editor={editor} target={{ object: id, path: 'translation' }} />}>
        <Vec3Field label={t('object.position')} value={object.translation} onChange={(v) => set({ translation: v }, 'position')} step={0.005} />
      </PropRow>
      <PropRow label={t('object.rotation')} field="object.rotation" below="narrow" mark={<ModeMark editor={editor} target={{ object: id, path: 'rotation' }} />}>
        <Vec3Field label={t('object.rotation')} value={eulerOf(object.rotation)} onChange={(v) => set({ rotation: quatOf(v) }, 'rotation')} step={0.5} digits={1} format={degrees} />
      </PropRow>
      <PropRow label={t('object.scale')} field="object.scale" below="narrow" mark={<ModeMark editor={editor} target={{ object: id, path: 'scale' }} />}>
        <Vec3Field label={t('object.scale')} value={object.scale} onChange={(v) => set({ scale: v }, 'scale')} step={0.005} />
      </PropRow>
      <div class="flex flex-wrap gap-1.5 pt-1.5">
        <CommandButton editor={editor} id="object.floor" />
        <CommandButton editor={editor} id="object.delete" variant="danger" />
      </div>
    </Section>
  );
}
