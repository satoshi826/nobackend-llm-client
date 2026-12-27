// What draws the preview: the one part of the editor that knows how the scene is drawn. It draws the scene's
// objects as the camera sees them, lit by the state's environment and sun, into a canvas of its own; it takes no
// input and keeps no state of the editor's. Everything the user does in the view (turning the camera, picking,
// the gizmo, the grid) is the overlay's (overlay.ts), on a canvas over this one, so another drawer (the path
// tracer in real time, a deferred renderer) takes this one's place without a change anywhere else.
import type { Object3D, PerspectiveCamera } from 'three';
import type { SceneState } from '../../../lib/scene/model';
import type { Look } from '../three/environment';

export interface PreviewFrame {
  /** The scene's objects (Models.drawn), world matrices up to date */
  models: Object3D;
  /** Another once anything of them changed (Models.version) */
  version: number;
  state: SceneState;
  /** The environment without the sun (null while its picture is not loaded) */
  look: Look | null;
  /** The view's camera: the state's camera, with the field of view widened to the whole canvas */
  camera: PerspectiveCamera;
}

export interface PreviewDrawer {
  readonly canvas: HTMLCanvasElement;
  setSize(width: number, height: number, pixelRatio: number): void;
  draw(frame: PreviewFrame): void;
  dispose(): void;
}
