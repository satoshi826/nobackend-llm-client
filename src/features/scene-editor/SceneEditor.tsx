// The scene editor: the workspace over the editor's core, with the command search, the render and the choices of a video
// as layers over it. The host gives it what draws the final picture and makes videos, where saved scenes go, and may
// give it the store, to put a scene in it and read the user's edits back.
import { useMemo } from 'preact/hooks';
import { Editor, type EditorHost } from './core/editor';
import { EXTENSIONS } from './extensions';
import type { FinalRenderer } from './render';
import { download, RenderView } from './RenderView';
import { EditorStore } from './store';
import { VideoDialog } from './VideoDialog';
import type { PreviewDrawer } from './viewport/drawer';
import { WebglDrawer } from './viewport/webgl-drawer';
import { CommandSearch } from './workspace/CommandSearch';
import { Workspace } from './workspace/Workspace';

export interface SceneEditorProps {
  /** What draws the final picture; without one there is no Render */
  renderer?: FinalRenderer;
  /** What draws the preview (three.js's WebGL renderer without one) */
  makeDrawer?: () => PreviewDrawer;
  /** Where a saved scene goes (a download without it) */
  onSave?: (file: Blob, name: string) => void;
  /** The scene and its undo, held by the host (a new one without it) */
  store?: EditorStore;
  /** What makes videos of the scene; without it there is no Export video */
  video?: EditorHost['video'];
  /** The chat beside it, if there is one */
  chat?: EditorHost['chat'];
}

export function SceneEditor({ renderer, makeDrawer = () => new WebglDrawer(), onSave = download, store, video, chat }: SceneEditorProps) {
  // oxlint-disable-next-line react/exhaustive-deps -- made once: another store or renderer is another editor
  const editor = useMemo(() => new Editor(store ?? new EditorStore(), EXTENSIONS, { renderer, onSave, video, chat }), []);
  return (
    <>
      <Workspace editor={editor} makeDrawer={makeDrawer} />
      {editor.searching.value && <CommandSearch editor={editor} />}
      {editor.rendering.value && renderer && <RenderView store={editor.store} renderer={renderer} onClose={() => (editor.rendering.value = false)} />}
      {editor.filming.value && video && <VideoDialog editor={editor} video={video} onClose={() => (editor.filming.value = false)} />}
    </>
  );
}
