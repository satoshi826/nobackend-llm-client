// glTF-Transform as a node script in the shell imports it, by its packages' names (sandbox/libraries.js names this
// module for both @gltf-transform/core and @gltf-transform/extensions): the originals' exports, bundled with what they
// import into one module the app carries (scripts/carried.ts). NodeIO reads and writes the working folder through the
// script's node:fs, which the build leaves for that node to give.
export * from '@gltf-transform/core';
export * from '@gltf-transform/extensions';
// Both name a Transform: core's is a type only, so the one a script can import is KHR_texture_transform's
export { Transform } from '@gltf-transform/extensions';
