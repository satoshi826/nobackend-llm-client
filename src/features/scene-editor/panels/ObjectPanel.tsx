// The selected object: where it is, how it is turned and sized, and the materials of what it holds
import { Euler, Quaternion } from 'three';
import { Button, EmptyState, Icon, Select } from '../../../components/ui';
import { Group, Row } from '../../../components/settings/settings-ui';
import { materialsUnder, type SceneObject, type Vec3 } from '../../../lib/scene/model';
import { t } from '../texts';
import type { EditorStore } from '../store';
import { Vec3Field } from './fields';
import { MaterialPanel } from './MaterialPanel';

const DEG = 180 / Math.PI;

const eulerOf = (q: SceneObject['rotation']): Vec3 => {
  const e = new Euler().setFromQuaternion(new Quaternion(...q));
  return [e.x * DEG, e.y * DEG, e.z * DEG];
};
const quatOf = (deg: Vec3): SceneObject['rotation'] => new Quaternion().setFromEuler(new Euler(deg[0] / DEG, deg[1] / DEG, deg[2] / DEG)).toArray();

export function ObjectPanel({ store }: { store: EditorStore }) {
  const id = store.selected.value;
  const state = store.scene.value;
  const object = id ? state.objects[id] : undefined;
  if (!id || !object)
    return (
      <EmptyState icon="grid" compact>
        {t('object.none')}
      </EmptyState>
    );
  const set = (change: Partial<SceneObject>, key: string) => store.update((s) => ({ ...s, objects: { ...s.objects, [id]: { ...object, ...change } } }), `${id}:${key}`);
  const materials = materialsUnder(state, id);
  const material = store.material.value && materials.includes(store.material.value) ? store.material.value : materials[0];
  const dropToFloor = () => {
    const o = store.models.object(id);
    const box = o && store.models.bounds(o);
    if (box) set({ translation: [object.translation[0], object.translation[1] - box.min.y, object.translation[2]] }, 'floor');
  };
  return (
    <div class="space-y-8">
      <Group title={object.name}>
        <Row below={<Vec3Field label={t('object.position')} unit="m" value={object.translation} onChange={(v) => set({ translation: v }, 'position')} step={0.01} />} />
        <Row below={<Vec3Field label={t('object.rotation')} unit="°" value={eulerOf(object.rotation)} onChange={(v) => set({ rotation: quatOf(v) }, 'rotation')} step={1} digits={1} />} />
        <Row below={<Vec3Field label={t('object.scale')} value={object.scale} onChange={(v) => set({ scale: v }, 'scale')} step={0.01} />} />
        <Row
          below={
            <div class="flex flex-wrap gap-2">
              <Button variant="outline" onClick={dropToFloor}>
                <Icon name="arrow-down" />
                {t('object.floor')}
              </Button>
              <Button variant="danger" onClick={() => store.remove(id)}>
                <Icon name="trash" />
                {t('object.delete')}
              </Button>
            </div>
          }
        />
      </Group>
      {material && (
        <Group title={t('material.title')}>
          {materials.length > 1 && (
            <Row
              label={t('material.which')}
              control={
                <Select compact aria-label={t('material.which')} value={material} onChange={(e) => (store.material.value = e.currentTarget.value)}>
                  {materials.map((m) => (
                    <option key={m} value={m}>
                      {state.materials[m]?.name ?? m}
                    </option>
                  ))}
                </Select>
              }
            />
          )}
          <MaterialPanel store={store} id={material} />
        </Group>
      )}
    </div>
  );
}
