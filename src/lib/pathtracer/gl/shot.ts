// The shot on WebGL2 (../shot.ts is WebGPU's): a still of a scene, its samples taken in steps until the picture has
// them all or its time is over. What differs: the renderer's own filter takes the noise out (the live picture's,
// which needs a few samples to tell an edge from noise), so a picture whose time allows too few samples is not made
// (TooSlow: the caller draws it another way, as with TooLarge), and the shot names what the renderer leaves out of
// the scene.
import { GpuLost } from '../gpu-lost.ts';
import type { PreparedScene } from '../prepare.ts';
import { makeReady } from '../preparing.ts';
import type { Camera, Scene } from '../scene.ts';
import { RR_START, SEED, SHOW_EVERY, type Picture, type Shot, type ShotHooks } from '../shot.ts';
import { mostAt, type GlRenderer } from './renderer.ts';
import { leftOut, type LeftOut } from './scene.ts';

/** The samples a pixel needs, in the mean, for the filter to leave a picture worth looking at */
export const LEAST = 8;
/** A step's samples take about this long at most, in ms: the time is looked at between steps */
const STEP_MS = 500;

/** The time the shot has allows fewer than LEAST samples; always: whatever its time and size, as the browser draws without a GPU */
export class TooSlow extends Error {
  // (it is told by its name where the class is not at hand: sandbox/view-3d.js)
  override name = 'TooSlow';
  readonly always: boolean;
  constructor(message: string, always = false) {
    super(message);
    this.always = always;
  }
}

/** The scenes made ready, each once for all its shots */
const made = new WeakMap<Scene, PreparedScene>();
async function ready(scene: Scene): Promise<PreparedScene> {
  const held = made.get(scene);
  if (held) return held;
  const prepared = await makeReady(scene);
  if (!('triangles' in prepared)) throw new Error('The scene was made ready in part only');
  made.set(scene, prepared);
  return prepared;
}

/**
 * The picture of a scene through a camera: the samples each pixel has in the mean (a pixel whose paths are short
 * has more than one whose paths are long), of how many, and what the renderer leaves out of the scene. Ends with
 * TooLarge for a scene or a picture the device cannot hold, with TooSlow where its time (hooks.time, as ../shot.ts
 * has it) allows too few samples, and with GpuLost where the context is lost. exposure: how many times the picture's
 * light counts where it is shown (GlOptions.most is set by it).
 */
export async function renderShot(renderer: GlRenderer, scene: Scene, camera: Camera, picture: Picture, { time, shown, signal, exposure = 1 }: Omit<ShotHooks, 'denoise'> & { exposure?: number } = {}): Promise<Shot & { leftOut: LeftOut[] }> {
  // Told before anything is built: such a browser would spend the shot's whole time to find out
  if (renderer.software) throw new TooSlow('this browser draws WebGL2 without a GPU', true);
  const clock = time?.clock ?? performance;
  const prepared = await ready(scene);
  const of = Math.max(1, Math.round(picture.samples));
  const least = Math.min(LEAST, of);
  const read = (): Shot => ({ pixels: renderer.read(true), samples: Math.min(of, Math.max(1, Math.floor(renderer.samples))), of });
  renderer.begin(prepared, camera, { width: picture.width, height: picture.height, maxBounces: picture.bounces, rrStart: RR_START, seed: SEED, frame: 0, clear: true, most: mostAt(exposure) });

  let end = time ? time.until : Infinity;
  let lastShown = clock.now();
  // Step by step, each as many samples as the last step's pace says fit its time. The first step's time is not a
  // pace: it builds the shaders
  for (let step = 1, first = true; ; first = false) {
    const [from, before] = [clock.now(), renderer.samples];
    renderer.add(step);
    await renderer.done();
    if (renderer.lost) throw new GpuLost('The GPU was lost: the WebGL context went while the picture was drawn');
    const now = clock.now();
    const samples = renderer.samples;
    if (time && first) end = now + (time.until - now) / time.shots;
    if (samples >= of || signal?.aborted) break;
    const pace = Math.max(now - from, 1) / Math.max(samples - before, 0.1);
    const fit = Math.max(0, end - now) / pace;
    if ((!first || now >= end) && samples + fit < least) throw new TooSlow(`WebGL2 path tracing gives ${Math.floor(samples + fit)} of ${of} samples in the time`);
    if (fit < 1 && !first) break;
    step = first ? 1 : Math.max(1, Math.min(Math.ceil(of - samples), Math.floor(Math.min(fit, STEP_MS / pace))));
    if (shown) {
      if (now - lastShown >= SHOW_EVERY) {
        shown(read());
        lastShown = clock.now();
      }
      // The page draws and takes a press between steps
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  }
  return { ...read(), leftOut: leftOut(prepared) };
}
