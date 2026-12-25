// A scene made ready (prepare.ts) off the caller's thread: building the trees of a large scene takes seconds, in
// which a page would answer nothing. One worker serves every renderer of the page and keeps the last scene's meshes
// by what they hold (geometry.ts), so a scene that comes again is ready in the time of a copy; one with only its
// things moved, its lights or its materials changed, without a copy; one with another sky, with the sky's alone.
import { placeScene, prepareScene, sceneParts, skyParts, type PlacedScene, type PreparedScene, type SceneParts, type TablesKept } from './prepare.ts';
import type { Scene } from './scene.ts';

/**
 * placed: the scene's meshes and textures are those of the scene made ready before it, and are not sent; of its sky
 * and its background's picture, those that are others (`sky`, `picture`: the scene then has them, or has none).
 * kept: where neither is, the tables of the scene the caller holds as made ready (placeScene)
 */
type Request = { id: number; scene: Scene; placed?: Placed };
interface Placed {
  sky: boolean;
  picture: boolean;
  kept?: TablesKept;
}
type Reply = { id: number; prepared: PreparedScene | PlacedScene } | { id: number; error: string };

/** The worker: not yet tried, or none here (the page's rules, no Worker), where scenes are made ready on this thread */
let worker: Worker | null | undefined;
let next = 0;
const waiting = new Map<number, { scene: Scene; resolve: (prepared: PreparedScene | PlacedScene) => void; reject: (error: Error) => void }>();
/** The scene made ready last, or on its way: where scenes are made ready, its parts are at hand (not held here) */
let last: WeakRef<Scene> | undefined;

/** Whether two scenes have the same meshes and textures: the very objects */
const sameParts = (a: Scene, b: Scene): boolean =>
  a.meshes.length === b.meshes.length &&
  a.meshes.every((mesh, i) => mesh === b.meshes[i]) &&
  (a.textures?.length ?? 0) === (b.textures?.length ?? 0) &&
  (a.textures ?? []).every((texture, i) => texture === b.textures?.[i]);

const NO_PIXELS = new Uint8Array(0);

/** A scene without what its parts hold, but for a sky or a picture that is another: what is sent of one that has only moved */
function withoutParts(scene: Scene, { sky, picture }: Placed): Scene {
  const light: Scene = { ...scene, meshes: [], textures: (scene.textures ?? []).map((texture) => ({ ...texture, data: NO_PIXELS })) };
  if (!sky) delete light.environmentMap;
  if (!picture) delete light.backgroundMap;
  return light;
}

/**
 * The scene as the renderers trace it. `from`: a scene the caller holds as made ready, and its tables; where the
 * scene has the same meshes and textures (the very objects: things moved, lights and materials changed, another
 * sky), only what that changes is made, in a time that does not grow with the meshes
 */
export function makeReady(scene: Scene, from?: { scene: Scene; tables: TablesKept }): Promise<PreparedScene | PlacedScene> {
  const before = last?.deref();
  let moved: Placed | undefined;
  if (from && before && sameParts(scene, from.scene) && sameParts(scene, before)) {
    const [sky, picture] = [scene.environmentMap !== before.environmentMap, scene.backgroundMap !== before.backgroundMap];
    const same = !sky && !picture && scene.environmentMap === from.scene.environmentMap && scene.backgroundMap === from.scene.backgroundMap;
    moved = { sky, picture, ...(same ? { kept: from.tables } : {}) };
  }
  const mine = new WeakRef(scene);
  last = mine;
  worker ??= start();
  const made = worker ? sent(worker, scene, moved) : here(scene, moved);
  // A scene that failed left no parts
  made.catch(() => {
    if (last === mine) last = undefined;
  });
  return made;
}

const sent = (to: Worker, scene: Scene, placed?: Placed): Promise<PreparedScene | PlacedScene> =>
  new Promise((resolve, reject) => {
    const request: Request = placed ? { id: next++, scene: withoutParts(scene, placed), placed } : { id: next++, scene };
    waiting.set(request.id, { scene, resolve, reject });
    to.postMessage(request);
  });

/** The parts of the scene made ready last on this thread: the worker's, or the page's without one */
let parts: SceneParts | undefined;

function ready(scene: Scene, placed?: Placed): PreparedScene | PlacedScene {
  if (placed && parts) {
    if (placed.sky || placed.picture) parts = { meshes: parts.meshes, ...skyParts(scene, placed.sky ? undefined : parts.sky, placed.picture ? undefined : parts.picture) };
    return placeScene(scene, parts, placed.kept);
  }
  parts = undefined;
  parts = sceneParts(scene);
  return prepareScene(scene, parts);
}

/** On this thread, in a turn of its own */
const here = async (scene: Scene, placed?: Placed): Promise<PreparedScene | PlacedScene> => {
  await Promise.resolve();
  return ready(scene, placed);
};

/** What the worker is called: this module, run in a worker of this name, serves (the end of this file) */
const NAME = 'pathtracer: scenes made ready';

/**
 * A worker of this module's own file (the file it is bundled into), which serves there. By the file's address, not a
 * script made here: a page without an origin (the app's sandbox) starts a worker only from a file it knows
 */
function start(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  let started: Worker;
  try {
    started = new Worker(import.meta.url, { type: 'module', name: NAME });
  } catch {
    return null;
  }
  started.onmessage = ({ data }: MessageEvent<Reply>) => {
    const asked = waiting.get(data.id);
    waiting.delete(data.id);
    if ('prepared' in data) asked?.resolve(data.prepared);
    else asked?.reject(new Error(data.error));
  };
  // A worker that fails makes nothing ready: what waits for it is made ready here, and all that follows
  started.onerror = started.onmessageerror = () => {
    started.terminate();
    worker = null;
    for (const { scene, resolve, reject } of waiting.values()) here(scene).then(resolve, reject);
    waiting.clear();
  };
  return started;
}

/** The worker's side: every scene it is sent, made ready and sent back, its buffers moved, not copied */
function serve(): void {
  self.onmessage = ({ data }: MessageEvent<Request>): void => {
    let reply: Reply;
    let moved: ArrayBuffer[] = [];
    try {
      const prepared = ready(data.scene, data.placed);
      reply = { id: data.id, prepared };
      moved = ('triangles' in prepared ? [prepared.nodes, prepared.triangles.buffer, prepared.rest?.buffer, prepared.attributes.buffer, prepared.tables, prepared.textures.data.buffer] : [prepared.nodes, prepared.tables]).filter((buffer) => buffer instanceof ArrayBuffer);
    } catch (error) {
      reply = { id: data.id, error: error instanceof Error ? error.message : String(error) };
    }
    self.postMessage(reply, { transfer: moved });
  };
}

// This module in the worker it started
if (typeof document === 'undefined' && typeof self !== 'undefined' && self.name === NAME) serve();
