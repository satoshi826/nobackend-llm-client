// render: a scene (.gltf, .glb or .blend) drawn through its cameras into PNGs, added to the shell's commands by its worker
// (shell-host.ts) as gltf-transform is. It reads the scene and the files a .gltf names through the shell's
// filesystem, and the app draws its shots with the 3D view (src/lib/sandbox/view-3d.on-use.ts, sandbox/view-3d.js),
// lit and finished as the scene editor's preview has it: by the path tracer where the browser can run it, as far as
// the line's time goes, else by three.js, and it says which. What it writes comes back as the line's change. With
// --frames and an & it takes the scene as it is for a video of its animation, which the app makes once the line has
// ended (the files feature's render task).
import type { Command, CommandContext } from '../src/lib/shell/types';
import { errno, resolvePath, strerror } from '../src/lib/shell/args';
import { finiteOf, isOneOf, isRecord } from '../src/lib/parse';
import { FPS_MAX, FRAMES_MAX, PICTURE_MAX, SAMPLES_MAX, VIDEO_SAMPLES, type BlendMade, type BlendRequest, type Drawn, type DrawnBy, type Shots, type VideoJob } from './shell-protocol';

/** A video's size and frames a second, where nothing else is asked */
const VIDEO_SIZE = [1280, 720] as const;
const VIDEO_FPS = 24;

const USAGE = `render <scene.gltf|scene.glb|scene.blend> [--shot <camera>[,<camera>…]] [--size <width>x<height>] [-o <out.png>]
       render <scene> --frames all|<first>-<last> [--fps <n>] [--clip <name>] [--samples <n>] [--shot <camera>] [--size <width>x<height>] -o <out.mp4> &`;
const SUMMARY = "draw a scene through its cameras into PNGs, path traced where the browser can and rasterized elsewhere, lit as the scene editor's preview";
const VIDEO_HELP = `With --frames and an & after it, it makes an H.264 video of the scene's animation instead, as a task that goes on after the line and after your answer: you are told when it ends (jobs lists the tasks, kill <n> stops one).
  --frames   the frames, both ends in it; frame n is n / fps seconds into the animation. all: from its first key to its last
  --fps      frames a second (default: the scene's, else ${VIDEO_FPS})
  --clip     the one clip to play (default: the scene's active one, else all of them together)
  --samples  samples a pixel (default ${VIDEO_SAMPLES}; more where dim or glossy places shimmer, at as many times the time)
  --size     default: the scene's own, else ${VIDEO_SIZE.join('x')}; a frame of ${VIDEO_SIZE.join('x')} takes a second or two on a fast laptop, one of half its sides half of that
What the scene editor animates is played: objects and cameras, morphs and skins, materials (KHR_animation_pointer), lights and the camera's lens.`;

/** What the app does for it: draws the shots; makes the model a .blend is drawn as, or names the files beside it that it needs */
export interface RenderApp {
  draw(shots: Shots): Promise<Drawn[]>;
  blend(b: BlendRequest['blend']): Promise<BlendMade>;
}

/**
 * sees: the one the output is for sees images, so it is told read_file shows the picture. start: takes a video to make
 * once the line has ended (none: this line can start no task)
 */
