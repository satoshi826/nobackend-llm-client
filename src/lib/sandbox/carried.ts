// The app's side of the libraries it carries (sandbox/libraries.json, served under lib/: scripts/carried.ts) and of
// its own 3D files: each fetched from the app's own files when the sandbox first asks for it, and handed over as a
// Blob, as SQLite's and Python's are; the Service Worker keeps what was fetched (sw/sw.js). Loaded only then: the first
// screen never imports this. Not a part only some use (*.on-use.ts): it is cached at install, so a tab opened before an
// update still hands over the libraries, whose files keep their names across releases.
import carried from 'virtual:carried';
import LIBRARIES from '../../../sandbox/libraries.json';
import { fetchBlob } from './python';

const at = (path: string) => `${import.meta.env.BASE_URL}${path}`;

/**
 * A file of a carried library the sandbox asked for, by its path ('three@0.187.0/build/three.module.js'): a Blob, or
 * null when no carried library has it (the sandbox tells the page's log). Only a library of the list, at its version,
 * in its carried folders, as a .js file of plain names
 */
export async function libraryBlob(path: string): Promise<Blob | null> {
  // glTF-Transform as a script imports it, and the app's extensions to it: the app's own modules (sandbox/libraries.js)
  const own = { 'gltf-transform/index.js': carried.gltfLibrary, 'gltf-transform/app.js': carried.gltfApp, 'canvas/index.js': carried.canvas, 'svg/index.js': carried.svg }[path];
  if (own) return fetchBlob(at(own), 'text/javascript');
  const lib = Object.entries(LIBRARIES).find(([name, l]) => path.startsWith(`${name}@${l.version}/`));
  if (!lib) return null;
  const [name, l] = lib;
  const rel = path.slice(`${name}@${l.version}/`.length);
  if (!/^(?:[\w.-]+\/)*[\w.-]+\.js$/.test(rel) || rel.split('/').some((s) => s === '.' || s === '..') || !l.dirs.some((d) => rel.startsWith(d))) return null;
  const r = await fetch(at(`lib/${path}`));
  if (r.status === 404) return null;
  if (!r.ok || (r.headers.get('content-type') ?? '').includes('text/html')) throw new Error(`${path}: ${r.status}`);
  const b = await r.blob();
  return new Blob([b], { type: 'text/javascript' });
}

let engine: Promise<Blob> | undefined;
/** gltf-transform's module (sandbox/gltf-engine.ts, bundled), for the shell's command and the 3D view's numbers */
export function gltfEngineFile(): Promise<Blob> {
  engine ??= fetchBlob(at(carried.gltfTransform), 'text/javascript');
  engine.catch(() => (engine = undefined));
  return engine;
}

/** One of the app's own modules as text, fetched once (a failed fetch is tried again next time) */
function source(path: string): () => Promise<string> {
  let text: Promise<string> | undefined;
  return () => {
    text ??= fetchBlob(at(path), 'text/javascript').then((b) => b.text());
    text.catch(() => (text = undefined));
    return text;
  };
}

/** The 3D view's module (sandbox/view-3d.js), as text */
export const view3dSource = source(carried.view3d);
/** The path tracer's module (src/lib/pathtracer, bundled), as text: what the 3D view draws a scene's shot with */
export const pathtracerSource = source(carried.pathtracer);
/** The same for a browser without WebGPU (src/lib/pathtracer/webgl2.ts, bundled), as text */
export const pathtracerWebgl2Source = source(carried.pathtracerWebgl2);
/** What plays a scene's animation in the 3D view (src/lib/scene/play.ts, bundled), as text */
export const playSource = source(carried.play);

let denoiser: Promise<Blob> | undefined;
/** The denoiser's module (sandbox/denoiser.ts, bundled with its weights): what finishes a path traced shot */
export function denoiserFile(): Promise<Blob> {
  denoiser ??= fetchBlob(at(carried.denoiser), 'text/javascript');
  denoiser.catch(() => (denoiser = undefined));
  return denoiser;
}
