// A path tracer of our own (scripts/pathtracer/README.md). The app carries it as a file of its own, made from this
// entry (scripts/carried.ts), which the 3D view loads to draw a scene's shot (sandbox/view-3d.js); no module of the
// app imports it.
//
//   const renderer = await Renderer.create();
//   const { pixels, samples } = await renderShot(renderer, scene, camera, { width, height, samples, bounces });
//
// The scene is a plain description (scene.ts), which extract.ts makes from a three.js scene (gltf-plugins.ts: what
// three.js's GLTFLoader leaves out of one, for it); gpu/worker.ts is the same renderer behind a worker's messages, and
// cpu/render.ts the slow reference the GPU renderer is checked against.
export type { Camera, Instance, Material, Mesh, RenderOptions, Scene, Texture, Wrap } from './scene.ts';
export { extractCamera, extractScene, readImage } from './extract.ts';
export { diffuseTransmission, scatter } from './gltf-plugins.ts';
export { Renderer, type Checkpoint, type RenderResult, type Schedule } from './gpu/renderer.ts';
export { renderShot, type Denoise, type Picture, type Shot, type ShotHooks } from './shot.ts';
export { film, type Film } from './film.ts';
export { GpuLost } from './gpu-lost.ts';
export { finished, live, type DenoiseOn, type Live, type Look } from './live.ts';
export type { RenderReply, RenderRequest } from './gpu/worker.ts';
