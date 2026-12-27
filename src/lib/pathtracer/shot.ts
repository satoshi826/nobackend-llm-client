// The shot: what a user of the renderer does around it for a picture. The samples are taken in steps until the
// picture has them all or its time is over; the picture is handed on as it gathers where the caller shows it; the
// noise is taken out at the end where the caller has a denoiser; a device that is lost ends the shot with an error.
import { aliveOn, GpuLost } from './gpu-lost.ts';
import type { Renderer } from './gpu/renderer.ts';
import type { Camera, RenderOptions, Scene } from './scene.ts';

/** A picture: its size in pixels, the samples each pixel gets, and the most surfaces a path scatters at */
export interface Picture {
  width: number;
  height: number;
  samples: number;
  bounces: number;
}

export interface ShotHooks {
  /**
   * The time the shot has: its samples end when its share is over, short of the picture's. `until`: the end of the
   * time by `clock`, whose now() gives ms and whose after() runs a function some ms later; `shots`: the shots still to
   * draw, among which what is left once the first sample is there is shared evenly (a scene's first sample makes it
   * ready and builds the shaders). Without a first sample by `until` the shot fails.
   */
  time?: { clock: { now(): number; after(ms: number, fn: () => void): unknown }; until: number; shots: number };
  /** Called with the picture as it gathers, at most every SHOW_EVERY ms (a step is then about that long) */
  shown?: (gathered: Shot) => void;
  /** Once aborted, the shot ends with the samples it has */
  signal?: AbortSignal;
  /**
   * Takes the noise out of the picture the shot ends with (its time is not counted in the shot's). Where that fails
   * (the denoiser, or the guides made for it), the picture stays as it was gathered, and the shot says why
   * (Shot.denoiseFailed)
   */
  denoise?: Denoise;
}

/**
 * What takes the noise out of a picture: given the picture and, for each pixel, the colour and the normal of the
 * first surface (r, g, b, 1 each, as the pixels are), the picture without it
 */
export type Denoise = (noisy: { width: number; height: number; pixels: Float32Array; albedo: Float32Array; normal: Float32Array }) => Promise<Float32Array>;

/** The picture: r, g, b, 1 for each pixel in linear light, rows from the top; the samples each pixel has, of how many */
export interface Shot {
  pixels: Float32Array;
  samples: number;
  of: number;
  /** Why the noise is still in the picture, where taking it out was asked for and failed */
  denoiseFailed?: string;
}

/** What a shot uses of a renderer */
type Tracing = Pick<Renderer, 'render' | 'read' | 'guides'> & { device: Pick<GPUDevice, 'lost'> };

/** The picture is handed on at most this often, in ms: each time it is read back from the GPU */
export const SHOW_EVERY = 250;
/** The bounce from which a path may end at random, and the seed, of every shot */
export const RR_START = 3;
export const SEED = 1;

export async function renderShot(renderer: Tracing, scene: Scene, camera: Camera, picture: Picture, { time, shown, signal, denoise }: ShotHooks = {}): Promise<Shot> {
  const alive = aliveOn(renderer.device);
  const clock = time?.clock ?? Date;
  const late = new Promise<never>((_, reject) => {
    time?.clock.after(Math.max(0, time.until - clock.now()), () => reject(new Error("The shot's time allowed it no sample")));
  });
  late.catch(() => {});
  const options: RenderOptions = { width: picture.width, height: picture.height, samples: 0, maxBounces: picture.bounces, rrStart: RR_START, seed: SEED, frame: 0 };
  const of = Math.max(1, Math.round(picture.samples));
  const read = async (samples: number): Promise<Shot> => ({ pixels: await alive(renderer.read()), samples, of });

  let samples = 0;
  let end = time ? time.until : Infinity;
  let lastShown = clock.now();
  // Step by step, each as many samples as the last step's pace says fit the time left and the time until the picture
  // is next handed on, at most as many again. The first step's time is not a pace: one more sample follows it.
  for (let next = 1; next > samples; ) {
    const from = clock.now();
    const step = alive(renderer.render(scene, camera, { ...options, samples: next }));
    // One given up on ends on its own, when the device goes
    step.catch(() => {});
    await Promise.race([step, ...(samples ? [] : [late])]);
    const now = clock.now();
    if (time && !samples) end = now + (time.until - now) / time.shots;
    const pace = Math.max(now - from, 1) / (next - samples);
    const fit = samples ? Math.floor(Math.max(0, end - now) / pace) : end > now ? 1 : 0;
    const untilShown = shown ? Math.max(1, Math.floor(SHOW_EVERY / pace)) : Infinity;
    samples = next;
    next = signal?.aborted ? samples : Math.min(of, samples + Math.min(fit, untilShown, samples));
    if (shown && next > samples) {
      if (now - lastShown >= SHOW_EVERY) {
        shown(await read(samples));
        lastShown = clock.now();
      }
      // The page draws and takes a press between steps
      await new Promise((resolve) => (typeof requestAnimationFrame === 'undefined' ? setTimeout(resolve) : requestAnimationFrame(resolve)));
    }
  }
  const shot = await read(samples);
  if (!denoise) return shot;
  try {
    // (a copy goes in: a denoiser may write into what it is given)
    return { ...shot, pixels: await alive(renderer.guides(scene, camera, options).then((guides) => denoise({ width: picture.width, height: picture.height, pixels: shot.pixels.slice(), ...guides }))) };
  } catch (e) {
    if (e instanceof GpuLost) throw e;
    return { ...shot, denoiseFailed: e instanceof Error ? e.message : String(e) };
  }
}
