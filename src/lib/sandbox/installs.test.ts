import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('virtual:carried-parts', () => ({ default: [{ id: 'three', name: 'three.js', version: '0.187.0', files: [] }] }));
const { downloadFiles, keptBytes, removeFiles } = await import('./installs.on-use');

/** The browser's caches, as far as these use them: paths kept, by cache */
function fakeCaches(held: Record<string, string[]>) {
  const stores = new Map(Object.entries(held).map(([name, paths]) => [name, new Set(paths)]));
  const pathOf = (r: string | Request) => new URL(typeof r === 'string' ? r : r.url, 'https://app.example').pathname;
  vi.stubGlobal('caches', {
    keys: async () => [...stores.keys()],
    open: async (name: string) => {
      const paths = stores.get(name) ?? new Set<string>();
      stores.set(name, paths);
      return {
        keys: async () => [...paths].map((p) => new Request(`https://app.example${p}`)),
        delete: async (r: string | Request) => paths.delete(pathOf(r))
      };
    }
  });
  return stores;
}

const FILES: [string, number][] = [
  ['lib/three@0.187.0/build/three.module.js', 1000],
  ['lib/three@0.187.0/build/three.core.js', 3000],
  ['lib/three@0.187.0/examples/jsm/Addons.js', 500]
];

afterEach(() => vi.unstubAllGlobals());

describe('the files of a carried part kept in this browser', () => {
  it('counts the bytes of the files a cache holds, by the sizes the build gave', async () => {
    fakeCaches({ 'app-shell-v3': ['/lib/three@0.187.0/build/three.core.js', '/assets/index-1.js'], 'shared-v1': ['/lib/three@0.187.0/examples/jsm/Addons.js'] });
    expect(await keptBytes(FILES)).toBe(3500);
  });

  it('counts none without caches (no secure context)', async () => {
    expect(await keptBytes(FILES)).toBe(0);
  });

  it('fetches only the files not kept, telling the size of each as it arrives', async () => {
    fakeCaches({ 'app-shell-v3': ['/lib/three@0.187.0/build/three.core.js'] });
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => (asked.push(url), new Response('x', { headers: { 'Content-Type': 'text/javascript' } })));
    const told: number[] = [];
    await downloadFiles(FILES, new AbortController().signal, (n) => told.push(n));
    expect(new Set(asked)).toEqual(new Set(['/lib/three@0.187.0/build/three.module.js', '/lib/three@0.187.0/examples/jsm/Addons.js']));
    expect(told.reduce((a, b) => a + b, 0)).toBe(1500);
  });

  it('fails on a page a host answers for a missing file, and stops when cancelled', async () => {
    fakeCaches({});
    vi.stubGlobal('fetch', async () => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } }));
    await expect(downloadFiles(FILES, new AbortController().signal, () => {})).rejects.toThrow();
    const c = new AbortController();
    c.abort();
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => (asked.push(url), new Response('x')));
    await expect(downloadFiles(FILES, c.signal, () => {})).rejects.toThrow();
    expect(asked).toEqual([]);
  });

  it('removes its files from every cache, leaving the rest', async () => {
    const stores = fakeCaches({ 'app-shell-v3': ['/lib/three@0.187.0/build/three.core.js', '/assets/index-1.js', '/lib/three@0.186.0/build/three.core.js'], 'other': ['/lib/three@0.187.0/build/three.module.js'] });
    await removeFiles(FILES);
    expect(await keptBytes(FILES)).toBe(0);
    expect([...(stores.get('app-shell-v3') ?? [])]).toEqual(['/assets/index-1.js', '/lib/three@0.186.0/build/three.core.js']);
    expect([...(stores.get('other') ?? [])]).toEqual([]);
  });
});
