// A 3D model shown in the sandbox (sandbox/view-3d.js, with three.js the app carries): to the user to turn in the file
// preview, or to a model as views from its sides with its numbers (preview_3d). The page is made here, with the model
// and its resources as its site's files; it reaches no address. Loaded only when a model is shown.
import { fromBase64 } from '../base64';
import { mp4Of, type EncodedVideo } from '../mp4';
import { isOneOf, isRecord, listOf } from '../parse';
import type { LightSettings, ReadModel } from '../scene/gltf';
import { daylight } from '../scene/atmosphere';
import { EMPTY_SCENE, madeExposureOf, NODE_PATHS, type Vec3 } from '../scene/model';
import type { ModelPart } from '../scene/named-parts';
import type { Played } from '../scene/play';
import { previewLook } from '../scene/preview-look';
import { untoned } from '../scene/tone';
import { FINAL_SKY_WIDTH, litStudioPicture, skyPicture, type HdrPicture } from '../scene/sky';
import { firstLight, litBy, underSky, type Viewing } from '../scene/view-light';
import { denoiserFile, gltfEngineFile, pathtracerSource, pathtracerWebgl2Source, playSource, view3dSource } from './carried';
import { inspectPage } from './inspect';
import type { SandboxPage } from './client';
import type { Over, ViewsAsked } from './view-3d-options';
import { parseDrawn, type Drawn, type Shots, type VideoJob } from '../../../sandbox/shell-protocol';

/** A model and what it needs: its path in its files ('table.glb'), and its files (it, and a .gltf's .bin and images) */
export interface ModelFiles {
  path: string;
  files: Record<string, string | Blob>;
}

/** How the user's view of a model is made: its name in their language, and the colours of its plain ground, from its middle out */
export interface OrbitLook {
  label: string;
  ground: string[];
}

/** A model's numbers as it is shown: its size in meters, and the length of each clip in seconds */
export interface ModelFacts {
  size: Vec3;
  triangles: number;
  vertices: number;
  materials: number;
  lengths: number[];
}

/** What the user's view tells (sandbox/view-3d.js orbit()) */
export type ViewSaid = { type: 'shown'; facts: ModelFacts; better: boolean } | { type: 'failed' | 'turned' } | { type: 'picture'; picture: Blob | null } | { type: 'pointed'; node: number | null };

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

export function parseViewSaid(raw: unknown): ViewSaid | undefined {
  if (!isRecord(raw)) return undefined;
  const { type, triangles, vertices, materials, picture, node } = raw;
  if (type === 'failed' || type === 'turned') return { type };
  if (type === 'picture') return { type, picture: picture instanceof Blob ? picture : null };
  if (type === 'pointed') return { type, node: isCount(node) ? node : null };
  if (type !== 'shown' || !isCount(triangles) || !isCount(vertices) || !isCount(materials)) return undefined;
  const [x, y, z] = listOf(raw.size).filter(isCount);
  if (x === undefined || y === undefined || z === undefined) return undefined;
  return { type, better: raw.better === true, facts: { size: [x, y, z], triangles, vertices, materials, lengths: listOf(raw.lengths).filter(isCount) } };
}

const VIEW_FILE = 'view-3d.js';
const JOINED_FILE = 'joined.js';
const OVER_FILE = 'view-3d-over';
const ENGINE_FILE = 'gltf-transform.js';
const TRACER_FILE = 'pathtracer.js';
const DENOISER_FILE = 'denoiser.js';
const PLAY_FILE = 'play.js';

/** The page that starts the view with `o`; '<' escaped, so no text in o ends its script */
const pageHtml = (o: Record<string, unknown>) =>
  `<!doctype html><meta charset="utf-8"><title>3D</title><script type="module">import { start } from './${VIEW_FILE}';\nstart(${JSON.stringify(o).replace(/</g, '\\u003c')});</script>`;

