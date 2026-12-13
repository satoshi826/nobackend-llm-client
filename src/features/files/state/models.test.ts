import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { resourcesOf } from './models.on-use';
import { isModel } from '../../../lib/sandbox/view-3d-options';

describe('3D models', () => {
  it('are .glb and .gltf files', () => {
    expect(['a.glb', 'b/C.GLTF'].every(isModel)).toBe(true);
    expect(['a.obj', 'glb', 'a.glb.txt'].some(isModel)).toBe(false);
  });

  it("take from a .gltf only the relative paths of its buffers and images, beside it or under it", () => {
    const gltf = {
      buffers: [{ uri: 'table.bin' }, { uri: 'data:application/octet-stream;base64,AAAA' }, { byteLength: 4 }],
      images: [{ uri: 'tex/wood%20grain.png' }, { uri: 'https://example.com/a.png' }, { uri: '../secret.png' }, { uri: '/abs.png' }, { uri: 'tex/wood%20grain.png' }]
    };
    expect(resourcesOf(JSON.stringify(gltf))).toEqual(['table.bin', 'tex/wood grain.png']);
    expect(resourcesOf('not json')).toEqual([]);
  });
});
