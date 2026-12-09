// The code editor (CodeMirror), whose code loads the first time a text is shown in it
import { lazyComponent } from '../lazy';
import { BoneLines, Placeholder, cx } from '../ui';
import type { CodeEditorProps } from './CodeEditor';

export type { CodeEditorControl } from './CodeEditor';

/** Lines of code in the editor's frame while the editor's code loads */
function CodePlaceholder({ class: cls }: CodeEditorProps) {
  return (
    <Placeholder class={cx('overflow-clip rounded-xl border border-line bg-sunken', cls)}>
      <BoneLines class="py-2 pr-4 pl-12" widths={['42%', '64%', '58%', '30%', '72%', '50%']} />
    </Placeholder>
  );
}

export const CodeEditor = lazyComponent(() => import('./CodeEditor').then((m) => m.CodeEditor), { placeholder: CodePlaceholder });
