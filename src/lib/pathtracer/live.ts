// The picture that follows the camera: a few samples of the scene as it is now, joined with what the frames before
// had of the same points (gpu/history.ts), the noise taken out, shown on the renderer's canvas. Nothing of a frame
// leaves the device, so a frame takes its samples, the denoiser and little more.
// A frame that moves is drawn with fewer pixels (MOVING_STEPS) and brought to the picture's size by the first
// surfaces' colours, which are the picture's own: the light on a surface changes slowly, its pattern does not.
// Once nothing changes, the frames are a shot's own render (shot.ts: its options, its guides), whose samples add up,
// and what the frames before left counts for less and less beside it: from STILL_AT samples on the picture is the
// shot's alone.
import { aliveOn } from './gpu-lost.ts';
import { History } from './gpu/history.ts';
import { CAUSTIC_PATHS } from './gpu/light.ts';
import type { Renderer } from './gpu/renderer.ts';
import { sameScene, type Camera, type RenderOptions, type Scene } from './scene.ts';
import { RR_START, SEED, type Picture } from './shot.ts';

/**
 * What takes the noise out of a picture on the device: each buffer r, g, b, 1 for each pixel as floats, the picture
 * in linear light with the first surfaces' colours and normals; what comes back is the denoiser's own and holds
 * until its next call. B is a buffer on the device.
 */
export type DenoiseOn<B = GPUBuffer> = (noisy: { width: number; height: number; light: B; albedo: B; normal: B }) => Promise<B>;

/**
 * How a picture's light is shown: how many times it counts, and whether it is tone mapped (Khronos PBR Neutral, or
 * with `tone` AgX or ACES filmic in its place, as three.js has them)
 */
export interface Look {
  exposure: number;
  neutral: boolean;
  tone?: 'agx' | 'aces';
}

export interface Live {
  /**
   * Draws the scene through the camera and shows it. With the scene and camera of the frame before, or others that
   * hold the same (so a scene is not to be changed in place: it would not be seen), the frame's samples are added to
   * those there are: what it gives is how many the picture shown has at its own size (none where it was drawn
   * smaller, or is still that of the frame before).
   */
  frame(scene: Scene, camera: Camera): Promise<number>;
  /** Lets go of what it holds on the device */
  close(): void;
}

/** What a live picture uses of a renderer: B is a buffer on the device, S what stands for a frame's surfaces */
interface Drawing<B, S> {
  render: Renderer['render'];
  guidesOn(...given: Parameters<Renderer['guidesOn']>): Promise<{ albedo: B; normal: B }>;
  guidesIn(...given: Parameters<Renderer['guidesIn']>): Promise<{ more(share: number): Promise<boolean>; guides(): { albedo: B; normal: B }; drop(): void }>;
  surfaces(...given: Parameters<Renderer['surfaces']>): Promise<S>;
  light(width: number, height: number): B;
  show(picture: B, width: number, height: number, look: Look): void;
}
/** A picture of a view at some size, as the kernels of gpu/history.ts take it: its light, its first surfaces, and what its light counts as */
interface Sized<B> {
  width: number;
  height: number;
  picture: B;
  albedo: B;
  normal: B;
  counted: B;
}
/** What joins a frame with the frames before (gpu/history.ts's, for a picture's size) */
interface Carrying<B, S> {
  /** The frame's light (the mean of so many samples) joined with the light so far: the picture to denoise */
  join(light: B, albedo: B, samples: number, seen: S | 'again' | 'still', most: number, share: number): B;
  /** The samples the light a join left counts as */
  counted(): B;
  /** This size's first colours and normals from a larger picture's (its own: not to be dropped) */
  shrink(width: number, height: number, albedo: B, normal: B): { albedo: B; normal: B };
  /** A picture of another size with its noise out, at this size: then the light so far, of a view with those surfaces */
  lift(from: Sized<B>, albedo: B, normal: B, most: number, plain?: boolean, surfaces?: S): B;
  destroy(): void;
}