/** A path the view's own files do not take */
const siteFiles = (model: ModelFiles, own: Record<string, string>) => ({ ...model.files, ...own });

const reader = () => import('../scene/gltf');
/** Loads what lookAt takes, while a model that is made first is still on its way */
export const readerSoon = (): void => void reader().catch(() => {});

/**
 * The user's view of a model, to turn, which `tell` tells how to show it: the page and its files, for SandboxFrame.
 * Without a model it gets ready for the one it is told (model and sunInFile)
 */
export async function orbitPage(model: ModelFiles | undefined, look: OrbitLook, sunInFile: boolean, on: Required<Pick<SandboxPage, 'tell' | 'hear'>>): Promise<{ html: string; page: SandboxPage }> {
  const [view, { default: joined }] = await Promise.all([view3dSource(), import('../../../sandbox/joined.js?raw')]);
  return { html: pageHtml({ mode: 'orbit', ...(model && { model: model.path, sunInFile }), ...look }), page: { path: 'index.html', files: siteFiles(model ?? { path: '', files: {} }, { [VIEW_FILE]: view, [JOINED_FILE]: joined }), ...on } };
}

/**
 * What the view is told of a user's viewing (sandbox/view-3d.js orbit()), by name. own: the light the file says. Gives
 * only what is not as it was told last; with `draft`, a sky small enough to follow the light as it is turned
 */
export function teller(own: LightSettings): (viewing: Viewing, draft?: boolean) => Record<string, unknown> {
  let sky = '';
  let look = '';
  let choice = '';
  let last: Partial<Viewing> = {};
  const light = (viewing: Viewing, draft: boolean): Record<string, unknown> => {
    const lit = litBy(viewing, own);
    const told: Record<string, unknown> = {};
    const { type, intensity } = lit.environment;
    const ofFile = (viewing.light ?? firstLight(own)) === 'own';
    const day = underSky(viewing, own) ? daylight(lit.sun) : null;
    // The picture is large: sent again only when it is another
    if (sky !== (sky = JSON.stringify(day ? [lit.sun, draft] : [ofFile, type, intensity, lit.environment.color, type === 'sky' ? lit.sun : null]))) {
      // The viewer's own studio is reflected with its lamps, and seen behind the model without them
      const lamps = !ofFile && type === 'studio';
      const width = draft ? DRAFT_WIDTH : DAY_WIDTH;
      told.sky = day ? { width, height: width / 2, data: day.picture(width, 'down') } : type === 'image' ? null : lamps ? litStudioPicture(intensity, SKY_WIDTH) : skyPicture(lit.environment, lit.sun, SKY_WIDTH);
      told.backdrop = lamps ? skyPicture(lit.environment, lit.sun, BACKDROP_WIDTH) : null;
    }
    const seen = previewLook({ render: own.render ?? EMPTY_SCENE.render, ...lit });
    const now = {
      ...seen,
      ...(day && seen.sun ? { sun: { ...seen.sun, color: day.sun.irradiance, intensity: 1 }, disc: day.sun.angle } : {}),
      soft: lit.sun.angularDiameter,
      shade: seen.sun ? (day ? shadeOf(luminance(day.sun.irradiance) * seen.sun.direction[1], luminance(day.sky)) : 0.8 * shareOf(seen.sun.intensity * Math.max(...seen.sun.color) * seen.sun.direction[1], 1.6 * intensity)) : 0,
      // The plain colour behind the model as light: what the path tracer's picture, tone mapped as a whole, holds for
      // it to come out as it is (three.js leaves it out of its tone mapping)
      ...('color' in seen.background ? { behind: untoned(seen.background.color, seen.toneMapping).map((v) => v / seen.exposure) } : {}),
      // The file's own light shows what the file holds, and no ground it does not
      ground: !ofFile,
      plain: lit.background.type === 'color' && own.background?.type !== 'color'
    };
    if (look !== (look = JSON.stringify(now))) told.look = now;
    return told;
  };
  return (viewing, draft = false) => {
    const { style, play, side, covered, picture, point } = viewing;
    // The light takes work to tell, and most of what changes is not it
    const chosen = JSON.stringify([viewing.light, viewing.direction, viewing.plain, draft]);
    const told = {
      ...(choice !== (choice = chosen) ? light(viewing, draft) : {}),
      ...(style && style !== last.style ? { style } : {}),
      ...(play !== last.play ? { play } : {}),
      ...(side && side !== last.side ? { side } : {}),
      ...(covered && covered !== last.covered ? { covered } : {}),
      ...(picture && picture !== last.picture ? { picture } : {}),
      ...(point && point !== last.point ? { point } : {})
    };
    last = viewing;
    return told;
  };
}

