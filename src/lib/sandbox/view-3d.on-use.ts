// A 3D model shown in the sandbox (sandbox/view-3d.js, with three.js the app carries): to the user to turn in the file
// preview, or to a model as views from its sides with its numbers (preview_3d). The page is made here, with the model
// and its resources as its site's files; it reaches no address. Loaded only when a model is shown.
import { fromBase64 } from '../base64';
import { isRecord } from '../parse';
import { gltfEngineFile, view3dSource } from './carried';
import { inspectPage } from './inspect';
import type { SandboxPage } from './client';
import type { Side, Style } from './view-3d-options';
import { parsePast, type Drawn, type Shot } from '../../../sandbox/shell-protocol';

/** A model and what it needs: its path in its files ('table.glb'), and its files (it, and a .gltf's .bin and images) */
export interface ModelFiles {
  path: string;
  files: Record<string, string | Blob>;
}

/** The labels of the user's view, in their language */
export interface OrbitLabels {
  view: string;
  front: string;
  right: string;
  back: string;
  top: string;
  reset: string;
  failed: string;
}

const VIEW_FILE = 'view-3d.js';
const ENGINE_FILE = 'gltf-transform.js';

/** The page that starts the view with `o`; '<' escaped, so no text in o ends its script */
const pageHtml = (o: Record<string, unknown>) =>
  `<!doctype html><meta charset="utf-8"><title>3D</title><script type="module">import { start } from './${VIEW_FILE}';\nstart(${JSON.stringify(o).replace(/</g, '\\u003c')});</script>`;

/** A path the view's own files do not take */
const siteFiles = (model: ModelFiles, own: Record<string, string>) => ({ ...model.files, ...own });

/** The user's view of a model, to turn: the page and its files, for SandboxFrame */
export async function orbitPage(model: ModelFiles, labels: OrbitLabels, picture?: SandboxPage['picture']): Promise<{ html: string; page: SandboxPage }> {
  const view = await view3dSource();
  return { html: pageHtml({ mode: 'orbit', model: model.path, labels }), page: { path: 'index.html', files: siteFiles(model, { [VIEW_FILE]: view }), ...(picture ? { picture } : {}) } };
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
}

/** Time to draw the views at most, in the sandbox's script time */
const VIEWS_SCRIPT = 'for (let i = 0; i < 360 && !window.view3dResult; i++) await new Promise((r) => setTimeout(r, 25));\nreturn window.view3dResult ? await window.view3dResult : JSON.stringify({ error: "the 3D view did not start" });';

/** A model seen from `views`, drawn in `style`, each view `size` px square, with its numbers */
export async function viewModel(model: ModelFiles, o: { views: Side[]; style: Style; size: number }, signal: AbortSignal): Promise<ModelViews> {
  const [view, engine] = await Promise.all([view3dSource(), gltfEngineFile().then((b) => b.text())]);
  const html = pageHtml({ mode: 'views', model: model.path, views: o.views, style: o.style, size: o.size, engine: true });
  const r = await inspectPage(html, { path: 'index.html', files: siteFiles(model, { [VIEW_FILE]: view, [ENGINE_FILE]: engine }) }, { waitMs: 0, script: VIEWS_SCRIPT, reach: 'none', signal });
  const problems = r.logs.filter((l) => l.level === 'error' || l.level === 'exception').map((l) => l.text);
  if (r.scriptError || r.scriptResult === undefined)
    return { report: '', missing: [], error: r.scriptError ?? (r.scriptTimedOut ? 'drawing the views took too long' : r.closed ? 'the 3D view stopped answering' : (problems[0] ?? 'the 3D view did not answer')) };
  return parseViews(r.scriptResult);
}

/**
 * A scene drawn through its camera called `shot` (none: its first), `width` × `height` px, as a PNG (the shell's
 * render); fails saying why
 */
export async function shotPicture(shot: Shot, signal = AbortSignal.timeout(60_000)): Promise<Drawn> {
  const [view, light] = await Promise.all([view3dSource(), sceneLight(shot)]);
  const html = pageHtml({ mode: 'shot', model: shot.path, ...(shot.shot === undefined ? {} : { shot: shot.shot }), width: shot.width, height: shot.height, ...light.options });
  const files: Record<string, string | Blob> = Object.fromEntries(Object.entries(shot.files).map(([k, v]) => [k, new Blob([v.slice().buffer])]));
  const r = await inspectPage(html, { path: 'index.html', files: { ...siteFiles({ path: shot.path, files }, { [VIEW_FILE]: view }), ...light.files } }, { waitMs: 0, script: VIEWS_SCRIPT, reach: 'none', signal });
  if (r.scriptError || r.scriptResult === undefined) throw new Error(r.scriptError ?? (r.scriptTimedOut ? 'drawing the scene took too long' : 'the 3D view did not answer'));
  const v = parseViews(r.scriptResult);
  if (v.error !== undefined) throw new Error(v.error);
  if (v.image?.type !== 'image/png') throw new Error('the 3D view sent back no picture');
  const past = parsePast(fieldOf(r.scriptResult, 'past'));
  return past ? { png: v.image, past } : { png: v.image };
}

/** The file of the environment's picture, beside the view's own */
const SKY_FILE = 'sky.f32';
/** The procedural environment's width in texels: the scene editor's preview's */
const SKY_WIDTH = 512;

/**
 * How the scene editor's preview lights and finishes the scene (preview-look.ts), from the scene's own settings, as
 * options and files for the view: the look, the procedural environment's picture (raw 32-bit floats), and the sun to
 * add where the scene has no sun of its own (one it has is a light the view reads with the scene)
 */
export async function sceneLight(shot: Shot): Promise<{ options: Record<string, unknown>; files: Record<string, Blob> }> {
  const [{ readModel }, { previewLook }, { skyPicture }, model] = await Promise.all([import('../scene/gltf'), import('../scene/preview-look'), import('../scene/sky'), import('../scene/model')]);
  const picked = Object.entries(shot.files).map(([name, bytes]) => ({ name, bytes }));
  const main = picked.find((f) => f.name === shot.path);
  const { settings } = await readModel(main ? [main, ...picked.filter((f) => f !== main)] : picked, 'a');
  // What the scene does not set is as a new scene in the editor has it
  const state = { ...model.EMPTY_SCENE, ...settings };
  const look = previewLook(state);
  // An HDR picture the scene names is not read here: the scene is lit by its sun and lights alone
  const sky = state.environment.type === 'image' ? null : skyPicture(state.environment, null, SKY_WIDTH);
  return {
    options: { look: { ...look, sun: settings.sun ? null : look.sun }, ...(sky ? { sky: { file: SKY_FILE, width: sky.width, height: sky.height } } : {}) },
    files: sky ? { [SKY_FILE]: new Blob([sky.data.slice().buffer]) } : {}
  };
}

/** A field of the view's JSON answer, unknown */
function fieldOf(text: string, name: string): unknown {
  try {
    const v: unknown = JSON.parse(text);
    return isRecord(v) ? v[name] : undefined;
  } catch {
    return undefined;
  }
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
  return { report, missing, ...(image ? { image } : {}), ...(error ? { error } : {}) };
}
