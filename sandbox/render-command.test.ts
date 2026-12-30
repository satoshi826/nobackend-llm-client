import { describe, expect, it } from 'vitest';
import { COMMANDS, makeShell, MemoryFs } from '../src/lib/shell';
import { renderCommand, type RenderApp } from './render-command';
import type { BlendRequest, Drawn, DrawnBy, Shots, VideoJob } from './shell-protocol';

const GLTF = JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ extras: { render: { width: 4000, height: 3000 } } }], buffers: [{ uri: 'scene%20data.bin', byteLength: 4 }] });

const TRACED = { samples: 256, of: 256 };

/** Runs `line` on `files`; every shot comes back drawn as o.by says (all its samples by the path tracer without it) */
async function render(line: string, files: Record<string, string>, o: { past?: Drawn['past']; burnt?: Pick<Drawn, 'burnt' | 'stops'>; sees?: boolean; by?: DrawnBy; noTasks?: true; blend?: RenderApp['blend'] } = {}) {
  const started: VideoJob[] = [];
  const asked: Shots[] = [];
  const png = new Blob(['PNG'], { type: 'image/png' });
  const one: Drawn = { png, ...(o.by ?? TRACED), ...(o.past ? { past: o.past } : {}), ...o.burnt };
  const draw = (s: Shots) => (asked.push(s), Promise.resolve((s.shots ?? ['']).map(() => one)));
  const shell = makeShell({ commands: [...COMMANDS, renderCommand({ draw, blend: o.blend ?? (() => Promise.reject(new Error('none'))) }, o.sees ?? false, o.noTasks ? undefined : (v) => started.push(v))], missing: () => undefined, limits: { stdout: 8000, stderr: 2000, buffer: 1 << 20 } });
  const fs = new MemoryFs(Object.fromEntries(Object.entries(files).map(([k, v]) => [`/w/${k}`, v])));
  const r = await shell.run(line, { fs, cwd: '/w', env: {}, signal: new AbortController().signal });
  const dec = new TextDecoder();
  return { out: dec.decode(r.stdout), err: dec.decode(r.stderr), code: r.code, asked, started, fs };
}

