// The path tracer on WebGL2, for a browser without WebGPU. It is used as the WebGPU one is (../index.ts):
//
//   const picture = live(GlRenderer.create(canvas), { width, height, samples, bounces }, look);
//   await picture.frame(scene, camera);              // every frame: the scene and the camera as they are now
//   await finished(picture, scene, camera, samples);  // a still of so many samples, on the canvas (../live.ts)
//   picture.close();
//
// What differs: GlRenderer.create and a frame may refuse (no WebGL2 or no float targets; TooLarge, a scene or a
// picture the device has not the memory for): the caller then draws another way. picture.leftOut() names what the
// scene is drawn without. A lost context comes back by itself.
export { live, pictureSize, type GlLive } from './live.ts';
export { deviceBytes, GlRenderer, type GlLook, type GlOptions } from './renderer.ts';
export { TooLarge } from './scene.ts';
