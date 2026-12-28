// The final picture: what the editor hands a renderer, and what it gets back. The editor knows no renderer; the page
// that starts it passes one in (today the path tracer, scripts/scene-editor/pathtracer.ts), so the editor neither
// loads it nor depends on how it draws.
import type { Color, Object3D } from 'three';
import { lensRadius, type SceneState, type Vec3 } from '../../lib/scene/model';
import { previewLook } from '../../lib/scene/preview-look';
import type { Look } from './three/environment';

export interface RenderInput {
  /** The scene's objects (Models.root), world matrices up to date. Read when the render starts; later edits do not reach it */
  models: Object3D;
  /** The environment (the sun is not in it) */
  look: Look;
  /**
   * The sun, or null without one: towards it (unit), what arrives on a surface facing it (linear r, g, b), and the
   * angle its disc spans, in radians
   */
  sun: { direction: Vec3; irradiance: Vec3; angle: number } | null;
  /** What the camera sees behind the scene: a colour, or null for the environment */
  background: Color | null;
  camera: { position: Vec3; target: Vec3; fovY: number; lensRadius: number; focusDistance: number };
  width: number;
  height: number;
  samples: number;
  bounces: number;
  /** How many times the picture's light counts where it is shown first (the scene's exposure when the render starts) */
  exposure: number;
}

export interface RenderProgress {
  /** Samples every pixel has so far */
  samples: number;
  /** r, g, b, a for each pixel, linear light, rows from the top */
  pixels: Float32Array;
  /** Drawn the simpler way, where the browser allows no other: noise stays in it, and it has no caustics and no dispersion */
  simpler?: boolean;
}

export interface FinalRenderer {
  /**
   * Renders progressively: `progress` gets the picture now and then as it gathers, the last time when it is done or
   * stopped. Resolves once it has stopped. Throws NoRenderer where the browser cannot run it.
   */
  render(input: RenderInput, progress: (p: RenderProgress) => void, signal: AbortSignal): Promise<void>;
}

/** The renderer cannot run in this browser (no WebGPU, and no WebGL2 that could stand in) */
export class NoRenderer extends Error {}

/** The sun as a renderer takes it: the preview's light (preview-look.ts), with the size of its disc */
export function renderSun(state: Pick<SceneState, 'render' | 'background' | 'environment' | 'sun'>): RenderInput['sun'] {
  const { sun } = previewLook(state);
  return sun && { direction: sun.direction, irradiance: [sun.color[0] * sun.intensity, sun.color[1] * sun.intensity, sun.color[2] * sun.intensity], angle: (state.sun.angularDiameter * Math.PI) / 180 };
}

/** The camera as a renderer takes it */
export const renderCamera = (camera: SceneState['camera']): RenderInput['camera'] => ({
  position: camera.position,
  target: camera.target,
  fovY: camera.fovY,
  lensRadius: lensRadius(camera),
  focusDistance: camera.focusDistance
});
