// The film: the pictures of a scene that moves, one after the other. Each frame is drawn and its noise taken out
// as a shot's is, but what the denoiser leaves of the noise is another pattern in each frame, which a film shows as
// blotches that swim. So a frame's light is joined with that of the frames before and after it, wherever they show
// the same point of the same surface in the same light (gpu/frames.ts): a frame is finished once the frames after it
// are drawn.
import { filmBytes, Frames } from './gpu/frames.ts';
import { REACH_MAX } from './gpu/wgsl/frames.ts';
import type { Renderer } from './gpu/renderer.ts';
import type { Camera, RenderOptions, Scene } from './scene.ts';
import { RR_START, SEED, type Denoise, type Picture } from './shot.ts';

export interface Film {
  /**
   * Draws the next frame. What it gives: the frames finished by it, in the film's order (r, g, b, 1 for each pixel in
   * linear light, rows from the top); none while the frames after one are still to come
   */
  add(scene: Scene, camera: Camera): Promise<Float32Array[]>;
  /** The frames not yet given, at the film's end; the film takes no more */
  end(): Promise<Float32Array[]>;
  /** Lets go of what the film holds on the device (after end, or instead of it) */
  close(): void;
}

/** What a film uses of a renderer: S is what stands for a frame's surfaces */
type Tracing<S> = Pick<Renderer, 'render' | 'read' | 'guides'> & { surfaces(...given: Parameters<Renderer['surfaces']>): Promise<S>; device: Pick<GPUDevice, 'lost'> };
/** What joins the frames (gpu/frames.ts's, for a picture's size): K is a frame as it keeps it */
interface Joining<S, K> {
  /** The frames on each side a frame is joined with, at most */
  reach: number;
  keep(surfaces: S, light: Float32Array): K;
  drop(frame: K): void;
  join(frame: K, before: K[], after: K[]): Promise<Float32Array>;
}

/**
 * The most bytes the frames kept and their joining take on the device: fewer frames are joined where a picture is
 * large (the largest a video has, 2048 px a side, with one frame on each side)
 */
const FILM_BYTES_MOST = 640 * 2 ** 20;
/** Added to the first surface's colour where a picture is divided by it, so that black divides */
const DARKEST = 0.02;

/** The frames on each side a frame of that many pixels is joined with */
export function reachFor(pixels: number): number {
  let reach = REACH_MAX;
  while (reach > 1 && filmBytes(pixels, reach) > FILM_BYTES_MOST) reach--;
  return reach;
}

/** A frame as the film holds it until the frames around it are finished */
interface Held<K> {
  kept: K;
  /** The first surface's colour (the guide), by which its light is the picture again */
  albedo: Float32Array;
}

/**
 * A film of pictures of that size, each with picture.samples samples for a pixel. While the camera stands still the
 * frames have one seed, so what stands still in front of it keeps its pixels; each frame for which it has moved has
 * another, so the noise does not stay on the screen while the picture moves, and what is joined is as many times the
 * samples.
 */
export async function film(renderer: Renderer, picture: Picture, denoise: Denoise): Promise<Film> {
  const frames = await Frames.create(renderer.device, picture.width, picture.height, reachFor(picture.width * picture.height));
  const made = filmWith(renderer, picture, denoise, frames);
  return {
    ...made,
    close() {
      made.close();
      frames.destroy();
    }
  };
}

