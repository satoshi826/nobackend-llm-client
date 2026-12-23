// How a quick (rasterized) picture of a scene is lit and finished: the scene editor's preview and the shell's render
// both draw by this, so the two cannot drift apart. Plain values only (no three.js): each drawer applies them to its
// own renderer.
import { exposureOf, sunDirection, type SceneState, type ToneMapping, type Vec3 } from './model';

export interface PreviewLook {
  toneMapping: ToneMapping;
  /** Multiplies the light before tone mapping (2 ** the scene's exposure, in stops: exposureOf) */
  exposure: number;
  /** Multiplies the environment's picture (the procedural sky has its intensity in its picture) */
  environmentIntensity: number;
  /** Radians around +Y */
  environmentRotation: number;
  /** A plain colour (linear), or the environment's picture */
  background: { color: Vec3 } | { environment: true };
  /** The sun as a directional light, shining from `direction` (towards the sun, unit) */
  sun: { color: Vec3; intensity: number; direction: Vec3 } | null;
}

/** The look of `state`'s settings */
export function previewLook(state: Pick<SceneState, 'render' | 'background' | 'environment' | 'sun'>): PreviewLook {
  const { render, background, environment, sun } = state;
  const image = environment.type === 'image';
  return {
    toneMapping: render.toneMapping,
    exposure: 2 ** exposureOf(state),
    environmentIntensity: image ? environment.intensity : 1,
    environmentRotation: image ? (environment.rotation * Math.PI) / 180 : 0,
    background: background.type === 'color' ? { color: background.color } : { environment: true },
    // An HDR picture brings its own sun
    sun: sun.on && !image ? { color: sun.color, intensity: sun.intensity, direction: sunDirection(sun) } : null
  };
}
