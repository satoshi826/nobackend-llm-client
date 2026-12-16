// The scene's objects as a tree, in its own panel where the screen has no room for the tree beside the properties
import type { Editor } from '../../../core/editor';
import { Outliner } from './Outliner';

export function ScenePanel({ editor }: { editor: Editor }) {
  return (
    <div class="p-1.5">
      <Outliner store={editor.store} />
    </div>
  );
}
