// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { withDataBuffers } from './view-3d.js';

/** A .gltf of one triangle whose buffer is a data: URI */
function gltf(): ArrayBuffer {
  const bytes = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  const json = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: 36, uri: `data:application/octet-stream;base64,${Buffer.from(bytes).toString('base64')}` }],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: [{ name: 'tri', mesh: 0 }],
    scenes: [{ nodes: [0] }]
  };
  return new TextEncoder().encode(JSON.stringify(json)).buffer;
}

afterEach(() => vi.unstubAllGlobals());

describe('the 3D view', () => {
  it('reads a buffer given as a data: URI without fetching it, as the sandbox lets no fetch reach one', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('refused by the CSP')));
    const loaded = await new Promise<{ scene: { getObjectByName(n: string): unknown } }>((resolve, reject) => withDataBuffers(new GLTFLoader()).parse(gltf(), '/', resolve, reject));
    expect(loaded.scene.getObjectByName('tri')).toBeTruthy();
  });
});
