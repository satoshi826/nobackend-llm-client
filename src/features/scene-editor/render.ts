// The final picture: what the editor hands a renderer, and what it gets back. The editor knows no renderer; the page
// that starts it passes one in (today the path tracer, scripts/scene-editor/pathtracer.ts), so the editor neither
// loads it nor depends on how it draws.
import type { Color, Object3D } from 'three';
import { lensRadius, type SceneState, type Vec3 } from '../../lib/scene/model';
import type { Look } from './three/environment';

export interface RenderInput {
  /** The scene's objects (Models.root), world matrices up to date. Read when the render starts; later edits do not reach it */
  models: Object3D;
  /** The environment, with the sun's disc in it */
  look: Look;
  /** What the camera sees behind the scene: a colour, or null for the environment */
  background: Color | null;
  camera: { position: Vec3; target: Vec3; fovY: number; lensRadius: number; focusDistance: number };
  width: number;
  height: number;
  samples: number;
  bounces: number;
}

export interface RenderProgress {
  /** Samples every pixel has so far */
  samples: number;
  /** r, g, b, a for each pixel, linear light, rows from the top */
  pixels: Float32Array;
}

export interface FinalRenderer {
  /**
   * Renders progressively: `progress` gets the picture now and then as it gathers, the last time when it is done or
   * stopped. Resolves once it has stopped. Throws NoRenderer where the browser cannot run it.
   */
  render(input: RenderInput, progress: (p: RenderProgress) => void, signal: AbortSignal): Promise<void>;
}

/** The renderer cannot run in this browser (no WebGPU) */
export class NoRenderer extends Error {}

/** The camera as a renderer takes it */
export const renderCamera = (camera: SceneState['camera']): RenderInput['camera'] => ({
  position: camera.position,
  target: camera.target,
  fovY: camera.fovY,
  lensRadius: lensRadius(camera),
  focusDistance: camera.focusDistance
});
