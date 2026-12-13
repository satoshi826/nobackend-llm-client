import { describe, expect, it } from 'vitest';
import { onUseFiles, serviceWorkerLists, type BuiltChunk } from './sw-lists';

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

  it('leaves out of precache the scripts reached only through a part only some use, which stay assets', () => {
    const chunk = (fileName: string, o: Partial<BuiltChunk> = {}): BuiltChunk => ({ fileName, isEntry: false, imports: [], dynamicImports: [], name: fileName.replace(/^assets\/|-\d+\.js$/g, ''), ...o });
    const chunks = [
      chunk('assets/main-1.js', { isEntry: true, imports: ['assets/ui-2.js'], dynamicImports: ['assets/Filer-3.js', 'assets/ModelFile.on-use-4.js'] }),
      chunk('assets/ui-2.js'),
      chunk('assets/Filer-3.js', { dynamicImports: ['assets/view-3d.on-use-5.js'] }),
      // Its imports: one of its own, and one the rest of the app has too
      chunk('assets/ModelFile.on-use-4.js', { imports: ['assets/view-3d.on-use-5.js', 'assets/ui-2.js'] }),
      chunk('assets/view-3d.on-use-5.js', { imports: ['assets/three-bits-6.js'] }),
      chunk('assets/three-bits-6.js')
    ];
    const onUse = onUseFiles(chunks);
    expect([...onUse].sort()).toEqual(['assets/ModelFile.on-use-4.js', 'assets/three-bits-6.js', 'assets/view-3d.on-use-5.js']);
    const l = serviceWorkerLists(chunks.map((c) => c.fileName), '/', onUse);
    expect(l.precache).toEqual(['/assets/Filer-3.js', '/assets/main-1.js', '/assets/ui-2.js']);
    expect(l.assets).toHaveLength(6);
  });
});