export function renderCommand(app: RenderApp, sees: boolean, start?: (video: VideoJob) => void): Command {
  const fails = (ctx: CommandContext) => async (why: string) => {
    await ctx.stderr.write(`render: ${why}\n`);
    return 1;
  };
  return {
    name: 'render',
    summary: SUMMARY,
    usage: USAGE,
    ownHelp: true,
    async run(ctx) {
      const fail = fails(ctx);
      if (ctx.argv[1] === '--help') {
        await ctx.stdout.write(`Usage: ${USAGE}\n${SUMMARY}\n${start ? `\n${VIDEO_HELP}\n` : ''}`);
        return 0;
      }
      const a = argsOf(ctx.argv.slice(1));
      if (typeof a === 'string') return fail(`${a}\nusage: ${USAGE}`);
      if (a.video) return fail(start ? 'a video takes longer than a line may run: put & after this command, and it goes on as a task' : 'a video can only be started by the model of a chat');
      const scene = await sceneOf(ctx, a.scene, app);
      if (typeof scene === 'string') return fail(scene);
      const { name, files, json, lost } = scene;
      if (lost) await ctx.stderr.write(`render: ${lost}\n`);
      const [width, height] = a.size ?? (json && /\.gltf$/i.test(name) ? sizeOf(json) : ofBlend(a.scene, json)) ?? [1280, 960];
      // The shots are drawn together (the scene is read and made ready once), each into a picture of its own
      let drawn: Drawn[];
      try {
        drawn = await app.draw({ path: name, files, width, height, ...(a.shots ? { shots: a.shots } : {}) });
      } catch (e) {
        return fail(e instanceof Error ? e.message : String(e));
      }
      for (const [i, shot] of (a.shots ?? [undefined]).entries()) {
        const picture = drawn[i];
        if (!picture) return fail(`${shot ?? a.scene}: no picture came back`);
        const out = resolvePath(ctx.cwd, a.out ?? `${a.scene.replace(/\.(gltf|glb|blend)$/i, '')}${shot ? `-${shot}` : ''}.png`);
        const said = `wrote ${out} (${width}×${height} px, ${howOf(picture)})${pastOf(picture.past)}${burntOf(picture)}${sees ? ': read_file shows it to you' : ''}`;
        const code = await write(ctx, out, new Uint8Array(await picture.png.arrayBuffer()), said);
        if (code) return code;
      }
      return 0;
    },
    async background(ctx) {
      const fail = fails(ctx);
      const a = argsOf(ctx.argv.slice(1));
      if (typeof a === 'string') return fail(`${a}\nusage: ${USAGE}`);
      if (!start) return fail('a task can only be started by the model of a chat');
      if (!a.video) return fail('only a video goes on in the background: give --frames, or run this without &');
      if (!a.out || !/\.mp4$/i.test(a.out)) return fail('-o names the video to make, a new .mp4 file');
      const out = resolvePath(ctx.cwd, a.out);
      const there = async (path: string) => (await ctx.fs.stat(path).catch(() => null))?.kind;
      if (await there(out)) return fail(`${out} is there already, and a task replaces no file: give another name, or remove it first`);
      const dir = out.slice(0, out.lastIndexOf('/')) || '/';
      if ((await there(dir)) !== 'dir') return fail(`${dir}: no such folder`);
      const scene = await sceneOf(ctx, a.scene, app);
      if (typeof scene === 'string') return fail(scene);
      const { name, files, json, lost } = scene;
      if (lost) await ctx.stderr.write(`render: ${lost}\n`);
      if (!json) return fail(`${a.scene}: its JSON could not be read`);
      const shot = a.shots?.[0];
      const cameras = cameraNames(json);
      if (!cameras.length) return fail(`${a.scene} has no camera`);
      if (shot !== undefined && !cameras.includes(shot)) return fail(`${a.scene} has no camera called ${shot}: its cameras are ${cameras.filter(Boolean).join(', ')}`);
      const played = playedOf(json, a.video);
      if (typeof played === 'string') return fail(`${a.scene}: ${played}`);
      // H.264 has no odd sides
      const [width, height] = even(a.size ?? ofBlend(a.scene, json) ?? sizeOf(json) ?? VIDEO_SIZE);
      start({ title: ctx.argv.join(' '), path: name, files, out, width, height, samples: a.video.samples ?? VIDEO_SAMPLES, ...played, ...(shot === undefined ? {} : { shot }) });
      return 0;
    }
  };
}

/**
 * The scene's file, and those a .gltf names, by their paths beside it, with its JSON (none: a .glb whose JSON could not
 * be read); a .blend as the model made of it, and what that is without; or what is wrong
 */