/** The smaller pictures that the frames that move are drawn as, the largest first, each with what joins it */
interface Coarse<B, S> {
  sizes: { width: number; height: number; history: Carrying<B, S> }[];
  /**
   * Which of them the frames that stand are drawn as too: the picture's light stays that small for good, and what is
   * shown is lifted by the picture's own first surfaces, as a frame that moves is. Without it the frames that stand
   * are the picture's own size.
   */
  standing?: number;
  /**
   * With `standing`: the picture of that size that the frames that move are lifted to and shown as, over all of the
   * canvas (while it moves the picture has the pixels of its light as it stands; a frame's first surfaces at the
   * picture's own size cost as much as its light does)
   */
  shown?: { width: number; height: number; history: Carrying<B, S> };
  /** Which of them the frames that move start as (without it the first) */
  first?: number;
  /** The time a frame that moves may take, in ms: the size follows it. Without one the size they start as stays. */
  target?: number;
  /** The time now, in ms */
  now(): number;
}

/**
 * The pixels of the picture, each way, that one pixel of a frame that moves stands for: the first, and those a
 * scene too heavy for it goes on to
 */
export const MOVING_STEPS = [2, 3];
/** The most samples the frames before count as where the scene has changed: its light may be another at the same points */
export const CHANGING_MOST = 6;
/** The time a frame that moves may take, in ms: 30 frames a second */
export const FRAME_MS = 33;
/** The part of a frame's time that the samples of a frame that stands are given, and the passes they are asked for at a time */
const PART = 0.5;
const PASSES = 4;
/** The share of the pixels whose first surfaces are asked for at a time, in a frame that stands */
const SHARE = 1 / 16;
/**
 * Of the light's own paths the picture at its size has, the part a smaller frame that moves keeps; in haze all of
 * them: a beam there is drawn by them alone, a point a path
 */
const LIGHT_PART = 0.5;
/** The frames that move at one size before another is tried */
const SETTLED = 8;
/** How many times a frame's samples the first small frame takes: it has no frames before to be joined with */
export const STARTING = 4;
/**
 * The rays through a pixel the guides are the mean of while the picture moves. The edges of the picture lifted by
 * them are theirs, and with one ray a thin line is dots: two (four cost 12 to 14 ms a frame where a ray is slow). Through a lens the picture is not lifted by them
 * (Carrying.lift, plain) and the denoiser alone has them, which needs them less exact: one.
 */
const guideRays = (camera: Camera): number => ((camera.lensRadius ?? 0) > 0 ? 1 : 2);
/** The most samples the frames before count as: more, and what has changed since stays longer */
export const CARRIED_MOST = 16;
/** The samples of a picture that stands from which the frames before no longer count */
export const STILL_AT = 16;
/**
 * The part of the frames before that still counts in a picture that stands with so many samples of its own: less
 * soon. Their light is that of frames that moved, soft and without what a shiny floor shows; left in for long, the
 * picture stays so for seconds after it stops.
 */
const carried = (samples: number): number => Math.max(0, 1 - samples / STILL_AT) ** 2;
/** The pictures of a view that stands after which the shot's first surfaces are taken: the first ones are not kept waiting for them */
const SURFACES_AT = 4;

/**
 * A live picture of that size on the renderer's canvas (Renderer.create with one), with picture.samples samples
 * added in each frame. cache: the cache of light of the frames that move (RenderOptions.cache; 'live': cells that go
 * on from frame to frame). moving.standing: the one of moving.steps that the frames that stand are drawn by too (a
 * picture of a screen's every pixel whose light a quarter as many are enough for: its edges and patterns are the
 * picture's own, and a frame costs what the smaller one does; while it moves the picture shown is of that size
 * too, over all of the canvas). moving.first: the one of them the frames that move
 * start as (without it the first: a page that follows a hand starts small, and goes finer where that is in time);
 * without moving.target they all stay at it. A frame on a lost device ends with GpuLost.
 */