/** The film, with what draws its frames and what joins them given */
export function filmWith<S, K>(renderer: Tracing<S>, picture: Picture, denoise: Denoise, frames: Joining<S, K>): Film {
  const { width, height } = picture;
  const { reach } = frames;
  // A device that is lost answers nothing more: what waits on it ends then
  const lost = renderer.device.lost.then((info) => Promise.reject(new Error(`The GPU was lost${info.message ? `: ${info.message}` : ''}`)));
  lost.catch(() => {});
  const alive = <T>(work: Promise<T>): Promise<T> => Promise.race([work, lost]);

  // The frames held: held[0] is frame `first`. Frames before `next` are finished.
  const held: Held<K>[] = [];
  let first = 0;
  let next = 0;
  let count = 0;
  // The seed's number, and the camera it was last drawn through
  let seed = 0;
  let through = '';
  // Where each mesh's vertices were in the first frame: a mesh that has moved since is told where it was at rest
  let rest: Float32Array[] | undefined;

  const atRest = (scene: Scene): Scene => {
    const still = (rest ??= scene.meshes.map((mesh) => mesh.rest ?? mesh.positions));
    const moved = (mesh: Scene['meshes'][number], was: Float32Array | undefined): was is Float32Array => !mesh.rest && !!was && was !== mesh.positions && was.length === mesh.positions.length;
    if (!scene.meshes.some((mesh, i) => moved(mesh, still[i]))) return scene;
    return { ...scene, meshes: scene.meshes.map((mesh, i) => { const was = still[i]; return moved(mesh, was) ? { ...mesh, rest: was } : mesh; }) };
  };

  /** Frame n finished: joined with the frames around it that are held */
  const finish = async (n: number): Promise<Float32Array> => {
    const at = (k: number): Held<K> | undefined => held[k - first];
    const own = at(n);
    if (!own) throw new Error('unreachable');
    const around = (step: number): K[] => {
      const list: K[] = [];
      for (let k = 1; k <= reach; k++) {
        const other = at(n + step * k);
        if (!other) break;
        list.push(other.kept);
      }
      return list;
    };
    const joined = await alive(frames.join(own.kept, around(-1), around(1)));
    const { albedo } = own;
    for (let i = 0; i < joined.length; i += 4) {
      joined[i] = (joined[i] ?? 0) * ((albedo[i] ?? 0) + DARKEST);
      joined[i + 1] = (joined[i + 1] ?? 0) * ((albedo[i + 1] ?? 0) + DARKEST);
      joined[i + 2] = (joined[i + 2] ?? 0) * ((albedo[i + 2] ?? 0) + DARKEST);
      joined[i + 3] = 1;
    }
    // The frames no later frame reaches go
    while (first < n + 1 - reach) {
      const gone = held.shift();
      if (gone) frames.drop(gone.kept);
      first++;
    }
    return joined;
  };

  return {
    async add(scene, camera) {
      const posed = atRest(scene);
      const now = JSON.stringify(camera);
      if (count && now !== through) seed++;
      through = now;
      const options: RenderOptions = { width, height, samples: Math.max(1, Math.round(picture.samples)), maxBounces: picture.bounces, rrStart: RR_START, seed: SEED, frame: seed };
      await alive(renderer.render(posed, camera, options));
      const pixels = await alive(renderer.read());
      const guides = await alive(renderer.guides(posed, camera, options));
      const { albedo } = guides;
      // (a copy of the guide goes in: a denoiser may write into what it is given)
      const light = await alive(denoise({ width, height, pixels, albedo: albedo.slice(), normal: guides.normal }));
      for (let i = 0; i < light.length; i += 4) {
        light[i] = (light[i] ?? 0) / ((albedo[i] ?? 0) + DARKEST);
        light[i + 1] = (light[i + 1] ?? 0) / ((albedo[i + 1] ?? 0) + DARKEST);
        light[i + 2] = (light[i + 2] ?? 0) / ((albedo[i + 2] ?? 0) + DARKEST);
      }
      held.push({ kept: frames.keep(await alive(renderer.surfaces(posed, camera, options)), light), albedo });
      count++;
      const done: Float32Array[] = [];
      while (next + reach < count) done.push(await finish(next++));
      return done;
    },
    async end() {
      const done: Float32Array[] = [];
      while (next < count) done.push(await finish(next++));
      return done;
    },
    close() {
      for (const { kept } of held.splice(0)) frames.drop(kept);
    }
  };
}