async function sceneOf(ctx: CommandContext, scene: string, app: RenderApp): Promise<{ name: string; files: Record<string, Uint8Array>; json?: Record<string, unknown>; lost?: string } | string> {
  const path = resolvePath(ctx.cwd, scene);
  let name = path.slice(path.lastIndexOf('/') + 1);
  const dir = path.slice(0, path.lastIndexOf('/') + 1);
  const files: Record<string, Uint8Array> = {};
  try {
    files[name] = await ctx.fs.read(path);
  } catch (e) {
    return `${scene}: ${errno(e) ?? String(e)}`;
  }
  let lost: string | undefined;
  if (/\.blend$/i.test(name)) {
    const file = files[name] ?? new Uint8Array();
    delete files[name];
    try {
      let made = await app.blend({ file });
      if ('beside' in made) {
        const beside: Record<string, Uint8Array> = {};
        for (const at of made.beside) {
          const there = await ctx.fs.read(resolvePath(dir, at)).catch(() => undefined);
          if (there) beside[at] = there;
        }
        made = await app.blend({ file, beside });
      }
      if ('beside' in made) return `${scene}: the files it names could not be read`;
      lost = made.lost;
      name = 'model.glb';
      files[name] = made.glb;
    } catch (e) {
      return `${scene}: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  const gltf = /\.gltf$/i.test(name);
  if (!gltf && !/\.glb$/i.test(name)) return `${scene}: not a .gltf, .glb or .blend`;
  const json = gltf ? jsonOf(files[name]) : glbJsonOf(files[name]);
  // A camera three cannot read fails deep in its loader: what is wrong is said here, by the camera's name
  const wrong = json && camerasWrong(json);
  if (wrong) return `${scene}: ${wrong}`;
  if (!gltf) return { name, files, ...(json ? { json } : {}), ...(lost ? { lost } : {}) };
  if (!json) return `${scene}: not a .gltf (its JSON could not be read)`;
  for (const uri of urisOf(json)) {
    try {
      files[uri] = await ctx.fs.read(resolvePath(dir, uri));
    } catch (e) {
      return `${scene} names ${uri}: ${errno(e) ?? String(e)}`;
    }
  }
  return { name, files, json };
}

const even = ([w, h]: readonly [number, number]): [number, number] => [w - (w % 2), h - (h % 2)];

/**
 * How the picture was drawn, after its size. Fewer samples than the scene asks for name what gives more; what
 * three.js's picture lacks, or what the WebGL2 path tracer left out of the scene, is said, so it is not taken for the
 * scene's fault
 */
function howOf(drawn: DrawnBy): string {
  if ('rasterized' in drawn) return `rasterized, without shadows or refraction${drawn.rasterized ? `: ${drawn.rasterized}` : ''}`;
  const { samples, of, webgl2 } = drawn;
  const how = samples < of ? `path traced with ${samples} of its ${of} samples: the line's timeout allowed no more` : `path traced with ${samples} sample${samples === 1 ? '' : 's'}`;
  return webgl2?.length ? `${how}, the scene's ${webgl2.join(' and ')} left out` : how;
}

/** That nearly all of the picture is burnt out or black, as a clause, with the exposure that would suit its light; nothing otherwise */
function burntOf({ burnt, stops }: Drawn): string {
  if (!burnt) return '';
  const suits = stops === undefined ? '' : `: an exposure ${Math.abs(stops)} stop${Math.abs(stops) === 1 ? '' : 's'} ${stops < 0 ? 'lower' : 'higher'} would suit its light`;
  return `, nearly all of it ${burnt === 'out' ? 'burnt out' : 'black'}${suits}`;
}

/** Where the scene's objects fall outside the picture, as a clause after its size; nothing when all are in it */
function pastOf(past: Drawn['past']): string {
  if (past === undefined) return '';
  if (past === 'all') return ', with none of the scene in the picture';
  const edges = past.length > 1 ? `${past.slice(0, -1).join(', ')} and ${past.at(-1)} edges` : `${past[0]} edge`;
  return `, the scene going past its ${edges}`;
}

/** Write the picture, then print `said` */
async function write(ctx: CommandContext, out: string, data: Uint8Array, said: string): Promise<number> {
  try {
    await ctx.fs.write(out, data);
  } catch (e) {
    await ctx.stderr.write(`render: ${out}: ${errno(e) ? strerror(e) : String(e)}\n`);
    return 1;
  }
  await ctx.stdout.write(`${said}\n`);
  return 0;
}

interface Args {
  scene: string;
  /** The cameras to draw through, in order (none: the scene's first) */
  shots?: string[];
  size?: [number, number];
  out?: string;
  /** A video, not pictures */
  video?: VideoArgs;
}

interface VideoArgs {
  /** The first frame and the last (none: all) */
  range?: [number, number];
  fps?: number;
  clip?: string;
  samples?: number;
}

const VIDEO_ONLY = ['--fps', '--clip', '--samples'] as const;

/** The arguments, or what is wrong with them */
function argsOf(argv: string[]): Args | string {
  const loose: string[] = [];
  const a: Partial<Args> = {};
  const video: VideoArgs = {};
  let frames = false;
  let alone: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    const value = argv[i + 1];
    if (arg === '--shot' || arg === '--size' || arg === '-o') {
      if (value === undefined) return `${arg} needs a value`;
      i++;
      if (arg === '--shot') {
        a.shots = value.split(',').map((s) => s.trim());
        if (a.shots.some((s) => !s)) return '--shot takes camera names, separated by commas';
      }
      else if (arg === '-o') a.out = value;
      else {
        const m = /^(\d+)x(\d+)$/.exec(value);
        const w = Number(m?.[1]);
        const h = Number(m?.[2]);
        if (!m || w < 16 || h < 16 || w > PICTURE_MAX || h > PICTURE_MAX) return `--size is <width>x<height>, each 16 to ${PICTURE_MAX} px`;
        a.size = [w, h];
      }
    } else if (arg === '--frames') {
      i++;
      const m = /^(\d+)-(\d+)$/.exec(value ?? '');
      const [first, last] = [Number(m?.[1]), Number(m?.[2])];
      if (value !== 'all' && !(m && first <= last)) return '--frames is all, or the first and the last frame: 0-239';
      if (m && last - first >= FRAMES_MAX) return `a video has ${FRAMES_MAX} frames at most`;
      if (m) video.range = [first, last];
      frames = true;
    } else if (isOneOf(VIDEO_ONLY, arg)) {
      if (value === undefined) return `${arg} needs a value`;
      i++;
      alone ??= arg;
      const n = Number(value);
      if (arg === '--clip') video.clip = value;
      else if (arg === '--fps') {
        if (!(n >= 1 && n <= FPS_MAX)) return `--fps is 1 to ${FPS_MAX}`;
        video.fps = n;
      } else {
        if (!Number.isInteger(n) || n < 1 || n > SAMPLES_MAX) return `--samples is a whole number, 1 to ${SAMPLES_MAX}`;
        video.samples = n;
      }
    } else if (arg.startsWith('-')) return `unknown option ${arg}`;
    else loose.push(arg);
  }
  if (alone && !frames) return `${alone} is a video's: give --frames too`;
  if (loose.length !== 1 || !loose[0]) return loose.length ? 'one scene at a time' : 'which scene?';
  if (frames && a.shots && a.shots.length > 1) return 'a video is through one camera';
  if (a.out && a.shots && a.shots.length > 1) return '-o names the picture of one shot: leave it out to write one per shot';
  return { ...a, scene: loose[0], ...(frames ? { video } : {}) };
}

function jsonOf(bytes: Uint8Array | undefined): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return isRecord(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** A .glb's JSON chunk */
function glbJsonOf(bytes: Uint8Array | undefined): Record<string, unknown> | undefined {
  if (!bytes || bytes.length < 20) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(16, true) !== 0x4e4f534a) return undefined;
  return jsonOf(bytes.subarray(20, 20 + view.getUint32(12, true)));
}

const positive = (v: unknown) => typeof v === 'number' && v > 0;

/** What is wrong with the first of the scene's cameras that glTF's rules refuse, by its name and field, and why; undefined when none is */
export function camerasWrong(json: Record<string, unknown>): string | undefined {
  for (const [i, c] of listOf(json.cameras).entries()) {
    const name = `camera ${i}${isRecord(c) && typeof c.name === 'string' ? ` "${c.name}"` : ''}`;
    if (!isRecord(c)) return `${name} is not an object`;
    if (c.type !== 'perspective' && c.type !== 'orthographic') return `${name}: "type" is ${JSON.stringify(c.type)}, not "perspective" or "orthographic"`;
    const type = c.type;
    const p = c[type];
    const fields = c.type === 'perspective' ? 'yfov, znear and, if it has them, zfar and aspectRatio' : 'xmag, ymag, znear and zfar';
    if (!isRecord(p)) {
      const flat = ['yfov', 'xmag', 'znear', 'zfar'].filter((k) => k in c);
      return `${name} has no "${c.type}" object: ${fields} go in it, as "${c.type}": { … }${flat.length ? ` (${flat.join(', ')} ${flat.length > 1 ? 'are' : 'is'} on the camera itself)` : ''}`;
    }
    const bad = (field: string, why: string) => `${name}: ${type}.${field} is ${JSON.stringify(p[field])}: ${why}`;
    if (c.type === 'perspective') {
      if (!positive(p.yfov)) return bad('yfov', 'it must be the vertical field of view in radians, above 0');
      if (!positive(p.znear)) return bad('znear', 'it must be a distance above 0');
      if (p.zfar !== undefined && !(positive(p.zfar) && Number(p.zfar) > Number(p.znear))) return bad('zfar', 'it must be farther than znear, or left out');
      if (p.aspectRatio !== undefined && !positive(p.aspectRatio)) return bad('aspectRatio', 'it must be above 0, or left out');
    } else {
      for (const f of ['xmag', 'ymag']) if (typeof p[f] !== 'number' || p[f] === 0) return bad(f, 'it must be a number other than 0');
      if (!(typeof p.znear === 'number' && p.znear >= 0)) return bad('znear', 'it must be a distance of 0 or more');
      if (!(positive(p.zfar) && Number(p.zfar) > Number(p.znear))) return bad('zfar', 'it must be farther than znear');
    }
  }
  return undefined;
}

const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? Array.from<unknown>(v) : []);

