// The picture that follows the camera, on WebGL2 (live.ts is WebGPU's). A frame whose scene or camera is not the
// frame before's takes its samples of a smaller picture, as many as its time allows, and is joined at the picture's
// own size to the frames before, each pixel with what its surface had there (GlRenderer.carry), the noise filtered out. Once nothing changes, the picture is begun at its own size and every
// frame adds samples to it: the filter fades as they add up, and the picture ends as the samples' own mean.
// It is called as the WebGPU one is (live.ts Live: a frame per scene and camera, finished() for a still of so many
// samples), so what shows the picture chooses a renderer and nothing else. What differs is said here: leftOut(), a
// scene too large for the device (TooLarge: draw it another way), and a lost context, which comes back by itself.
import { GpuLost } from '../gpu-lost.ts';
import type { Live } from '../live.ts';
import { FEATURE_AIMS, FEATURE_CAUSTIC_LAMPS, FEATURE_CAUSTICS, FEATURE_DISPERSION, type PreparedScene } from '../prepare.ts';
import { makeReady } from '../preparing.ts';
import type { Scene } from '../scene.ts';
import { RR_START, SEED, type Picture } from '../shot.ts';
import type { GlLook, GlRenderer } from './renderer.ts';
import { missing } from './scene.ts';

export interface GlLive extends Live {
  /**
   * What of the scene drawn last this renderer leaves out: 'caustics', the light that mirrors and clear things throw
   * (a lighter shadow stands in for what clear things let through); 'dispersion', the colours glass bends apart
   */
  leftOut(): ('caustics' | 'dispersion')[];
  /** What the last frames were drawn as: the pixels of the picture one pixel of a moving frame stands for, and the samples a frame takes */
  state(): { step: number; each: number };
}

/** How long a lost context is waited for, in ms: then a frame ends with GpuLost, and its caller makes the renderer anew */
const LOST_MS = 10_000;

/**
 * The size of the picture for a canvas shown so many CSS pixels wide and high, on a screen with `ratio` pixels to a
 * CSS pixel: the screen's own pixels, or fewer in the same shape where those are more than `most`
 */
export function pictureSize(width: number, height: number, ratio: number, most: number): { width: number; height: number } {
  const scale = Math.min(ratio, Math.sqrt(most / (width * height)));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** The time a frame may take, in ms: 30 frames a second */
export const FRAME_MS = 33;
/** The pixels of the picture, each way, that one pixel of a frame that moves stands for: from the first to the last, as the scene is heavier */
export const MOVING_STEPS = [2, 3, 4];
/** The most samples a frame takes */
const MOST = 16;

/**
 * A live picture of that size on the renderer's canvas (picture.samples is not read: a frame takes the samples its
 * time allows). bands: the draws a frame's samples are cut into (GlRenderer.add). A frame of a scene the device
 * cannot hold ends with TooLarge. While the context is lost a frame gives 0 after a wait, and the picture starts
 * over when the browser gives the context back; after LOST_MS without it the frame ends with GpuLost.
 */
export function live(renderer: GlRenderer, picture: Picture, look: GlLook, moving: { target: number; steps: number[]; bands?: number } = { target: FRAME_MS, steps: MOVING_STEPS }): GlLive {
  const { width, height } = picture;
  renderer.room(width, height);
  const options = { width, height, maxBounces: picture.bounces, rrStart: RR_START, seed: SEED, frame: 0, clear: true };
  let of: { scene: Scene; camera: string } | undefined;
  // The scene made ready (prepare.ts), and the one it was made of
  let held: { scene: Scene; prepared: PreparedScene } | undefined;
  let lostAt: number | undefined;
  /** The scene as the renderer draws it: one that differs from the last by its things' places, its lights or its materials is written over that */
  const ready = async (scene: Scene): Promise<PreparedScene> => {
    if (held?.scene === scene) return held.prepared;
    const made = await makeReady(scene, held && { scene: held.scene, tables: { bytes: held.prepared.tables.byteLength, head: held.prepared.head } });
    if ('triangles' in made) {
      held = { scene, prepared: made };
    } else {
      if (!held) throw new Error('A scene was made ready in part, and the rest is not held');
      renderer.moved(held.prepared, made);
      held = { scene, prepared: held.prepared };
    }
    return held.prepared;
  };
  // The frames seen otherwise than the one before, so far (each has random numbers of its own), and those since
  let moves = 0;
  let stood = 0;
  // Which of the steps the frames that move are drawn at, and the samples a frame takes: moving, and standing
  let at = 0;
  let each = { moving: 1, standing: 1 };
  /** The samples for the next frame, from what this one's took: as many as the time allows */
  const fitted = (count: number, took: number): number => Math.max(1, Math.min(MOST, Math.floor((count * moving.target * 0.8) / Math.max(took, 0.1))));

  return {
    async frame(shown, camera) {
      if (renderer.lost) {
        lostAt ??= performance.now();
        if (performance.now() - lostAt > LOST_MS) throw new GpuLost('The WebGL context was lost and did not come back');
        await new Promise((resolve) => setTimeout(resolve, 100));
        of = undefined;
        return 0;
      }
      lostAt = undefined;
      const scene = await ready(shown);
      const through = JSON.stringify(camera);
      const moved = of?.scene !== shown || of.camera !== through;
      of = { scene: shown, camera: through };
      stood = moved ? 0 : stood + 1;
      const began = performance.now();
      if (moved) {
        moves++;
        const step = moving.steps[at] ?? 1;
        renderer.begin(scene, camera, { ...options, width: Math.ceil(width / step), height: Math.ceil(height / step), frame: moves });
        renderer.add(each.moving, moving.bands);
        renderer.carry(width, height);
        renderer.show(look);
        await renderer.done();
        const took = performance.now() - began;
        // (the first frame's time is the shaders' building)
        if (moves === 1) return 0;
        // Larger pixels where one sample takes longer than a frame may, smaller ones where those would be in time
        const finer = moving.steps[at - 1];
        if (each.moving === 1 && took > 1.15 * moving.target && at + 1 < moving.steps.length) at++;
        else if (finer !== undefined && (took / each.moving) * (step / finer) ** 2 < 0.6 * moving.target) [at, each.moving] = [at - 1, 1];
        else each.moving = fitted(each.moving, took);
        return 0;
      }
      if (stood === 1) renderer.begin(scene, camera, options);
      renderer.add(each.standing, moving.bands);
      renderer.show(look);
      await renderer.done();
      each.standing = fitted(each.standing, performance.now() - began);
      return renderer.samples;
    },
    close: () => renderer.close(),
    leftOut() {
      const lacks = held ? missing(held.prepared) : 0;
      return [...(lacks & (FEATURE_CAUSTICS | FEATURE_CAUSTIC_LAMPS | FEATURE_AIMS) ? (['caustics'] as const) : []), ...(lacks & FEATURE_DISPERSION ? (['dispersion'] as const) : [])];
    },
    state: () => ({ step: moving.steps[at] ?? 1, each: each.moving })
  };
}