const luminance = ([r, g, b]: Vec3) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
/** The share of the ground's light that is the sun's, which a shadow on it takes */
const shareOf = (sun: number, around: number) => Math.max(0, sun) / Math.max(1e-6, Math.max(0, sun) + around);
/** How dark that is laid over the finished picture, whose numbers go up by about the 2.2nd root of the light */
const shadeOf = (sun: number, around: number) => 1 - (1 - shareOf(sun, around)) ** (1 / 2.2);

/** What of a model's file says what it holds: of a .glb its JSON, which comes first in it, so that its meshes and pictures are not read into the app's page */
async function jsonOf(file: Blob): Promise<Blob> {
  const head = new DataView(await file.slice(0, 20).arrayBuffer());
  const isGlb = head.byteLength === 20 && head.getUint32(0, true) === 0x46546c67 && head.getUint32(16, true) === 0x4e4f534a;
  return isGlb ? file.slice(20, 20 + head.getUint32(12, true)) : file;
}

/** A model's own light, its clips' names and whether they can play together, and its parts; nothing of a file that cannot be read (the view then says so) */
export async function lookAt(model: ModelFiles): Promise<{ own: LightSettings; clips: string[]; together: boolean; parts: ModelPart[] }> {
  const { readForLook } = await reader();
  const file = model.files[model.path];
  try {
    const { settings, ...rest } = await readForLook(typeof file === 'string' ? new TextEncoder().encode(file) : new Uint8Array(file ? await (await jsonOf(file)).arrayBuffer() : []));
    return { own: settings, ...rest };
  } catch {
    return { own: {}, clips: [], together: false, parts: [] };
  }
}

export interface ModelViews {
  /** The views in one image, each named, when they were drawn */
  image?: Blob;
  /** gltf-transform inspect's report, when the model could be read */
  report: string;
  /** Resources the model names that were not there */
  missing: string[];
  /** Why the model could not be drawn */
  error?: string;
  /** Over a picture: how wide the model is by what is drawn there, both as high, for each view (none for a camera's) */
  widths?: (number | undefined)[];
}

/** Time to draw the views at most, in the sandbox's script time */
const VIEWS_SCRIPT = 'for (let i = 0; i < 360 && !window.view3dResult; i++) await new Promise((r) => setTimeout(r, 25));\nreturn window.view3dResult ? await window.view3dResult : JSON.stringify({ error: "the 3D view did not start" });';

/** How long a model's views may take, in ms: 200,000 triangles take a second or more a view where the browser draws without a GPU */
const VIEWS_MS = 45_000;

