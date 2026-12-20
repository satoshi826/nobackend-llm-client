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

  it('draws several shots at once, one picture each', async () => {
    const r = await render('render scene.glb --shot front,side,back --size 64x48', { 'scene.glb': 'glTF' });
    expect(r.out).toBe('wrote /w/scene-front.png (64×48 px)\nwrote /w/scene-side.png (64×48 px)\nwrote /w/scene-back.png (64×48 px)\n');
    expect(r.asked.map((s) => s.shot)).toEqual(['front', 'side', 'back']);
    expect((await render('render scene.glb --shot front,side -o a.png', { 'scene.glb': 'glTF' })).err).toMatch(/^render: -o names the picture of one shot/);
  });

  it('names the camera and the field that glTF refuses, and why, before drawing', async () => {
    const scene = (cameras: unknown[]) => ({ 'scene.gltf': JSON.stringify({ asset: { version: '2.0' }, cameras }) });
    const err = async (cameras: unknown[]) => (await render('render scene.gltf', scene(cameras))).err;
    expect(await err([{ name: 'Front', type: 'perspective', yfov: 0.6, znear: 0.1 }])).toBe(
      'render: scene.gltf: camera 0 "Front" has no "perspective" object: yfov, znear and, if it has them, zfar and aspectRatio go in it, as "perspective": { … } (yfov, znear are on the camera itself)\n'
    );
    expect(await err([{ type: 'perspective', perspective: { yfov: 0.6, znear: 0.1 } }, { name: 'Top', type: 'orthographic', orthographic: { xmag: 1, ymag: 1, znear: 0, zfar: 0 } }])).toBe(
      'render: scene.gltf: camera 1 "Top": orthographic.zfar is 0: it must be farther than znear\n'
    );
    expect(await err([{ type: 'perspective', perspective: { yfov: 40, znear: 0 } }])).toBe('render: scene.gltf: camera 0: perspective.znear is 0: it must be a distance above 0\n');
  });

  it('says what is wrong: a file the scene names that is not there, a size out of range, no scene', async () => {
    expect((await render('render scene.gltf', { 'scene.gltf': GLTF })).err).toBe('render: scene.gltf names scene data.bin: ENOENT\n');
    expect((await render('render scene.gltf --size 9000x10', { 'scene.gltf': GLTF })).err).toMatch(/^render: --size is <width>x<height>, each 16 to 2048 px\n/);
    expect((await render('render', {})).code).toBe(1);
  });
});
