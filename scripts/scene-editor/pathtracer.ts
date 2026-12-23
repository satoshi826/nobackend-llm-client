// The editor's final picture drawn by our path tracer (src/lib/pathtracer). It lives here, beside the dev page,
// because no module of the app may import the path tracer (scripts/lint/deps.mjs). The tracer is loaded at the first
// Render, not with the editor. The picture is the shell's render's of the same scene (sandbox/view-3d.js): both give
// the tracer the scene's objects, its environment and its sun as a light, take the picture by its renderShot, and
// have the app's denoiser (sandbox/denoiser.ts) finish it.
import { Color, DirectionalLight, Matrix4 } from 'three';
import type { FinalRenderer, RenderInput } from '../../src/features/scene-editor/index.ts';
import { NoRenderer } from '../../src/features/scene-editor/index.ts';
import type { Camera, Denoise } from '../../src/lib/pathtracer/index.ts';

function sceneOf(input: RenderInput, extractScene: typeof import('../../src/lib/pathtracer/index.ts').extractScene) {
  input.models.updateMatrixWorld(true);
  const lights = [];
  if (input.sun) {
    const sun = new DirectionalLight(new Color().setRGB(...input.sun.irradiance), 1);
    sun.position.set(...input.sun.direction);
    sun.updateMatrixWorld(true);
    sun.target.updateMatrixWorld(true);
    lights.push(sun);
  }
  // What extractScene reads of a three.js Scene, around the objects without moving them out of their own parent
  const root = {
    matrixWorld: new Matrix4(),
    children: [input.models, ...lights],
    environment: input.look.texture,
    environmentIntensity: input.look.intensity,
    environmentRotation: { x: 0, y: input.look.rotation, z: 0, order: 'XYZ' },
    background: input.background
  };
  return extractScene(root, [0, 0, 0], input.sun ? { sunAngle: input.sun.angle } : {});
}

export const pathTracer: FinalRenderer = {
  async render(input, progress, signal): Promise<void> {
    if (!('gpu' in navigator)) throw new NoRenderer('WebGPU is not available in this browser');
    const { extractScene, Renderer, renderShot } = await import('../../src/lib/pathtracer/index.ts');
    const renderer = await Renderer.create();
    try {
      const { position, target, fovY, lensRadius, focusDistance } = input.camera;
      const camera: Camera = { position, target, up: [0, 1, 0], fovY, ...(lensRadius > 0 ? { lensRadius, focusDistance } : {}) };
      const picture = { width: input.width, height: input.height, samples: input.samples, bounces: input.bounces };
      const { device } = renderer;
      const denoise: Denoise = async (noisy) => (await import('../../sandbox/denoiser.ts')).denoiserOn(device)(noisy);
      progress(await renderShot(renderer, sceneOf(input, extractScene), camera, picture, { shown: progress, signal, denoise }));
    } finally {
      renderer.destroy();
    }
  }
};
