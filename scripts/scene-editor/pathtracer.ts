// The editor's final picture drawn by our path tracer (src/lib/pathtracer). It lives here, beside the dev page,
// because no module of the app may import the path tracer (scripts/lint/deps.mjs). The tracer is loaded at the first
// Render, not with the editor. The picture is the shell's render's of the same scene (sandbox/view-3d.js): both give
// the tracer the scene's objects, its environment and its sun as a light, take the picture by its renderShot, and
// have the app's denoiser (sandbox/denoiser.ts) finish it; without WebGPU both take it from the WebGL2 tracer
// (src/lib/pathtracer/webgl2.ts), which has no denoiser.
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

const cameraOf = ({ position, target, fovY, lensRadius, focusDistance }: RenderInput['camera']): Camera => ({ position, target, up: [0, 1, 0], fovY, ...(lensRadius > 0 ? { lensRadius, focusDistance } : {}) });
const pictureOf = (input: RenderInput) => ({ width: input.width, height: input.height, samples: input.samples, bounces: input.bounces });

/** By the WebGL2 tracer, on a canvas of its own that is never shown */
async function simpler(input: RenderInput, progress: Parameters<FinalRenderer['render']>[1], signal: AbortSignal): Promise<void> {
  const { extractScene, GlRenderer, renderShot } = await import('../../src/lib/pathtracer/webgl2.ts');
  let renderer;
  try {
    renderer = GlRenderer.create(document.createElement('canvas'));
  } catch (e) {
    throw new NoRenderer(e instanceof Error ? e.message : String(e));
  }
  // Drawn without a GPU, a picture would take minutes
  if (renderer.software) {
    renderer.close();
    throw new NoRenderer('this browser draws WebGL2 without a GPU');
  }
  try {
    const shown = (shot: { samples: number; pixels: Float32Array }) => progress({ samples: shot.samples, pixels: shot.pixels, simpler: true });
    shown(await renderShot(renderer, sceneOf(input, extractScene), cameraOf(input.camera), pictureOf(input), { shown, signal, exposure: input.exposure }));
  } finally {
    renderer.close();
  }
}

export const pathTracer: FinalRenderer = {
  async render(input, progress, signal): Promise<void> {
    if (!('gpu' in navigator) || !(await navigator.gpu.requestAdapter().catch(() => null))) return simpler(input, progress, signal);
    const { extractScene, Renderer, renderShot } = await import('../../src/lib/pathtracer/index.ts');
    const renderer = await Renderer.create();
    try {
      const { device } = renderer;
      const denoise: Denoise = async (noisy) => (await import('../../sandbox/denoiser.ts')).denoiserOn(device)(noisy);
      progress(await renderShot(renderer, sceneOf(input, extractScene), cameraOf(input.camera), pictureOf(input), { shown: progress, signal, denoise }));
    } finally {
      renderer.destroy();
    }
  }
};