describe('render', () => {
  it("sends a .gltf with the files it names, at the size its scene keeps (within 2048 px), and writes the picture", async () => {
    const r = await render('render scene.gltf --shot Front', { 'scene.gltf': GLTF, 'scene data.bin': 'abcd' });
    expect(r.err).toBe('');
    expect(r.out).toBe('wrote /w/scene-Front.png (2048×1536 px, path traced with 256 samples)\n');
    expect(r.asked.map((s) => ({ ...s, files: Object.keys(s.files) }))).toEqual([{ path: 'scene.gltf', files: ['scene.gltf', 'scene data.bin'], shots: ['Front'], width: 2048, height: 1536 }]);
    expect(new TextDecoder().decode(await r.fs.read('/w/scene-Front.png'))).toBe('PNG');
  });

  it("says where the scene's objects go past the picture, and, to one who sees images, that read_file shows it", async () => {
    const files = { 'scene.glb': 'glTF' };
    expect((await render('render scene.glb --size 64x48', files, { past: ['top'] })).out).toBe('wrote /w/scene.png (64×48 px, path traced with 256 samples), the scene going past its top edge\n');
    expect((await render('render scene.glb --size 64x48', files, { past: ['left', 'top', 'bottom'], sees: true })).out).toBe(
      'wrote /w/scene.png (64×48 px, path traced with 256 samples), the scene going past its left, top and bottom edges: read_file shows it to you\n'
    );
    expect((await render('render scene.glb --size 64x48', files, { past: 'all' })).out).toBe('wrote /w/scene.png (64×48 px, path traced with 256 samples), with none of the scene in the picture\n');
    expect((await render('render scene.glb --size 64x48', files, { sees: true })).out).toBe('wrote /w/scene.png (64×48 px, path traced with 256 samples): read_file shows it to you\n');
  });

  it('says that nearly all of the picture is burnt out or black, and the exposure that would suit its light', async () => {
    const files = { 'scene.glb': 'glTF' };
    expect((await render('render scene.glb --size 64x48', files, { burnt: { burnt: 'out', stops: -6.5 } })).out).toBe('wrote /w/scene.png (64×48 px, path traced with 256 samples), nearly all of it burnt out: an exposure 6.5 stops lower would suit its light\n');
    expect((await render('render scene.glb --size 64x48', files, { burnt: { burnt: 'black', stops: 1 } })).out).toBe('wrote /w/scene.png (64×48 px, path traced with 256 samples), nearly all of it black: an exposure 1 stop higher would suit its light\n');
    expect((await render('render scene.glb --size 64x48', files, { burnt: { burnt: 'black' }, by: { rasterized: '' } })).out).toContain('), nearly all of it black\n');
  });

  it('says how each picture was drawn: the samples the path tracer gave it, what gives more where the time cut them short, or what the rasterized one lacks and why', async () => {
    const files = { 'scene.glb': 'glTF' };
    const said = async (by: DrawnBy) => (await render('render scene.glb --size 64x48', files, { by })).out;
    expect(await said({ samples: 1, of: 1 })).toBe('wrote /w/scene.png (64×48 px, path traced with 1 sample)\n');
    expect(await said({ samples: 48, of: 256 })).toBe("wrote /w/scene.png (64×48 px, path traced with 48 of its 256 samples: the line's timeout allowed no more)\n");
    // By the WebGL2 path tracer: what its picture lacks is not the scene's fault
    expect(await said({ samples: 64, of: 64, webgl2: [] })).toBe('wrote /w/scene.png (64×48 px, path traced with 64 samples)\n');
    expect(await said({ samples: 40, of: 64, webgl2: ['caustics', 'dispersion'] })).toBe(
      "wrote /w/scene.png (64×48 px, path traced with 40 of its 64 samples: the line's timeout allowed no more, the scene's caustics and dispersion left out)\n"
    );
    expect(await said({ rasterized: 'this browser has no WebGPU' })).toBe('wrote /w/scene.png (64×48 px, rasterized, without shadows or refraction: this browser has no WebGPU)\n');
    expect(await said({ rasterized: '' })).toBe('wrote /w/scene.png (64×48 px, rasterized, without shadows or refraction)\n');
  });

  it('takes a .blend as the model the app makes of it, with the pictures beside it the app names, and says what is not shown', async () => {
    const given: BlendRequest['blend'][] = [];
    const blend: RenderApp['blend'] = (b) => (given.push(b), Promise.resolve(b.beside ? { glb: new TextEncoder().encode('glTF'), lost: 'Not shown: a' } : { beside: ['../tex/wood.png', 'gone.png'] }));
    const r = await render('render in/scene.blend --size 64x48', { 'in/scene.blend': 'BLENDER', 'tex/wood.png': 'PNG' }, { blend });
    expect(r.err).toBe('render: Not shown: a\n');
    expect(r.out).toBe('wrote /w/in/scene.png (64×48 px, path traced with 256 samples)\n');
    expect(given.map((b) => b.beside && Object.keys(b.beside))).toEqual([undefined, ['../tex/wood.png']]);
    expect(r.asked.map((s) => [s.path, Object.keys(s.files)])).toEqual([['model.glb', ['model.glb']]]);
    expect((await render('render scene.blend', { 'scene.blend': '' }, { blend: () => Promise.reject(new Error('this .blend could not be read')) })).err).toBe('render: scene.blend: this .blend could not be read\n');
  });

  it("draws a .blend in the shape of its scene, no larger than a picture is where nothing is asked", async () => {
    const json = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ extras: { render: { width: 1920, height: 1080 } } }] }).padEnd(120));
    const glb = new Uint8Array(20 + json.length);
    const view = new DataView(glb.buffer);
    [0x46546c67, 2, glb.length, json.length, 0x4e4f534a].forEach((x, i) => view.setUint32(i * 4, x, true));
    glb.set(json, 20);
    const r = await render('render scene.blend', { 'scene.blend': '' }, { blend: () => Promise.resolve({ glb, lost: '' }) });
    expect(r.asked.map((s) => [s.width, s.height])).toEqual([[1280, 720]]);
  });

  it('draws several shots at once, one picture each', async () => {
    const r = await render('render scene.glb --shot front,side,back --size 64x48', { 'scene.glb': 'glTF' });
    expect(r.out).toBe('wrote /w/scene-front.png (64×48 px, path traced with 256 samples)\nwrote /w/scene-side.png (64×48 px, path traced with 256 samples)\nwrote /w/scene-back.png (64×48 px, path traced with 256 samples)\n');
    expect(r.asked.map((s) => s.shots)).toEqual([['front', 'side', 'back']]);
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

describe('render --frames', () => {
  /** A scene of two cameras and clips that key these node properties at these times */
  const film = (clips: { name?: string; path?: string; node?: number; from?: number; to?: number; pointer?: string; extras?: unknown }[], extras: unknown = {}) => ({
    'film.gltf': JSON.stringify({
      asset: { version: '2.0' },
      scenes: [{ extras }],
      cameras: [{ type: 'perspective', perspective: { yfov: 0.6, znear: 0.1 } }],
      nodes: [{ name: 'Wide', camera: 0 }, { name: 'Close', camera: 0 }, { name: 'Ball' }],
      accessors: clips.map((c) => ({ min: [c.from ?? 0], max: [c.to ?? 2] })),
      animations: clips.map((c, i) => ({
        ...(c.name ? { name: c.name } : {}),
        samplers: [{ input: i, output: 0 }],
        channels: [{ sampler: 0, target: c.pointer ? { path: 'pointer', extensions: { KHR_animation_pointer: { pointer: c.pointer } } } : { node: c.node ?? 2, path: c.path ?? 'translation' } }],
        ...(c.extras ? { extras: c.extras } : {})
      }))
    })
  });
  const RUN = 'render film.gltf --frames all -o fly.mp4';
  const start = async (args: string, files: Record<string, string>) => (await render(`render film.gltf ${args} &`, files));

  it('takes the whole animation at 24 fps, 1280×720 and 16 samples, through the first camera, as it was asked for, and draws nothing in the line', async () => {
    const r = await start('--frames all -o fly.mp4', film([{ to: 2 }]));
    expect(r).toMatchObject({ out: '', err: '', code: 0, asked: [] });
    expect(r.started.map(({ files, ...v }) => ({ ...v, files: Object.keys(files) }))).toEqual([{ title: RUN, path: 'film.gltf', files: ['film.gltf'], out: '/w/fly.mp4', width: 1280, height: 720, samples: 16, from: 0, to: 48, fps: 24 }]);
  });

  it("follows the scene's own size, rate and active clip, with even sides, and what the line asks before them", async () => {
    const files = film([{ name: 'walk', extras: { length: 1.5 } }, { name: 'run', to: 3 }], { render: { width: 641, height: 361 }, animation: { fps: 30, active: 0 } });
    expect((await start('--frames all -o a.mp4', files)).started[0]).toMatchObject({ width: 640, height: 360, fps: 30, clip: 'walk', from: 0, to: 45 });
    expect((await start('--frames 10-19 --fps 12.5 --clip run --samples 64 --size 101x51 --shot Close -o a.mp4', files)).started[0]).toMatchObject({ width: 100, height: 50, fps: 12.5, clip: 'run', samples: 64, from: 10, to: 19, shot: 'Close' });
  });

  it('plays clips together that move different things, and asks which one where they move the same', async () => {
    expect((await start('--frames all -o a.mp4', film([{ to: 1 }, { path: 'rotation', from: 0.5, to: 4 }]))).started[0]).toMatchObject({ from: 0, to: 96 });
    expect((await start('--frames all -o a.mp4', film([{ name: 'a' }, { name: 'b' }]))).err).toBe('render: film.gltf: its clips move the same things, so only one can be played: choose it with --clip (a, b)\n');
    const glows = [{ name: 'a', pointer: '/materials/0/emissiveFactor' }, { name: 'b', pointer: '/materials/0/emissiveFactor' }];
    expect((await start('--frames all -o a.mp4', film(glows))).err).toMatch(/its clips move the same things/);
  });

  it('refuses before anything starts: no &, a file there already, no folder, no .mp4, no such camera or clip, no animation, too many frames', async () => {
    const files = { ...film([{ name: 'a' }]), 'old.mp4': 'x' };
    expect((await render(RUN, files)).err).toBe('render: a video takes longer than a line may run: put & after this command, and it goes on as a task\n');
    expect((await render(`${RUN} &`, files, { noTasks: true })).err).toBe('render: a task can only be started by the model of a chat\n');
    for (const [args, why] of [
      ['-o a.png', /only a video goes on in the background/],
      ['--frames all -o old.mp4', /\/w\/old\.mp4 is there already, and a task replaces no file/],
      ['--frames all -o out/a.mp4', /\/w\/out: no such folder/],
      ['--frames all', /-o names the video to make/],
      ['--frames all --shot Top -o a.mp4', /has no camera called Top: its cameras are Wide, Close/],
      ['--frames all --clip b -o a.mp4', /no clip called b: its clips are a/],
      ['--frames 0-5000 -o a.mp4', /3000 frames at most/],
      ['--frames 5-2 -o a.mp4', /--frames is all, or/],
      ['--fps 30 -o a.mp4', /--fps is a video's: give --frames too/]
    ] as const) {
      const r = await start(args, files);
      expect(r.err, args).toMatch(why);
      expect(r.started, args).toEqual([]);
    }
    expect((await start('--frames all -o a.mp4', film([]))).err).toMatch(/it has no animation/);
    expect((await start('--frames all -o a.mp4', film([{ to: 500 }]))).err).toMatch(/12001 frames at 24 fps, and a video 3000 at most/);
  });
});
