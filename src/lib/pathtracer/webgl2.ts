// The path tracer for a browser without WebGPU, as a file of its own (index.ts is the WebGPU one's): what a still of
// a scene loaded by three.js needs, and nothing of the WebGPU renderer.
//
//   const renderer = GlRenderer.create(canvas);      // refuses without WebGL2 or float targets
//   const { pixels, samples, leftOut } = await renderShot(renderer, extractScene(threeScene), extractCamera(camera), { width, height, samples, bounces });
//   renderer.close();
//
// TooLarge and TooSlow say that the caller is to draw the picture another way.
export type { Camera, Scene } from './scene.ts';
export { extractCamera, extractScene } from './extract.ts';
export { diffuseTransmission, scatter } from './gltf-plugins.ts';
export { GpuLost } from './gpu-lost.ts';
export { GlRenderer } from './gl/renderer.ts';
export { TooLarge, type LeftOut } from './gl/scene.ts';
export { LEAST, renderShot, TooSlow } from './gl/shot.ts';
