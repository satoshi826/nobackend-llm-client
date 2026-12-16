// The scene editor (not part of the app yet: its dev page is scripts/scene-editor/). The host gives it what draws the
// final picture, and may give it another preview drawer.
export { SceneEditor, type SceneEditorProps } from './SceneEditor';
export { NoRenderer, type FinalRenderer, type RenderInput, type RenderProgress } from './render';
export type { PreviewDrawer, PreviewFrame } from './viewport/drawer';