/** The scene's cameras by the names the 3D view knows them by: their nodes', or their own ('' for one with none) */
function cameraNames(json: Record<string, unknown>): string[] {
  const nameOf = (v: unknown) => (isRecord(v) && typeof v.name === 'string' ? v.name : '');
  const cameras = listOf(json.cameras);
  return [...listOf(json.nodes).filter((n) => isRecord(n) && typeof n.camera === 'number'), ...cameras].map(nameOf);
}

/** What the scene's own settings keep of its animation (the editor's: src/lib/scene/gltf-animation.ts) */
const animationOf = (json: Record<string, unknown>) => {
  const { animation } = sceneExtras(json);
  return isRecord(animation) ? { fps: finiteOf(animation.fps), active: finiteOf(animation.active) } : {};
};

/** The frames and the clip of a video of the scene, or why there is none */
function playedOf(json: Record<string, unknown>, a: VideoArgs): Pick<VideoJob, 'from' | 'to' | 'fps' | 'clip'> | string {
  const all = listOf(json.animations).filter(isRecord);
  if (!all.length) return 'it has no animation';
  const names = all.map((x) => (typeof x.name === 'string' ? x.name : ''));
  const own = animationOf(json);
  const clip = a.clip ?? (names[own.active ?? -1] || undefined);
  if (clip !== undefined && !names.includes(clip)) return `no clip called ${clip}: its clips are ${names.join(', ')}`;
  const clips = clip === undefined ? all : all.filter((x) => x.name === clip).slice(0, 1);
  const channels = clips.map((x) => listOf(x.channels).flatMap((c) => (isRecord(c) && isRecord(c.target) ? [{ sampler: listOf(x.samplers)[Number(c.sampler)], target: c.target }] : [])));
  const moved = channels.map((list) => new Set(list.map(({ target: { node, path, extensions } }) => (typeof node === 'number' ? `${node} ${String(path)}` : JSON.stringify(extensions)))));
  if (moved.some((set, i) => moved.slice(i + 1).some((other) => [...set].some((x) => other.has(x))))) return `its clips move the same things, so only one can be played: choose it with --clip (${names.join(', ')})`;
  const fps = a.fps ?? Math.min(FPS_MAX, Math.max(1, own.fps ?? VIDEO_FPS));
  const range = a.range ?? rangeOf(json, clips, channels.flat(), fps);
  if (!range) return 'how long its animation is could not be read: give the frames, as --frames 0-239';
  if (range[1] - range[0] >= FRAMES_MAX) return `its animation has ${range[1] - range[0] + 1} frames at ${fps} fps, and a video ${FRAMES_MAX} at most: give a part, as --frames 0-${FRAMES_MAX - 1}`;
  return { from: range[0], to: range[1], fps, ...(clip === undefined ? {} : { clip }) };
}

