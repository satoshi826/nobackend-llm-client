// A path tracer of our own. It is research: nothing of the app loads it (scripts/pathtracer/README.md).
//
//   const renderer = await Renderer.create(canvas);
//   await renderer.render(scene, camera, options);
//   const pixels = await renderer.read();
//
// The scene is a plain description (scene.ts), which extract.ts makes from a three.js scene; gpu/worker.ts is the same renderer behind a worker's messages, and
// cpu/render.ts the slow reference the GPU renderer is checked against.
export type { Camera, Instance, Material, Mesh, RenderOptions, Scene, Texture, Wrap } from './scene.ts';
export { extractCamera, extractScene, readImage } from './extract.ts';
export { Renderer, type Checkpoint, type RenderResult, type Schedule } from './gpu/renderer.ts';
export type { RenderReply, RenderRequest } from './gpu/worker.ts';
