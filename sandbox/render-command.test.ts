import { describe, expect, it } from 'vitest';
import { COMMANDS, makeShell, MemoryFs } from '../src/lib/shell';
import { renderCommand } from './render-command';
import type { Drawn, Shot } from './shell-protocol';

const GLTF = JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ extras: { render: { width: 4000, height: 3000 } } }], buffers: [{ uri: 'scene%20data.bin', byteLength: 4 }] });

async function render(line: string, files: Record<string, string>, o: { past?: Drawn['past']; sees?: boolean } = {}) {
  const asked: Shot[] = [];
  const png = new Blob(['PNG'], { type: 'image/png' });
  const draw = (s: Shot) => (asked.push(s), Promise.resolve<Drawn>(o.past ? { png, past: o.past } : { png }));
  const shell = makeShell({ commands: [...COMMANDS, renderCommand(draw, o.sees ?? false)], missing: () => undefined, limits: { stdout: 8000, stderr: 2000, buffer: 1 << 20 } });
  const fs = new MemoryFs(Object.fromEntries(Object.entries(files).map(([k, v]) => [`/w/${k}`, v])));
  const r = await shell.run(line, { fs, cwd: '/w', env: {}, signal: new AbortController().signal });
  const dec = new TextDecoder();
  return { out: dec.decode(r.stdout), err: dec.decode(r.stderr), code: r.code, asked, fs };
}

describe('render', () => {
  it("sends a .gltf with the files it names, at the size its scene keeps (within 2048 px), and writes the picture", async () => {
    const r = await render('render scene.gltf --shot Front', { 'scene.gltf': GLTF, 'scene data.bin': 'abcd' });
    expect(r.err).toBe('');
    expect(r.out).toBe('wrote /w/scene-Front.png (2048×1536 px)\n');
    expect(r.asked.map((s) => ({ ...s, files: Object.keys(s.files) }))).toEqual([{ path: 'scene.gltf', files: ['scene.gltf', 'scene data.bin'], shot: 'Front', width: 2048, height: 1536 }]);
    expect(new TextDecoder().decode(await r.fs.read('/w/scene-Front.png'))).toBe('PNG');
  });

  it("says where the scene's objects go past the picture, and, to one who sees images, that read_file shows it", async () => {
    const files = { 'scene.glb': 'glTF' };
    expect((await render('render scene.glb --size 64x48', files, { past: ['top'] })).out).toBe('wrote /w/scene.png (64×48 px), the scene going past its top edge\n');
    expect((await render('render scene.glb --size 64x48', files, { past: ['left', 'top', 'bottom'], sees: true })).out).toBe(
      'wrote /w/scene.png (64×48 px), the scene going past its left, top and bottom edges: read_file shows it to you\n'
    );
    expect((await render('render scene.glb --size 64x48', files, { past: 'all' })).out).toBe('wrote /w/scene.png (64×48 px), with none of the scene in the picture\n');
    expect((await render('render scene.glb --size 64x48', files, { sees: true })).out).toBe('wrote /w/scene.png (64×48 px): read_file shows it to you\n');
  });

  it('says what is wrong: a file the scene names that is not there, a size out of range, no scene', async () => {
    expect((await render('render scene.gltf', { 'scene.gltf': GLTF })).err).toBe('render: scene.gltf names scene data.bin: ENOENT\n');
    expect((await render('render scene.gltf --size 9000x10', { 'scene.gltf': GLTF })).err).toMatch(/^render: --size is <width>x<height>, each 16 to 2048 px\n/);
    expect((await render('render', {})).code).toBe(1);
  });
});