export async function live(renderer: Renderer, picture: Picture, denoise: DenoiseOn, look: Look, cache: RenderOptions['cache'] = 'live', moving: { steps: number[]; standing?: number; first?: number; target?: number; now?: () => number; caustics?: boolean } = { steps: MOVING_STEPS, target: FRAME_MS }): Promise<Live> {
  const history = await History.create(renderer.device, picture.width, picture.height);
  const sizes = await Promise.all(
    moving.steps.map(async (step) => {
      const [width, height] = [Math.ceil(picture.width / step), Math.ceil(picture.height / step)];
      return { width, height, history: await History.create(renderer.device, width, height) };
    })
  );
  const standing = moving.standing === undefined ? undefined : moving.steps.indexOf(moving.standing);
  if (standing === -1) throw new Error('The size of the frames that stand is not one of those of the frames that move');
  const first = moving.first === undefined ? undefined : moving.steps.indexOf(moving.first);
  if (first === -1) throw new Error('The size the frames that move start as is not one of theirs');
  const stands = sizes[standing ?? -1];
  const shown = stands && { width: stands.width, height: stands.height, history: await History.create(renderer.device, stands.width, stands.height) };
  const coarse = sizes.length > 0 ? { sizes, ...(standing === undefined ? {} : { standing }), ...(shown ? { shown } : {}), ...(first === undefined ? {} : { first }), target: moving.target, now: moving.now ?? (() => performance.now()) } : undefined;
  const made = liveWith(renderer, picture, denoise, look, history, (buffer) => buffer.destroy(), cache, coarse, moving.caustics ?? true);
  // A frame on a device that is lost ends with GpuLost: its caller makes a renderer and a live picture anew
  const alive = aliveOn(renderer.device);
  return { frame: (scene, camera) => alive(made.frame(scene, camera)), close: () => made.close() };
}

/**
 * What draws, called one at a time: a call made while another draws waits for it, and of those that wait only the
 * last one's is drawn, for all of them (a page that asks for a frame at every turn of its screen, without waiting
 * for the one before, gets the newest view and none of the old ones in a row behind it)
 */
export function inTurn<A extends unknown[], R>(draw: (...given: A) => Promise<R>): (...given: A) => Promise<R> {
  let before: Promise<unknown> = Promise.resolve();
  let waiting: { given: A; drawn: Promise<R> } | undefined;
  return (...given) => {
    if (waiting) {
      waiting.given = given;
      return waiting.drawn;
    }
    const mine: { given: A; drawn: Promise<R> } = {
      given,
      drawn: before.then(() => {
        waiting = undefined;
        return draw(...mine.given);
      })
    };
    waiting = mine;
    before = mine.drawn.catch(() => undefined);
    return mine.drawn;
  };
}

