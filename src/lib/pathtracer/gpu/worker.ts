// The renderer in a dedicated worker: the page sends a scene description (and, to see the image, a canvas whose
// control it transferred), and gets the image back.
import type { Camera, RenderOptions, Scene } from '../scene.ts';
import { Renderer, type RenderResult, type Schedule } from './renderer.ts';

export interface RenderRequest {
  scene: Scene;
  camera: Camera;
  options: RenderOptions;
  schedule?: Schedule;
  canvas?: OffscreenCanvas;
}

export type RenderReply = { result: RenderResult; pixels: Float32Array } | { error: string };

self.onmessage = async (event: MessageEvent<RenderRequest>): Promise<void> => {
  const { scene, camera, options, schedule, canvas } = event.data;
  let reply: RenderReply;
  try {
    const renderer = await Renderer.create(canvas);
    const result = await renderer.render(scene, camera, options, schedule);
    if (canvas) renderer.present(options.width, options.height);
    reply = { result, pixels: await renderer.read() };
    renderer.destroy();
  } catch (error) {
    reply = { error: error instanceof Error ? (error.stack ?? error.message) : String(error) };
  }
  self.postMessage(reply);
};