/** A model as its views see it, or its lines over a picture, with its numbers */
export async function viewModel(model: ModelFiles, { over, ...asked }: ViewsAsked & { over?: Over<Blob> }, signal: AbortSignal): Promise<ModelViews> {
  const [view, engine] = await Promise.all([view3dSource(), gltfEngineFile().then((b) => b.text())]);
  const html = pageHtml({ mode: 'views', model: model.path, ...asked, ...(over ? { over: OVER_FILE, boxes: over.boxes } : {}), engine: true });
  const files = { ...siteFiles(model, { [VIEW_FILE]: view, [ENGINE_FILE]: engine }), ...(over ? { [OVER_FILE]: over.picture } : {}) };
  const r = await inspectPage(html, { path: 'index.html', files }, { waitMs: 0, script: VIEWS_SCRIPT, scriptMs: VIEWS_MS, scriptAlone: true, reach: 'none', signal });
  const problems = r.logs.filter((l) => l.level === 'error' || l.level === 'exception').map((l) => l.text);
  if (r.scriptError || r.scriptResult === undefined)
    return { report: '', missing: [], error: r.scriptError ?? (r.scriptTimedOut || (r.closed && !('notStarted' in r.closed)) ? 'drawing the views took too long: ask for fewer or smaller ones, or make the model of fewer triangles' : r.closed ? 'the 3D view did not start' : (problems[0] ?? 'the 3D view did not answer')) };
  return parseViews(r.scriptResult);
}

/** Longer than any video takes: it ends when it is made, or stopped with the task that makes it */
const UNLIMITED_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How long pictures may take besides the path tracer's samples, in ms: a phone that draws without a GPU takes ten
 * seconds and more for one
 */
const PICTURES_MS = 120_000;

/**
 * The path tracer's module, and the denoiser's that finishes its pictures (as it is: nothing in it is the page's to
 * resolve), where the browser gives a GPU to WebGPU; where it has no WebGPU, the WebGL2 path tracer's module, which
 * draws stills only (still). Each is fetched only where it is used
 */
async function tracerFiles(still?: { each: number }): Promise<{ by: 'webgpu' | 'webgl2'; tracer: string; denoiser?: Blob } | undefined> {
  const by = await tracerHere();
  if (by === 'webgpu') return { by, tracer: await pathtracerSource(), denoiser: await denoiserFile() };
  return by === 'webgl2' && still && still.each > (slow?.each ?? 0) ? { by, tracer: await pathtracerWebgl2Source() } : undefined;
}

/**
 * The most time for each pixel, in ms, in which the WebGL2 path tracer gave up a picture here as too slow, and what it
 * said: it is tried again only with more, so that a slow device waits for it once
 */
let slow: { each: number; why: string } | undefined;

/** What the user's view is told as `tracer` when its style is first the path tracer's (sandbox/view-3d.js tracedOver()); nothing where it cannot draw */
export const tracerTold = async (): Promise<{ source: string; denoiser: Blob } | undefined> => {
  const files = await tracerFiles();
  return files?.denoiser && { source: files.tracer, denoiser: files.denoiser };
};

/**
 * Why the path tracer draws nothing more here: the GPU was lost while it drew. Each such loss may take the browser's GPU
 * process with it, the app's own WebGL views too, and a browser gives no context after some, so none is risked again
 * until the app is opened anew
 */
let lost: string | undefined;

/** Remembers a loss a view tells of ({ lost }: the user's view to turn says it so, a view that draws shots with its pictures) */
export function heardLost(v: unknown): void {
  if (isRecord(v) && typeof v.lost === 'string') lost ??= `${v.lost.slice(0, 110)} (path tracing an earlier picture; it is not tried again until the app is reloaded)`;
}

/** Remembers a loss the view tells of; gives what it told, where it is an object */
function told(text: string): Record<string, unknown> {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return {};
  }
  heardLost(v);
  return isRecord(v) ? v : {};
}

/** How long the browser may take to say whether it has WebGPU, in ms: one whose GPU process is busy may never say */
const ADAPTER_MS = 5000;

/**
 * Which path tracer draws here: the WebGPU one, the WebGL2 one where the browser says it has no WebGPU, or none
 * (three.js draws): after a lost GPU, and where the browser never says
 */
