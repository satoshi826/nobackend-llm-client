// The selected object: where it is, how it is turned and sized, and what it holds: a light, a camera, morphs, a skeleton
import { Euler, Quaternion } from 'three';
import { ColorField, NumberField, PropRow, Section, Vec3Field } from '../../../../../components/ui/dense';
import { Switch } from '../../../../../components/settings/settings-ui';
import { formatList, formatNumber } from '../../../../../lib/i18n';
import { hexOf, linearOf } from '../../../../../lib/scene/color';
import { easesOf, focalLength, reachable, type LensValues, type LightValues, type SceneObject, type SceneState, type Vec3 } from '../../../../../lib/scene/model';
import type { Editor } from '../../../core/editor';
import { EASE_NAMES, OBJECT_PATH_NAMES } from '../../../labels';
import { t } from '../../../texts';
import { ICONS } from '../../../icons';
import { CommandButton, Empty, ModeMark } from '../../../workspace/parts';
import { OtherSection, ShownRow } from './facts';

const DEG = 180 / Math.PI;
const eulerOf = (q: SceneObject['rotation']): Vec3 => {
  const e = new Euler().setFromQuaternion(new Quaternion(...q));
  return [e.x * DEG, e.y * DEG, e.z * DEG];
};
const quatOf = (deg: Vec3): SceneObject['rotation'] => new Quaternion().setFromEuler(new Euler(deg[0] / DEG, deg[1] / DEG, deg[2] / DEG)).toArray();
// Rounded first, so that a tiny negative angle is 0°, not -0°
const two = (v: number) => formatNumber(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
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
  const { light, lens, geometry } = object;
  return (
    <>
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
        <PropRow label={t('object.visible')} field="object.visible">
          <Switch label={t('object.visible')} checked={object.visible} onChange={(on) => set({ visible: on }, 'visible')} />
        </PropRow>
        <div class="flex flex-wrap gap-1.5 pt-1.5">
          <CommandButton editor={editor} id="object.floor" />
          <CommandButton editor={editor} id="object.delete" variant="danger" />
        </div>
      </Section>
      {light && <LightRows key={`${id}:light`} light={light} onChange={(change, key) => set({ light: { ...light, ...change } }, `light.${key}`)} />}
      {lens && <LensRows key={`${id}:lens`} lens={lens} onChange={(next, key) => set({ lens: next }, `lens.${key}`)} />}
      {object.weights.length > 0 && (
        <Section key={`${id}:morph`} title={t('morph')} defaultOpen={object.weights.some((w) => w !== 0)}>
          {object.weights.map((w, i) => (
            <PropRow key={i} label={object.morphs[i] ?? String(i)} mark={i === 0 ? <ModeMark editor={editor} target={{ object: id, path: 'weights' }} /> : undefined}>
              <NumberField label={object.morphs[i] ?? String(i)} value={w} min={Math.min(0, w)} max={Math.max(1, w)} format={two} onChange={(v) => set({ weights: object.weights.map((x, k) => (k === i ? v : x)) }, `weight.${i}`)} />
            </PropRow>
          ))}
        </Section>
      )}
      <SkinRows key={`${id}:skin`} state={store.scene.value} id={id} />
      {geometry && (
        <Section key={`${id}:mesh`} title={t('mesh')} defaultOpen={geometry.instances > 0}>
          {geometry.name !== '' && <ShownRow label={t('mesh.name')} value={geometry.name} />}
          <ShownRow label={t('mesh.vertices')} value={formatNumber(geometry.vertices)} />
          <ShownRow label={t('mesh.triangles')} value={formatNumber(geometry.triangles)} />
          {(geometry.lines || geometry.points) && <ShownRow label={t('mesh.kinds')} value={formatList([...(geometry.lines ? [t('mesh.lines')] : []), ...(geometry.points ? [t('mesh.points')] : [])])} />}
          <ShownRow label={t('mesh.uvSets')} value={formatNumber(geometry.uvSets)} />
          <ShownRow label={t('mesh.colors')} value={t(geometry.colors ? 'value.yes' : 'value.none')} />
          {geometry.instances > 0 && <ShownRow label={t('mesh.instances')} value={formatNumber(geometry.instances)} />}
        </Section>
      )}
      <TrackRows key={`${id}:tracks`} state={store.scene.value} id={id} />
      <OtherSection key={`${id}:other`} facts={object.facts} />
    </>
  );
}

