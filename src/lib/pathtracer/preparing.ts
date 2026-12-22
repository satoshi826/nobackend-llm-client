// A scene made ready (prepare.ts) off the caller's thread: building the trees of a large scene takes seconds, in
// which a page would answer nothing. One worker serves every renderer of the page and keeps the last scene's meshes
// by what they hold (geometry.ts), so a scene that comes again, or with its things moved, is ready in the time of a
// copy.
import { prepareScene, type PreparedScene } from './prepare.ts';
import type { Scene } from './scene.ts';

type Request = { id: number; scene: Scene };
type Reply = { id: number; prepared: PreparedScene } | { id: number; error: string };

/** The worker: not yet tried, or none here (the page's rules, no Worker), where scenes are made ready on this thread */
let worker: Worker | null | undefined;
let next = 0;
const waiting = new Map<number, { scene: Scene; resolve: (prepared: PreparedScene) => void; reject: (error: Error) => void }>();

/** The scene as the renderers trace it */
export function makeReady(scene: Scene): Promise<PreparedScene> {
  worker ??= start();
  if (!worker) return here(scene);
  const sent = worker;
  return new Promise((resolve, reject) => {
    const request: Request = { id: next++, scene };
    waiting.set(request.id, { scene, resolve, reject });
    sent.postMessage(request);
  });
}

/** On this thread, in a turn of its own */
const here = async (scene: Scene): Promise<PreparedScene> => {
  await Promise.resolve();
  return prepareScene(scene);
};

/** A worker that runs servePreparing of this module (of the file it is bundled into: index.ts names it too) */
function start(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  let started: Worker;
  try {
    const script = URL.createObjectURL(new Blob([`import { servePreparing } from ${JSON.stringify(import.meta.url)};\nservePreparing();\n`], { type: 'text/javascript' }));
    started = new Worker(script, { type: 'module' });
    // (the worker has its script once it answers; a page that is gone frees the URL too)
    started.addEventListener('message', () => URL.revokeObjectURL(script), { once: true });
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
export function servePreparing(): void {
  self.onmessage = ({ data }: MessageEvent<Request>): void => {
    let reply: Reply;
    let moved: ArrayBuffer[] = [];
    try {
      const prepared = prepareScene(data.scene);
      reply = { id: data.id, prepared };
      moved = [prepared.nodes, prepared.triangles.buffer, prepared.attributes.buffer, prepared.tables, prepared.textures.data.buffer].filter((buffer) => buffer instanceof ArrayBuffer);
    } catch (error) {
      reply = { id: data.id, error: error instanceof Error ? error.message : String(error) };
    }
    self.postMessage(reply, { transfer: moved });
  };
}
