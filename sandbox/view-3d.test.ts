// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, ImageBitmapLoader, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, Texture, TextureLoader, Vector3 } from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { facing, under, viewOf, withOwn, withoutFetch, type From } from './view-3d.js';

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

  const from = (view: string): From => {
    const v = viewOf(view, []);
    if (!('from' in v)) throw new Error('a camera');
    return v;
  };
  it("draws by what a .blend's model says beyond glTF: an area light, a lamp's radius, the light under a surface", async () => {
    const lights = [
      { type: 'spot', intensity: 100, spot: { outerConeAngle: Math.PI / 2 }, extras: { area: { shape: 'RECTANGLE', size: 2, sizeY: 0.5, normalize: true } } },
      { type: 'point', intensity: 10, extras: { radius: 0.2 } }
    ];
    const model = gltf({
      extensionsUsed: ['KHR_lights_punctual'],
      extensions: { KHR_lights_punctual: { lights } },
      materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 0.5, 0.25, 1] }, extras: { subsurface: { weight: 0.8, radius: [0.1, 0.05, 0.025] } } }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
      nodes: [{ name: 'tri', mesh: 0 }, { name: 'panel', extensions: { KHR_lights_punctual: { light: 0 } } }, { name: 'lamp', extensions: { KHR_lights_punctual: { light: 1 } } }],
      scenes: [{ nodes: [0, 1, 2] }]
    });
    const { scene } = await withOwn(await new Promise<GLTF>((resolve, reject) => withoutFetch(new GLTFLoader()).parse(model, '/', resolve, reject)));
    const found: Record<string, unknown>[] = [];
    scene.traverse((x) => found.push(Object.fromEntries(Object.entries(x))));
    // The spot is out, and under it a rectangle as large shines what it did straight ahead: 100 cd over 1 m²
    const area = found.find((x) => x.isRectAreaLight);
    expect([area?.width, area?.height, area?.intensity]).toEqual([2, 0.5, expect.closeTo(100)]);
    expect(found.find((x) => x.isSpotLight)?.intensity).toBe(0);
    expect(found.find((x) => x.isPointLight)?.radius).toBe(0.2);
    // The light under the surface: none for three.js, for the path tracer a solid that takes red within 0.1 m and scatters to the surface's colour
    const tri = scene.getObjectByName('tri');
    const material = tri instanceof Mesh && tri.material instanceof MeshStandardMaterial ? tri.material : undefined;
    const taken = (): unknown => material && Reflect.get(material, 'transmission');
    expect(taken() ?? 0).toBe(0);
    under(scene, true);
    expect(taken()).toBe(0.8);
    // (lighter inside than the surface's 1, 0.5, 0.25: the surface sends light back in)
    expect(material && [Reflect.get(material, 'attenuationDistance'), material.userData.scatterColor]).toEqual([0.1, [1, expect.closeTo(0.713, 2), expect.closeTo(0.453, 2)]]);
    under(scene, false);
    expect(taken()).toBe(0);
  });

  it('looks from degrees as from the side they name, and through a camera by its name in the file', () => {
    for (const [side, degrees] of [['front', '0,0'], ['right', '90,0'], ['back', '180,0'], ['left', '-90, 0'], ['top', '0,90'], ['bottom', '0,-90']] as const)
      for (const k of ['from', 'up'] as const) from(degrees)[k].forEach((x, i) => expect(x).toBeCloseTo(from(side)[k][i] ?? NaN));
    const hero = new PerspectiveCamera();
    hero.name = 'Hero_shot';
    hero.userData.name = 'Hero shot';
    expect(viewOf('Hero shot', [hero])).toEqual({ camera: hero });
    expect(() => viewOf('hero', [hero])).toThrow('give front, right, back, left, top, bottom, two numbers of degrees such as "45,30" (round from the front to the right, then up), or a camera of the file (Hero shot)');
  });

  it('faces one object from a side, whatever stands before it, with its width and height as seen', () => {
    const scene = new Scene();
    const lamp = new Mesh(new BoxGeometry(1, 2, 3));
    lamp.position.set(5, 1, 0);
    const wall = new Mesh(new BoxGeometry(1, 1, 1));
    wall.position.set(20, 0, 0);
    scene.add(lamp, wall);
    const { camera, size } = facing(scene, lamp, from('right'));
    expect([size.x, size.y]).toEqual([expect.closeTo(3), expect.closeTo(2)]);
    camera.updateMatrixWorld(true);
    const middle = new Vector3(5, 1, 0).applyMatrix4(camera.matrixWorldInverse);
    expect([middle.x, middle.y]).toEqual([expect.closeTo(0), expect.closeTo(0)]);
    // The wall between them is before the camera too
    expect(camera.position.x).toBeGreaterThan(20.5);
    expect(() => facing(new Scene(), new Scene(), from('front'))).toThrow('holds nothing to draw');
  });
});
