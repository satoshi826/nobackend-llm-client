import 'fake-indexeddb/auto';
import { signal } from '@preact/signals';
import { describe, expect, it, vi } from 'vitest';
import * as fdb from '../../../lib/db/files';
import { modelView, resourcesOf, saveGltf } from './models.on-use';
import type { Viewing } from '../../../lib/scene/view-light';
import { isModel } from '../../../lib/sandbox/view-3d-options';

// The page itself is the sandbox's: here only what goes to it and comes back
vi.mock('../../../lib/sandbox/view-3d.on-use', async (original) => ({
  ...(await original<typeof import('../../../lib/sandbox/view-3d.on-use')>()),
  orbitPage: (_model: unknown, _look: unknown, _sunInFile: boolean, page: object) => Promise.resolve({ html: '', page })
}));

describe('3D models', () => {
  it('are .glb, .gltf and .blend files', () => {
    expect(['a.glb', 'b/C.GLTF', 'c.blend'].every(isModel)).toBe(true);
    expect(['a.obj', 'glb', 'a.glb.txt', 'a.blend1'].some(isModel)).toBe(false);
  });

  it("take from a .gltf only the relative paths of its buffers and images, beside it or under it", () => {
    const gltf = {
      buffers: [{ uri: 'table.bin' }, { uri: 'data:application/octet-stream;base64,AAAA' }, { byteLength: 4 }],
      images: [{ uri: 'tex/wood%20grain.png' }, { uri: 'https://example.com/a.png' }, { uri: '../secret.png' }, { uri: '/abs.png' }, { uri: 'tex/wood%20grain.png' }]
    };
    expect(resourcesOf(JSON.stringify(gltf))).toEqual(['table.bin', 'tex/wood grain.png']);
    expect(resourcesOf('not json')).toEqual([]);
  });

  it('write none of a .gltf and the files it names when one is too large', async () => {
    const gltf = new Blob(['{}'], { type: 'model/gltf+json' });
    const f = await fdb.storeBytes({ id: 'm0', mime: gltf.type, origin: { kind: 'made' }, folder: 'Big/', name: 'a.gltf' }, gltf, false);
    const saved = saveGltf(f, '{"asset":{}}', { 'a.bin': new Uint8Array(4), 'wood.png': new Uint8Array(fdb.MAX_FILE_BYTES + 1) }, false, 0);
    await expect(saved).rejects.toThrow('Big/wood.png');
    expect((await fdb.listFiles()).filter((x) => x.path.startsWith('Big/')).map((x) => [x.path, x.bytes])).toEqual([['Big/a.gltf', 2]]);
  });

  it('answer a picture still asked of a view that is gone, with none', async () => {
    const gltf = new Blob([JSON.stringify({ asset: { version: '2.0' }, scenes: [{ nodes: [] }] })], { type: 'model/gltf+json' });
    const f = await fdb.storeBytes({ id: 'm1', mime: gltf.type, origin: { kind: 'made' }, folder: '', name: 'a.gltf' }, gltf, false);
    const heard = vi.fn();
    const { page } = await modelView(f, { label: '', ground: ['', ''] }, signal<Viewing>({ play: { clip: 0, playing: false, time: 0, since: 0 } }), heard);
    const gone = page.tell?.(() => {});
    expect(heard).not.toHaveBeenCalled();
    gone?.();
    expect(heard).toHaveBeenCalledWith({ type: 'picture', picture: null });
  });
});
