import { afterEach, describe, expect, it, vi } from 'vitest';
import LIBRARIES from '../../../sandbox/libraries.json';

vi.mock('virtual:carried', () => ({ default: { gltfTransform: 'lib/gltf-transform-1.js', view3d: 'lib/view-3d-1.js', pathtracer: 'lib/pathtracer-1.js' } }));
const { libraryBlob } = await import('./carried');
const { parseShots, parseViews } = await import('./view-3d.on-use');

afterEach(() => vi.unstubAllGlobals());

describe('the files of carried libraries', () => {
  it("hands over only a listed library's .js files at its version and in its folders, from the app's own files", async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => (asked.push(url), new Response('export {}', { headers: { 'Content-Type': 'text/javascript' } })));
    const at = `three@${LIBRARIES.three.version}/`;
    const b = await libraryBlob(`${at}examples/jsm/controls/OrbitControls.js`);
    expect(b?.type).toBe('text/javascript');
    expect(asked).toEqual([`/lib/${at}examples/jsm/controls/OrbitControls.js`]);
    for (const path of ['three@0.1.0/build/three.module.js', `${at}src/Three.js`, `${at}build/../package.json`, `${at}build/three.cjs`, 'lodash@4.0.0/lodash.js', `${at}build//three.module.js`]) expect(await libraryBlob(path)).toBeNull();
    expect(asked).toHaveLength(1);
  });

  it('says none for a file the build does not have, and fails on anything else', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
    expect(await libraryBlob(`three@${LIBRARIES.three.version}/build/nope.js`)).toBeNull();
    // The app's page, as a host answers an unknown path
    vi.stubGlobal('fetch', async () => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } }));
    await expect(libraryBlob(`three@${LIBRARIES.three.version}/build/three.module.js`)).rejects.toThrow();
  });
});

describe('what the 3D view sends back', () => {
  it('takes the image only as a data: URL of a picture, and the rest as text', () => {
    const r = parseViews(JSON.stringify({ image: 'data:image/webp;base64,AAAA', report: 'R', missing: ['a.bin', 3] }));
    expect(r.image?.type).toBe('image/webp');
    expect(r).toMatchObject({ report: 'R', missing: ['a.bin'] });
    expect(parseViews(JSON.stringify({ image: 'javascript:alert(1)', report: 'R', error: 'no WebGL' }))).toEqual({ report: 'R', missing: [], error: 'no WebGL' });
    expect(parseViews('not json').error).toBe('the 3D view sent back something else');
  });

  it("takes a scene's shots as PNGs with how each was drawn, or the reason it gives for none", () => {
    const image = 'data:image/png;base64,AAAA';
    const shots = parseShots(JSON.stringify({ shots: [{ image, samples: 48.5, of: 256, past: ['top', 'nowhere'] }, { image, rasterized: 'no WebGPU', samples: 0 }, { image, samples: 300, of: 'many', burnt: 'out', stops: -6.5 }, { image, samples: 1, burnt: 'grey', stops: 2 }] }));
    expect(shots).toMatchObject([{ samples: 48, of: 256, past: ['top'] }, { rasterized: 'no WebGPU' }, { samples: 300, of: 300, burnt: 'out', stops: -6.5 }, { samples: 1 }]);
    expect(typeof shots === 'string' || shots[3]).not.toHaveProperty('burnt');
    expect(typeof shots === 'string' ? [] : shots.map((s) => s.png.type)).toEqual(['image/png', 'image/png', 'image/png', 'image/png']);
    expect(parseShots(JSON.stringify({ shots: [{ image, rasterized: 'x'.repeat(500) }] }))).toMatchObject([{ rasterized: 'x'.repeat(200) }]);
    // What the WebGL2 path tracer left out: only what it can name
    expect(parseShots(JSON.stringify({ shots: [{ image, samples: 40, of: 64, webgl2: ['dispersion', 'shadows', 'caustics'] }, { image, samples: 64, of: 64, webgl2: [] }, { image, rasterized: 'slow', webgl2: [] }] }))).toEqual([
      expect.objectContaining({ samples: 40, webgl2: ['caustics', 'dispersion'] }),
      expect.objectContaining({ samples: 64, webgl2: [] }),
      expect.not.objectContaining({ webgl2: [] })
    ]);
    expect(parseShots(JSON.stringify({ error: 'the scene has no camera' }))).toBe('the scene has no camera');
    for (const none of ['not json', '{}', JSON.stringify({ shots: [] }), JSON.stringify({ shots: [{ image }, { image: 'data:image/webp;base64,AAAA' }] })]) expect(parseShots(none)).toBe('the 3D view sent back no picture');
  });
});