async function tracerHere(): Promise<'webgpu' | 'webgl2' | undefined> {
  if (lost !== undefined) return undefined;
  if (!('gpu' in navigator)) return 'webgl2';
  const adapter = await Promise.race([navigator.gpu.requestAdapter().catch(() => null), new Promise<undefined>((r) => setTimeout(r, ADAPTER_MS, undefined))]);
  return adapter ? 'webgpu' : adapter === null ? 'webgl2' : undefined;
}

/** Whether the WebGPU path tracer draws here: a video is path traced only by it */
export const canTrace = async (): Promise<boolean> => (await tracerHere()) === 'webgpu';

/**
 * A scene drawn through its cameras called in `shots` (none: its first), each `width` × `height` px, as PNGs (the
 * shell's render), in the order asked: by the app's path tracer where the browser has WebGPU or, without it, a WebGL2
 * that draws them well in the time, as far as the time goes that is left (left(): the ms until the line's time is
 * over, asked once the scene is ready), else by three.js; fails saying why. signal: the line ended
 */
export async function shotPictures(shots: Shots, left: () => number, signal: AbortSignal): Promise<Drawn[]> {
  const free = holdGpu();
  try {
    const each = left() / (shots.width * shots.height * (shots.shots?.length ?? 1));
    const { html, files } = await scenePage(shots, { each }, () => ({ mode: 'shot', ...(shots.shots ? { shots: shots.shots } : {}) }));
    const clock = (await import('../../../sandbox/clock.js?raw')).default;
    const api = { files: { list: async () => [], read: async () => String(left()), write: async () => {} } };
    const r = await inspectPage(html, { path: 'index.html', files: { ...files, 'clock.js': clock }, api }, { waitMs: 0, script: VIEWS_SCRIPT, scriptMs: left() + PICTURES_MS, scriptAlone: true, reach: 'none', signal });
    if (r.scriptError || r.scriptResult === undefined) throw new Error(r.scriptError ?? (r.scriptTimedOut || (r.closed && 'stuck' in r.closed) ? 'drawing took too long: ask for fewer or smaller pictures, or make the scene of fewer triangles' : 'the 3D view did not answer'));
    const drawn = parseShots(r.scriptResult);
    if (typeof drawn === 'string') throw new Error(drawn);
    const gaveUp = told(r.scriptResult).slow;
    const why = drawn.flatMap((d) => ('rasterized' in d ? d.rasterized : []))[0] ?? '';
    if (gaveUp === 'always') slow = { each: Infinity, why };
    else if (gaveUp === true) slow = { each: Math.max(slow?.each ?? 0, each), why: `${why} (path tracing an earlier picture)` };
    return drawn;
  } finally {
    free();
  }
}

/**
 * The page that draws a scene, and its files. still: its shots, with the time each pixel has, in ms; else it plays its
 * animation; more: what else it is told, given whether the path tracer draws it
 */
async function scenePage(scene: Pick<VideoScene, 'path' | 'files' | 'width' | 'height' | 'environment'>, still: { each: number } | undefined, more: (traces: boolean) => Record<string, unknown>): Promise<{ html: string; files: Record<string, string | Blob> }> {
  const [view, traced, light] = await Promise.all([view3dSource(), tracerFiles(still), sceneLight(scene, !still)]);
  const html = pageHtml({ model: scene.path, width: scene.width, height: scene.height, ...(traced ? { tracer: traced.by } : {}), ...(lost === undefined ? {} : { lost }), ...(still && !traced && slow ? { slow: slow.why } : {}), ...light.options, ...more(!!traced) });
  const files: Record<string, string | Blob> = Object.fromEntries(Object.entries(scene.files).map(([k, v]) => [k, new Blob([v.slice().buffer])]));
  const own = { [VIEW_FILE]: view, ...(traced ? { [TRACER_FILE]: traced.tracer } : {}), ...(light.files[STATE_FILE] ? { [PLAY_FILE]: await playSource() } : {}) };
  return { html, files: { ...siteFiles({ path: scene.path, files }, own), ...(traced?.denoiser ? { [DENOISER_FILE]: traced.denoiser } : {}), ...light.files } };
}