function LightRows({ light, onChange }: { light: LightValues; onChange: (change: Partial<LightValues>, key: string) => void }) {
  return (
    <Section title={t('panel.light')}>
      <ShownRow label={t('light.kind')} value={t(`light.${light.kind}`)} />
      <PropRow label={t('light.color')}>
        <ColorField label={t('light.color')} value={hexOf(light.color)} onChange={(hex) => onChange({ color: linearOf(hex) }, 'color')} />
      </PropRow>
      <PropRow label={t('light.intensity')}>
        <NumberField label={t('light.intensity')} value={light.intensity} min={0} step={0.1} digits={2} unit={light.kind === 'directional' ? 'lx' : 'cd'} onChange={(v) => onChange({ intensity: v }, 'intensity')} />
      </PropRow>
      {(light.kind !== 'directional' || light.range > 0) && (
        <PropRow label={t('light.range')}>
          <NumberField label={t('light.range')} value={light.range} min={0} step={0.05} unit={light.range > 0 ? 'm' : undefined} format={(v) => (v > 0 ? formatNumber(v, { maximumFractionDigits: 2 }) : t('value.endless'))} onChange={(v) => onChange({ range: v }, 'range')} />
        </PropRow>
      )}
      {light.kind === 'spot' && (
        <>
          <PropRow label={t('light.innerCone')}>
            <NumberField label={t('light.innerCone')} value={light.innerCone} min={0} max={90} format={degrees} onChange={(v) => onChange({ innerCone: Math.min(v, light.outerCone) }, 'innerCone')} />
          </PropRow>
          <PropRow label={t('light.outerCone')}>
            <NumberField label={t('light.outerCone')} value={light.outerCone} min={0.1} max={90} format={degrees} onChange={(v) => onChange({ outerCone: v, innerCone: Math.min(v, light.innerCone) }, 'outerCone')} />
          </PropRow>
        </>
      )}
    </Section>
  );
}

function LensRows({ lens, onChange }: { lens: LensValues; onChange: (lens: LensValues, key: string) => void }) {
  const wide = lens.kind === 'orthographic' ? lens : null;
  return (
    <Section title={t('panel.camera')}>
      <ShownRow label={t('light.kind')} value={t(`lens.${lens.kind}`)} />
      {lens.kind === 'perspective' && (
        <PropRow label={t('camera.focalLength')} help={t('camera.focalLengthHelp')}>
          <NumberField label={t('camera.focalLength')} value={focalLength(lens.fovY)} min={8} max={400} step={0.5} unit="mm" format={(v) => formatNumber(Math.round(v))} onChange={(mm) => onChange({ ...lens, fovY: (2 * Math.atan(12 / mm) * 180) / Math.PI }, 'fovY')} />
        </PropRow>
      )}
      {wide && (
        <>
          <PropRow label={t('lens.width')}>
            <NumberField label={t('lens.width')} value={wide.halfWidth * 2} min={0.001} step={0.01} unit="m" onChange={(v) => onChange({ ...wide, halfWidth: v / 2 }, 'halfWidth')} />
          </PropRow>
          <PropRow label={t('lens.height')}>
            <NumberField label={t('lens.height')} value={wide.halfHeight * 2} min={0.001} step={0.01} unit="m" onChange={(v) => onChange({ ...wide, halfHeight: v / 2 }, 'halfHeight')} />
          </PropRow>
        </>
      )}
      <PropRow label={t('lens.near')}>
        <NumberField label={t('lens.near')} value={lens.near} min={wide ? 0 : 0.001} step={0.005} unit="m" onChange={(v) => onChange({ ...lens, near: v }, 'near')} />
      </PropRow>
      <PropRow label={t('lens.far')}>
        <NumberField label={t('lens.far')} value={lens.far} min={0} step={0.1} unit={lens.far > 0 ? 'm' : undefined} format={(v) => (v > 0 ? formatNumber(v, { maximumFractionDigits: 2 }) : t('value.endless'))} onChange={(v) => onChange({ ...lens, far: v }, 'far')} />
      </PropRow>
    </Section>
  );
}

/** What moves the object's mesh, and the meshes it moves as a bone */
function SkinRows({ state, id }: { state: SceneState; id: string }) {
  const skin = state.objects[id]?.skin;
  const moves = reachable(state).flatMap((x) => (state.objects[x]?.skin?.joints.includes(id) ? [state.objects[x].name] : []));
  if (!skin && moves.length === 0) return null;
  return (
    <Section title={t('skin')}>
      {skin && skin.name !== '' && <ShownRow label={t('skin.name')} value={skin.name} />}
      {skin && <ShownRow label={t('skin.joints')} value={formatList(skin.joints.map((j) => state.objects[j]?.name ?? j))} />}
      {moves.length > 0 && <ShownRow label={t('skin.moves')} value={formatList(moves)} />}
    </Section>
  );
}

/** What of the object the clips move, and how each goes between its keys */
function TrackRows({ state, id }: { state: SceneState; id: string }) {
  const tracks = state.animation.clips.flatMap((clip) => clip.tracks.flatMap((track) => ('object' in track.target && track.target.object === id ? [{ clip: clip.name, path: track.target.path, track }] : [])));
  if (tracks.length === 0) return null;
  return (
    <Section title={t('mode.animation')}>
      {tracks.map(({ clip, path, track }, i) => (
        <ShownRow key={i} label={t(OBJECT_PATH_NAMES[path])} value={t('anim.track', { clip, easing: formatList(easesOf(track).map((e) => t(EASE_NAMES[e]))), n: formatNumber(track.keys.length) })} />
      ))}
    </Section>
  );
}