/** The frames from the clips' first key to their last (a clip of the editor's is as long as it says, from 0) */
function rangeOf(json: Record<string, unknown>, clips: Record<string, unknown>[], channels: { sampler: unknown }[], fps: number): [number, number] | undefined {
  const lengths = clips.flatMap((c) => (isRecord(c.extras) ? (finiteOf(c.extras.length) ?? []) : []));
  if (lengths.length) return [0, Math.round(Math.max(...lengths) * fps)];
  const times = channels.flatMap(({ sampler }) => {
    const input = isRecord(sampler) ? listOf(json.accessors)[Number(sampler.input)] : undefined;
    const [first] = isRecord(input) ? listOf(input.min) : [];
    const [last] = isRecord(input) ? listOf(input.max) : [];
    return typeof first === 'number' && typeof last === 'number' ? [{ first, last }] : [];
  });
  return times.length ? [Math.max(0, Math.round(Math.min(...times.map((x) => x.first)) * fps)), Math.round(Math.max(...times.map((x) => x.last)) * fps)] : undefined;
}

/** The relative files a .gltf names (its buffers' and images' uri), decoded */
function urisOf(json: Record<string, unknown>): string[] {
  const uris = [...listOf(json.buffers), ...listOf(json.images)].flatMap((b) => {
    const uri = isRecord(b) ? b.uri : undefined;
    return typeof uri === 'string' && !/^[a-z][\w+.-]*:/i.test(uri) ? [decodeURIComponent(uri)] : [];
  });
  return [...new Set(uris)];
}

/** The extras of the scene shown */
function sceneExtras(json: Record<string, unknown>): Record<string, unknown> {
  const scene = listOf(json.scenes)[typeof json.scene === 'number' ? json.scene : 0];
  return isRecord(scene) && isRecord(scene.extras) ? scene.extras : {};
}

/** The picture's size the scene keeps (the editor's render settings: its scene's extras), within the limits */
function sizeOf(json: Record<string, unknown>, most: number = PICTURE_MAX): [number, number] | undefined {
  const { render } = sceneExtras(json);
  if (!isRecord(render)) return undefined;
  const { width: w, height: h } = render;
  if (typeof w !== 'number' || typeof h !== 'number' || !(w >= 16 && h >= 16)) return undefined;
  const k = Math.min(1, most / Math.max(w, h));
  return [Math.round(w * k), Math.round(h * k)];
}
/** Of a .blend, the shape its scene asks for: Blender's own size, larger than a first look needs, is there with none chosen */
const ofBlend = (scene: string, json?: Record<string, unknown>) => (json && /\.blend$/i.test(scene) ? sizeOf(json, VIDEO_SIZE[0]) : undefined);