/** The lines drawing pictures now, for which a video being made waits between two frames */
let holds = 0;
const waits: (() => void)[] = [];
function holdGpu(): () => void {
  holds++;
  return () => {
    if (--holds === 0) for (const go of waits.splice(0)) go();
  };
}
const gpuFree = () => (holds ? new Promise<void>((go) => waits.push(go)) : Promise.resolve());

/** A video of a scene made: its file, a picture of its first frame, and why three.js drew it where the path tracer did not */
export interface MadeVideo {
  video: Blob;
  poster?: Blob;
  rasterized?: string;
}

/** The most a video's file is to hold: under what one file of the app may (lib/paths.ts MAX_FILE_BYTES) */
const VIDEO_BYTES = 25 * 1024 * 1024;
/** What H.264 takes for a pixel of a frame, in bits, with nothing to see of the coding */
const PIXEL_BITS = 0.15;

/** How this browser encodes H.264 at a size and a rate, or undefined where it does not */
export async function h264Of({ width, height, fps, from, to }: Pick<VideoJob, 'width' | 'height' | 'fps' | 'from' | 'to'>): Promise<{ codec: string; bitrate: number } | undefined> {
  if (typeof VideoEncoder === 'undefined') return undefined;
  const bitrate = Math.round(Math.min(width * height * fps * PIXEL_BITS, (VIDEO_BYTES * 8 * fps) / (to - from + 1)));
  // The high profile, else the baseline: at the level that takes any size and rate of ours, else the usual one
  for (const codec of ['avc1.640034', 'avc1.640028', 'avc1.42e034', 'avc1.42e028'])
    if (await VideoEncoder.isConfigSupported({ codec, width, height, framerate: fps, bitrate, avc: { format: 'avc' } }).then((r) => r.supported, () => false)) return { codec, bitrate };
  return undefined;
}

/** What of a video's job draws it */
export type VideoScene = Omit<VideoJob, 'title' | 'out'> & {
  /** The HDR picture that is its environment: the scene's file does not hold it */
  environment?: HdrPicture;
};

/**
 * A video of a scene's animation (the shell's render --frames), drawn as its shots are, frame by frame; made(n): n of
 * its frames are (from 1 again where the GPU was lost on the way, which three.js then draws from the start). Fails
 * saying why, and once `signal` stops it
 */
export async function sceneVideo(job: VideoScene, made: (n: number) => void, signal: AbortSignal): Promise<MadeVideo> {
  const h264 = await h264Of(job);
  if (!h264) throw new Error('this browser cannot make an H.264 video of that size');
  const { from, to, fps, samples, shot, clip } = job;
  const tried = lost === undefined;
  const { html, files } = await scenePage(job, undefined, () => ({ mode: 'video', from, to, fps, samples, shot, clip, ...h264 }));
  let encoded = '';
  const api = {
    files: {
      list: async () => [],
      read: async () => null,
      async write(path: string, text: string) {
        if (path === 'video.json') encoded = text;
        else made(Number(text) || 0);
        await gpuFree();
      }
    }
  };
  const r = await inspectPage(html, { path: 'index.html', files, api }, { waitMs: 0, script: VIEWS_SCRIPT, scriptMs: UNLIMITED_MS, scriptAlone: true, reach: 'none', signal });
  signal.throwIfAborted();
  if (r.scriptError || r.scriptResult === undefined) throw new Error(r.scriptError ?? 'the 3D view stopped answering');
  if (!r.scriptBytes) {
    const error = parseShots(r.scriptResult);
    if (tried && lost !== undefined) return sceneVideo(job, made, signal);
    throw new Error(typeof error === 'string' ? error : 'the 3D view sent back no video');
  }
  const v = parseVideo(encoded, r.scriptBytes, job);
  if (!v) throw new Error('the 3D view sent back no video');
  return { video: mp4Of(v.encoded), ...(v.poster ? { poster: v.poster } : {}), ...(v.rasterized === undefined ? {} : { rasterized: v.rasterized }) };
}