/** The live picture, with what draws its frames and what joins them given; drop lets a buffer go */
export function liveWith<B, S>(renderer: Drawing<B, S>, picture: Picture, denoise: DenoiseOn<B>, look: Look, history: Carrying<B, S>, drop: (buffer: B) => void, cache: RenderOptions['cache'] = 'live', coarse?: Coarse<B, S>, caustics = true): Live {
  const { width, height } = picture;
  const each = Math.max(1, Math.round(picture.samples));
  // A shot's options (shot.ts): what the frames that stand are rendered with
  const shot: RenderOptions = { width, height, samples: 0, maxBounces: picture.bounces, rrStart: RR_START, seed: SEED, frame: 0 };
  // What the frame before was of, with the first surfaces of the frame shown
  let of: { scene: Scene; view: Camera; camera: string; width: number; height: number; albedo: B; normal: B } | undefined;
  // Of the smaller pictures: which one the frames that move are drawn as, the last frame drawn so (its picture
  // with the noise out is the denoiser's, and holds until its next call), when it began, how long such frames take
  // (a mean that follows them), and how many there were at this size
  let at = coarse?.first ?? 0;
  let small: (Sized<B> & { began: number }) | undefined;
  let took = 0;
  let settled = 0;
  // The frames seen otherwise than the one before, so far: each has random numbers of its own, so that noise does
  // not stay on the screen while the picture moves. And the frames since the last of them, and their samples
  let moves = 0;
  let stood = 0;
  let samples = 0;
  // What a frame that stands after small frames does next, and the samples its render has (the picture shown may
  // have fewer)
  let drawn = 0;
  let next: 'samples' | 'picture' | 'surfaces' = 'samples';
  // The shot's first surfaces while they are taken, a part a frame
  let partly: Awaited<ReturnType<Drawing<B, S>['guidesIn']>> | undefined;
  const letGo = (): void => {
    if (of) for (const buffer of [of.albedo, of.normal]) drop(buffer);
    of = undefined;
  };
  /** The last small frame's light brought to another of the smaller pictures: that one's light so far */
  const broughtTo = async (to: Coarse<B, S>['sizes'][number], small: Sized<B>, of: { scene: Scene; view: Camera; width: number; height: number; albedo: B; normal: B }): Promise<void> => {
    const own = to.history.shrink(of.width, of.height, of.albedo, of.normal);
    to.history.lift(small, own.albedo, own.normal, CARRIED_MOST, false, await renderer.surfaces(of.scene, of.view, { ...shot, width: to.width, height: to.height }));
  };

  return {
    frame: inTurn(async (given: Scene, camera: Camera): Promise<number> => {
      // One that holds the same as the frame before's is that one, to the renderer too: it tells a scene by its object
      const scene = of && sameScene(of.scene, given) ? of.scene : given;
      const through = JSON.stringify(camera);
      const moved = of?.scene !== scene || of.camera !== through;
      // (another scene: its light may be another at the same points)
      // A scene that has changed is joined with the frames before too (their points are found again by where they
      // are at rest: wgsl/surfaces.ts), for less
      const most = of && of.scene !== scene ? CHANGING_MOST : CARRIED_MOST;
      if (moved) moves++;
      if (moved) partly?.drop();
      if (moved) partly = undefined;
      // (whether the frame before moved too: only then does the time since it began tell how long such a frame takes)
      const running = stood === 0;
      stood = moved ? 0 : stood + 1;
      if (!moved && coarse && of) {
        // Where the frames that moved were small, a frame that stands does one thing, so that none is much longer
        // than a frame that moves: a part of the picture's next samples (what is shown stays), or the join with
        // what there is and the noise taken out, or, once after the first few pictures, the shot's first surfaces
        // (until then the last moving frame's, which are of the same view)
        const began = coarse.now();
        const budget = PART * (coarse.target ?? FRAME_MS);
        // The size the frames that stand are drawn at where it is not the picture's own (Coarse.standing)
        const size = coarse.standing === undefined ? undefined : coarse.sizes[coarse.standing];
        // (the frames that move may be another size: the first that stands goes on from the last of them)
        if (size && small && stood === 1 && (small.width !== size.width || small.height !== size.height)) await broughtTo(size, small, of);
        // (and its first surfaces were of the size it was shown as: the picture's own, for what stands)
        if (stood === 1 && of.width !== width) {
          const guides = await renderer.guidesOn(scene, camera, shot, 1);
          letGo();
          of = { scene, view: camera, camera: through, width, height, ...guides };
        }
        if (next === 'surfaces') {
          partly ??= await renderer.guidesIn(scene, camera, shot);
          let done = false;
          do done = await partly.more(SHARE);
          while (!done && coarse.now() - began < budget);
          if (done) {
            const guides = partly.guides();
            partly = undefined;
            letGo();
            of = { scene, view: camera, camera: through, width, height, ...guides };
            next = 'samples';
          }
        } else if (next === 'samples') {
          let done = false;
          do done = (await renderer.render(scene, camera, { ...shot, ...(size ? { width: size.width, height: size.height } : {}), samples: drawn + each }, { maxPasses: PASSES })).done;
          while (!done && coarse.now() - began < budget);
          if (done) {
            drawn += each;
            // Later, a picture only every few samples: it changes little by then, and the samples come faster
            const every = drawn <= 16 ? 1 : drawn <= 32 ? 2 : drawn <= 64 ? 4 : drawn <= 256 ? 8 : 16;
            if (Math.floor(drawn / every) > Math.floor((drawn - each) / every)) next = 'picture';
          }
        } else {
          samples = drawn;
          const seen = samples === each ? 'again' : 'still';
          if (size) {
            const own = size.history.shrink(width, height, of.albedo, of.normal);
            const joined = size.history.join(renderer.light(size.width, size.height), own.albedo, samples, seen, most, carried(samples));
            small = { width: size.width, height: size.height, picture: await denoise({ width: size.width, height: size.height, light: joined, ...own }), ...own, counted: size.history.counted(), began };
            renderer.show(history.lift(small, of.albedo, of.normal, most, (camera.lensRadius ?? 0) > 0), width, height, look);
          } else {
            const joined = history.join(renderer.light(width, height), of.albedo, samples, seen, most, carried(samples));
            renderer.show(await denoise({ width, height, light: joined, albedo: of.albedo, normal: of.normal }), width, height, look);
          }
          next = samples === SURFACES_AT * each ? 'surfaces' : 'samples';
        }
        return samples;
      }
      samples = stood <= 1 ? each : samples + each;
      // (without the light's own paths while it moves, where asked: the picture that stands has them;
      // the eye's paths through glass with all their colours: RenderOptions.dispersion; and both ways at a window,
      // which else shows what it reflects only once the picture stands: RenderOptions.panes)
      const options: RenderOptions = moved ? { ...shot, frame: moves, cache, dispersion: false, panes: 'both', ...(caustics ? {} : { caustics: false }) } : shot;
      if (moved && coarse) {
        const began = coarse.now();
        // The size for the time the frames take: larger pixels where they take longer than they may, smaller ones
        // where those would be in time. The new size's light so far is the last frame's, brought to it.
        if (small && of && coarse.target !== undefined && running) {
          took = took === 0 ? began - small.began : 0.8 * took + 0.2 * (began - small.began);
          settled++;
          const [here, finer] = [coarse.sizes[at], coarse.sizes[at - 1]];
          const next = settled < SETTLED || !here ? at : took > 1.15 * coarse.target && at + 1 < coarse.sizes.length ? at + 1 : finer && (took * finer.width * finer.height) / (here.width * here.height) < 0.9 * coarse.target ? at - 1 : at;
          const to = coarse.sizes[next];
          if (next !== at && to) {
            await broughtTo(to, small, of);
            [at, took, settled] = [next, 0, 0];
          }
        }
        const size = coarse.sizes[at];
        if (!size) throw new Error('unreachable');
        // Drawn small, the noise taken out there, and lifted by the picture's own first surfaces
        // (the light's own paths by the size of the frames that stand, not the small frame's: they are what draws
        // thrown light finely)
        const full = coarse.sizes[coarse.standing ?? -1] ?? { width, height };
        const less = { ...options, width: size.width, height: size.height, ...(caustics ? { caustics: ((scene.fog ? 1 : LIGHT_PART) * CAUSTIC_PATHS * full.width * full.height) / (size.width * size.height) } : {}) };
        if (!of) samples *= STARTING;
        await renderer.render(scene, camera, { ...less, samples });
        // (one ray where the picture has more pixels than its light: each is small, and a frame that stands has the shot's)
        const lifted = coarse.shown ?? { width, height, history };
        const guides = await renderer.guidesOn(scene, camera, { ...options, width: lifted.width, height: lifted.height }, coarse.standing === undefined ? guideRays(camera) : 1);
        const own = size.history.shrink(lifted.width, lifted.height, guides.albedo, guides.normal);
        const joined = size.history.join(renderer.light(size.width, size.height), own.albedo, samples, await renderer.surfaces(scene, camera, less), most, 1);
        small = { width: size.width, height: size.height, picture: await denoise({ width: size.width, height: size.height, light: joined, ...own }), ...own, counted: size.history.counted(), began };
        // (through a lens the first surfaces are one point of the blur each: the small picture as it is)
        renderer.show(lifted.history.lift(small, guides.albedo, guides.normal, most, (camera.lensRadius ?? 0) > 0), lifted.width, lifted.height, look);
        letGo();
        of = { scene, view: camera, camera: through, width: lifted.width, height: lifted.height, ...guides };
        // (the picture's own samples: none yet)
        [samples, drawn, next] = [0, 0, 'samples'];
        return 0;
      }
      await renderer.render(scene, camera, { ...options, samples });
      if (moved || stood === 1) {
        // The first surfaces: a frame that moves has its own, the frames that stand a shot's
        const guides = await (moved ? renderer.guidesOn(scene, camera, options, guideRays(camera)) : renderer.guidesOn(scene, camera, options));
        letGo();
        of = { scene, view: camera, camera: through, width, height, ...guides };
      }
      if (!of) throw new Error('unreachable');
      const seen = moved ? await renderer.surfaces(scene, camera, options) : stood === 1 ? 'again' : 'still';
      const joined = history.join(renderer.light(width, height), of.albedo, samples, seen, most, moved ? 1 : carried(samples));
      renderer.show(await denoise({ width, height, light: joined, albedo: of.albedo, normal: of.normal }), width, height, look);
      return samples;
    }),
    close() {
      partly?.drop();
      letGo();
      history.destroy();
      for (const size of coarse?.sizes ?? []) size.history.destroy();
      coarse?.shown?.history.destroy();
    }
  };
}

/**
 * A frame ended at a given quality: frames of the scene through the camera until the picture shown has so many
 * samples at its own size; it is then on the renderer's canvas. Under STILL_AT samples a part of it is what the
 * frames before had of the same points; from there on it is the shot's picture alone.
 */
export async function finished(picture: Live, scene: Scene, camera: Camera, samples: number): Promise<number> {
  for (;;) {
    const has = await picture.frame(scene, camera);
    if (has >= samples) return has;
  }
}
