// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImageBitmapLoader, Texture, TextureLoader } from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { withoutFetch } from './view-3d.js';

/** A .gltf of one triangle whose buffer is a data: URI, with `more` in its JSON */
function gltf(more: object = {}): ArrayBuffer {
  const bytes = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  const json = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: 36, uri: `data:application/octet-stream;base64,${Buffer.from(bytes).toString('base64')}` }],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: [{ name: 'tri', mesh: 0 }],
    scenes: [{ nodes: [0] }],
    ...more
  };
  return new TextEncoder().encode(JSON.stringify(json)).buffer;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the 3D view', () => {
  it('reads a buffer given as a data: URI without fetching it, as the sandbox lets no fetch reach one', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('refused by the CSP')));
    const loaded = await new Promise<{ scene: { getObjectByName(n: string): unknown } }>((resolve, reject) => withoutFetch(new GLTFLoader()).parse(gltf(), '/', resolve, reject));
    expect(loaded.scene.getObjectByName('tri')).toBeTruthy();
  });

  it('loads a picture a model holds as an image element does, and one beside it by fetch', async () => {
    vi.stubGlobal('self', globalThis);
    vi.stubGlobal('createImageBitmap', () => {});
    const used: string[] = [];
    vi.spyOn(TextureLoader.prototype, 'load').mockImplementation((url, onLoad) => {
      used.push(`image ${url.slice(0, 5)}`);
      const texture = new Texture<HTMLImageElement>();
      onLoad?.(texture);
      return texture;
    });
    vi.spyOn(ImageBitmapLoader.prototype, 'load').mockImplementation((url, onLoad) => {
      used.push(`fetch ${url}`);
      onLoad?.({ width: 1, height: 1, close: () => {} });
    });
    const images = [{ bufferView: 0, mimeType: 'image/png' }, { uri: 'data:image/png;base64,AAAA' }, { uri: 'paint.png' }];
    const model = gltf({ images, textures: images.map((_, source) => ({ source })), materials: images.map((_, index) => ({ pbrMetallicRoughness: { baseColorTexture: { index } } })) });
    const loaded = await new Promise<GLTF>((resolve, reject) => withoutFetch(new GLTFLoader()).parse(model, '/', resolve, reject));
    await loaded.parser.getDependencies('material');
    expect(used.sort()).toEqual(['fetch /paint.png', 'image blob:', 'image data:']);
  });
});