/** The encoded video as the view told of it, taken only in its shape: its frames are all there, and fill `data` */
export function parseVideo(text: string, data: Blob, { width, height, fps, from, to }: VideoScene): { encoded: EncodedVideo; poster?: Blob; rasterized?: string } | undefined {
  const v = told(text);
  if (typeof v.description !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(v.description)) return undefined;
  const count = to - from + 1;
  const whole = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;
  const frames = listOf(v.frames).flatMap((f) => {
    const [bytes, shown, key] = listOf(f);
    return whole(bytes) && whole(shown) && shown < count ? [{ bytes, shown, key: key === true }] : [];
  });
  if (frames.length !== count || new Set(frames.map((f) => f.shown)).size !== count || frames.reduce((n, f) => n + f.bytes, 0) !== data.size) return undefined;
  const color = isRecord(v.color) ? v.color : {};
  const name = (x: unknown) => (typeof x === 'string' ? x : '');
  const m = typeof v.poster === 'string' ? /^data:(image\/(?:webp|png));base64,([A-Za-z0-9+/=]+)$/.exec(v.poster) : null;
  return {
    encoded: { width, height, fps, description: fromBase64(v.description), color: { primaries: name(color.primaries), transfer: name(color.transfer), matrix: name(color.matrix), fullRange: color.fullRange === true }, frames, data },
    ...(m?.[1] && m[2] ? { poster: new Blob([fromBase64(m[2])], { type: m[1] }) } : {}),
    ...(typeof v.rasterized === 'string' ? { rasterized: v.rasterized.slice(0, 200) } : {})
  };
}

/** The shots the view drew, taken only in their shape; or why it drew none */
export function parseShots(text: string): Drawn[] | string {
  const v = told(text);
  if (typeof v.error === 'string') return v.error;
  const drawn = listOf(v.shots).flatMap((shot) => {
    const m = isRecord(shot) && typeof shot.image === 'string' ? /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(shot.image) : null;
    return isRecord(shot) && m?.[1] ? [parseDrawn(new Blob([fromBase64(m[1])], { type: 'image/png' }), shot)] : [];
  });
  return drawn.length && drawn.length === listOf(v.shots).length ? drawn : 'the 3D view sent back no picture';
}

/** The files of the environment's picture and of the scene as it was read, beside the view's own */
const SKY_FILE = 'sky';
const STATE_FILE = 'scene-state.json';
/** The procedural environment's width in texels: the scene editor's preview's */
const SKY_WIDTH = 512;
/** The studio's behind the model: only shades from top to bottom */
const BACKDROP_WIDTH = 128;
/** The day's sky, seen sharp behind the model; and while its sun is turned */
const DAY_WIDTH = 1024;
const DRAFT_WIDTH = 256;

/** A scene as the editor reads it, its file first among those it names */
async function readScene({ path, files }: Pick<Shots, 'path' | 'files'>): Promise<ReadModel> {
  const { readModel } = await import('../scene/gltf');
  const picked = Object.entries(files).map(([name, bytes]) => ({ name, bytes }));
  const main = picked.find((f) => f.name === path);
  return readModel(main ? [main, ...picked.filter((f) => f !== main)] : picked, 'a');
}

/** What a video's clips animate that stays as it is in it: the values a pointer names that the editor has none for */
export async function notPlayed(video: VideoScene): Promise<string[]> {
  const { animation } = await readScene(video);
  const played = animation?.clips.filter((c) => video.clip === undefined || c.name === video.clip) ?? [];
  return [...new Set(played.flatMap((c) => c.others.flatMap((x) => (isOneOf([...NODE_PATHS, 'weights'], x.path) ? [] : [x.of ? `${x.path} of ${x.of}` : x.path]))))];
}

