import { describe, expect, it } from 'vitest';
import { serviceWorkerLists } from './sw-lists';

describe('serviceWorkerLists', () => {
  it('precaches the app but never a carried library, and lists each library once by its folder or file', () => {
    const files = [
      'index.html',
      'assets/index-1.js',
      'assets/a-2.css',
      'assets/i-3.woff2',
      'assets/tags-4.json',
      'lib/three@0.187.0/build/three.module.js',
      'lib/three@0.187.0/examples/jsm/controls/OrbitControls.js',
      'lib/gltf-transform-ab12.js'
    ];
    const l = serviceWorkerLists(files, '/');
    expect(l.precache).toEqual(['/assets/a-2.css', '/assets/i-3.woff2', '/assets/index-1.js']);
    expect(l.assets).toEqual(['/assets/a-2.css', '/assets/i-3.woff2', '/assets/index-1.js', '/assets/tags-4.json']);
    expect(l.libs).toEqual(['/lib/gltf-transform-ab12.js', '/lib/three@0.187.0/']);
  });
});
