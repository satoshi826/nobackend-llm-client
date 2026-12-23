// The scene editor (not part of the app yet: its dev page is scripts/scene-editor/). The host gives it what draws the
// final picture, may give it another preview drawer, and may hold its store to put a scene in and read edits back.
export { SceneEditor, type SceneEditorProps } from './SceneEditor';
export type { SceneVideo } from './core/editor';
export { EditorStore } from './store';
export { NoRenderer, type FinalRenderer, type RenderInput, type RenderProgress } from './render';
export type { PreviewDrawer, PreviewFrame } from './viewport/drawer';