/**
 * How the scene editor lights and finishes the scene (preview-look.ts), from the scene's own settings, as options and
 * files for the view: the look, the procedural environment's picture as the editor's final picture has it (raw 32-bit
 * floats; the HDR picture given for it, in half floats), the sun to add where the scene has no sun of its own (one it has is a light the view reads with the
 * scene), the angle the sun's disc spans for the path tracer (radians), and how far its render settings have the
 * path tracer go (samples, bounces); and the scene itself where the view is to play it (scene/play.ts), or to see it
 * through a lens that blurs
 */
export async function sceneLight(shot: Pick<VideoScene, 'path' | 'files' | 'environment'>, plays = false): Promise<{ options: Record<string, unknown>; files: Record<string, Blob> }> {
  // A still through a lens that blurs nothing takes the scene's light and finish alone, read from the file's JSON: the
  // model itself is read by the view, in the sandbox
  const main = shot.files[shot.path];
  const still = plays || !main ? undefined : await (await reader()).readForStill(main).catch(() => undefined);
  const read = still && !still.blurs ? undefined : await readScene(shot);
  const settings = read?.settings ?? still?.settings ?? {};
  // What the scene does not set is as a new scene in the editor has it
  const state = { ...EMPTY_SCENE, ...settings, ...(read && { objects: read.objects, roots: read.roots, materials: read.materials, animation: read.animation ?? EMPTY_SCENE.animation }) };
  const look = previewLook(state);
  // Without the HDR picture the scene names, it is lit by its sun and lights alone
  const picture = state.environment.type === 'image' ? shot.environment : undefined;
  const sky = picture ?? (state.environment.type === 'image' ? null : skyPicture(state.environment, state.sun, FINAL_SKY_WIDTH));
  const played = !!read && (plays || state.camera.fStop > 0);
  return {
    options: {
      // (a picture made of a file has the file's exposure, whatever a view would take to see it)
      look: { ...look, exposure: 2 ** madeExposureOf(state), sun: settings.sun ? null : look.sun },
      ...(sky ? { sky: { file: SKY_FILE, width: sky.width, height: sky.height, half: !!picture } } : {}),
      sunAngle: (state.sun.angularDiameter * Math.PI) / 180,
      samples: state.render.samples,
      bounces: state.render.bounces,
      ...(played ? { state: STATE_FILE } : {})
    },
    files: { ...(sky ? { [SKY_FILE]: new Blob([sky.data.slice().buffer]) } : {}), ...(played ? { [STATE_FILE]: new Blob([JSON.stringify({ ...state, fixed: read?.fixed, picture: !!picture } satisfies Played)]) } : {}) }
  };
}

/** What the view sent back, taken only in its shape */
export function parseViews(text: string): ModelViews {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { report: '', missing: [], error: 'the 3D view sent back something else' };
  }
  if (!isRecord(v)) return { report: '', missing: [], error: 'the 3D view sent back something else' };
  const report = typeof v.report === 'string' ? v.report : '';
  const missing = Array.isArray(v.missing) ? v.missing.filter((m): m is string => typeof m === 'string').slice(0, 20) : [];
  const error = typeof v.error === 'string' ? v.error : undefined;
  const m = typeof v.image === 'string' ? /^data:(image\/(?:webp|png));base64,([A-Za-z0-9+/=]+)$/.exec(v.image) : null;
  const image = m?.[1] && m[2] ? new Blob([fromBase64(m[2])], { type: m[1] }) : undefined;
  const widths = Array.isArray(v.widths) ? v.widths.map((w) => (typeof w === 'number' ? w : undefined)) : undefined;
  return { report, missing, ...(image ? { image } : {}), ...(error ? { error } : {}), ...(widths ? { widths } : {}) };
}
