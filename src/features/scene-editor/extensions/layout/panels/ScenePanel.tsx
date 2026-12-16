// The scene's objects as a tree, or, with none yet, what adds the first
import type { Editor } from '../../../core/editor';
import { ICONS } from '../../../icons';
import { t } from '../../../texts';
import { CommandButton, Empty } from '../../../workspace/parts';
import { Outliner } from './Outliner';

export function ScenePanel({ editor }: { editor: Editor }) {
  if (editor.store.scene.value.roots.length === 0)
    return (
      <Empty icon={ICONS.scene} actions={<CommandButton editor={editor} id="add.sphere" />}>
        {t('outliner.empty')}
      </Empty>
    );
  return (
    <div class="p-1.5">
      <Outliner store={editor.store} />
    </div>
  );
}
