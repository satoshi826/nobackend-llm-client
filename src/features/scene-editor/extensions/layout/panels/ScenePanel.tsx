// The scene's objects as a tree, or, with none yet, what adds the first; then what else its file holds
import { Section } from '../../../../../components/ui/dense';
import { formatList, formatNumber } from '../../../../../lib/i18n';
import type { SceneState } from '../../../../../lib/scene/model';
import type { Editor } from '../../../core/editor';
import { ICONS } from '../../../icons';
import { t } from '../../../texts';
import { CommandButton, Empty } from '../../../workspace/parts';
import { FactList, OtherSection } from './facts';
import { Outliner } from './Outliner';

export function ScenePanel({ editor }: { editor: Editor }) {
  const scene = editor.store.scene.value;
  return (
    <>
      {scene.roots.length === 0 ? (
        <Empty icon={ICONS.scene} actions={<CommandButton editor={editor} id="add.sphere" />}>
          {t('outliner.empty')}
        </Empty>
      ) : (
        <div class="p-1.5">
          <Outliner store={editor.store} />
        </div>
      )}
      <FileSections key={scene.assets[0]} scene={scene} />
    </>
  );
}

function FileSections({ scene: { file, animation } }: { scene: SceneState }) {
  const moved = animation.clips.flatMap((c) =>
    c.others.map((o) => ({ name: [o.of, o.path].filter(Boolean).join(' · '), value: t('anim.track', { clip: c.name, interpolation: t(`anim.${o.interpolation}`), n: formatNumber(o.times.length) }) }))
  );
  if (file.scenes.length + file.unused.length + moved.length + file.facts.length === 0) return null;
  return (
    <div class="border-t border-line">
      {file.scenes.length > 0 && (
        <Section title={t('file.scenes')}>
          <FactList facts={file.scenes.map((s) => ({ name: s.name, value: formatList([...s.nodes]) }))} />
        </Section>
      )}
      {moved.length > 0 && (
        <Section title={t('file.animated')}>
          <FactList facts={moved} />
        </Section>
      )}
      {file.unused.length > 0 && (
        <Section title={t('file.unused')}>
          <FactList facts={file.unused.map((u) => ({ name: t(`file.${u.kind}`), value: u.name }))} />
        </Section>
      )}
      <OtherSection facts={file.facts} />
    </div>
  );
}
