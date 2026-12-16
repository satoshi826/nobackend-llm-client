// The editor's final picture drawn by our path tracer (src/lib/pathtracer). It lives here, beside the dev page,
// because nothing of the app may load the path tracer until it is decided to ship it (scripts/lint/deps.mjs). The
// tracer is loaded at the first Render, not with the editor.
// Untested on a GPU so far: written against the renderer's API while its timings were being measured.
import { Matrix4 } from 'three';
import type { FinalRenderer, RenderInput, RenderProgress } from '../../src/features/scene-editor/index.ts';
import { NoRenderer } from '../../src/features/scene-editor/index.ts';
import type { Camera, RenderOptions } from '../../src/lib/pathtracer/index.ts';

/** The picture is handed on at most this often while it gathers, in ms (each hand-on reads it back from the GPU) */
const SHOW_EVERY = 250;

/** The samples to reach next: one at a time at first, so the picture shows at once, then in larger steps */
const nextSamples = (n: number, goal: number): number => Math.min(goal, n < 16 ? n + 1 : n + Math.max(4, Math.round(n / 8)));

function sceneOf(input: RenderInput, extractScene: typeof import('../../src/lib/pathtracer/index.ts').extractScene) {
  input.models.updateMatrixWorld(true);
  // What extractScene reads of a three.js Scene, around the objects without moving them out of their own parent
  const root = {
    matrixWorld: new Matrix4(),
    children: [input.models],
    environment: input.look.texture,
    environmentIntensity: input.look.intensity,
    environmentRotation: { x: 0, y: input.look.rotation, z: 0, order: 'XYZ' },
    background: input.background
  };
  return extractScene(root, [1, 1, 1]);
}

export const pathTracer: FinalRenderer = {
  async render(input: RenderInput, progress: (p: RenderProgress) => void, signal: AbortSignal): Promise<void> {
    if (!('gpu' in navigator)) throw new NoRenderer('WebGPU is not available in this browser');
    const { extractScene, Renderer } = await import('../../src/lib/pathtracer/index.ts');
    const renderer = await Renderer.create();
    const gpu = { lost: '' };
    void renderer.device.lost.then((info) => (gpu.lost = info.message || info.reason));
    try {
      const scene = sceneOf(input, extractScene);
      const { position, target, fovY, lensRadius, focusDistance } = input.camera;
      const camera: Camera = { position, target, up: [0, 1, 0], fovY, ...(lensRadius > 0 ? { lensRadius, focusDistance } : {}) };
      const options: RenderOptions = { width: input.width, height: input.height, samples: 1, maxBounces: input.bounces, rrStart: 3, seed: 1, frame: 0 };
      let shown = 0;
      for (let samples = 1; ; samples = nextSamples(samples, input.samples)) {
        await renderer.render(scene, camera, { ...options, samples });
        if (gpu.lost) throw new Error(`The GPU was lost: ${gpu.lost}`);
        const done = samples >= input.samples || signal.aborted;
        if (done || performance.now() - shown > SHOW_EVERY) {
          progress({ samples, pixels: await renderer.read() });
          shown = performance.now();
        }
        if (done) return;
        // Let the page draw and take a press between steps
        await new Promise((r) => requestAnimationFrame(r));
      }
    } finally {
      renderer.destroy();
    }
  }
};
