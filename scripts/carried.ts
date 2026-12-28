// The libraries the app carries (sandbox/libraries.json; the sandbox resolves them in sandbox/libraries.js), and the
// app's own 3D files that go with them: glTF-Transform's command line (sandbox/gltf-engine.ts, bundled into one ES
// module), the 3D view (sandbox/view-3d.js, as it is), the path tracer the view draws a scene's shot with
// (src/lib/pathtracer, bundled into one ES module, and another for a browser without WebGPU), what plays a scene's animation in it as the scene editor does
// (src/lib/scene/play.ts, bundled into one ES module that leaves three.js to the view) and the denoiser of the path
// tracer's pictures (sandbox/denoiser.ts, bundled with oidn-webgpu and its weights into one ES module). All are served
// under lib/ (vite.config.ts carriedPlugin), out of the files the Service Worker caches at install
// (scripts/sw-lists.ts): fetched by the app on first use and handed to the sandbox, never loaded at startup. A
// library's files are its package's, at lib/<name>@<version>/<path>; the app's own are named by their hash.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { build } from 'vite';
import LIBRARY_LIST from '../sandbox/libraries.json' with { type: 'json' };
import { isRecord } from '../src/lib/parse';

const root = resolve(import.meta.dirname, '..');

export interface CarriedLibrary {
  name: string;
  /** The name it goes by ('three.js') */
  title: string;
  version: string;
  /** The package's folders whose .js files are carried ('build/') */
  dirs: string[];
  /** Its license file in the package */
  license: string;
  exports: Record<string, string>;
}

export const LIBRARIES: CarriedLibrary[] = Object.entries(LIBRARY_LIST).map(([name, l]) => ({ name, ...l }));

/** What the sandbox page is given of each: its version and exports (sandbox/libraries.js) */
export const sandboxLibraries = () => Object.fromEntries(LIBRARIES.map((l) => [l.name, { version: l.version, exports: l.exports }]));

/** The version installed of a package */
export function installedVersion(name: string): string {
  const pkg: unknown = JSON.parse(readFileSync(resolve(root, 'node_modules', name, 'package.json'), 'utf8'));
  if (!isRecord(pkg) || typeof pkg.version !== 'string') throw new Error(`${name}: no version in its package.json`);
  return pkg.version;
}

/** A carried file's path in its package ('build/three.module.js') when it is one the app serves, else null */
export function carriedPath(lib: CarriedLibrary, rel: string): string | null {
  if (!/^(?:[\w.-]+\/)*[\w.-]+\.js$/.test(rel) || rel.split('/').some((s) => s === '.' || s === '..')) return null;
  return lib.dirs.some((d) => rel.startsWith(d)) ? rel : null;
}

/** Every file of a library the app serves, by its path in the package */
export function libraryFiles(lib: CarriedLibrary): string[] {
  if (installedVersion(lib.name) !== lib.version) throw new Error(`sandbox/libraries.json names ${lib.name} ${lib.version}, but ${installedVersion(lib.name)} is installed`);
  const dir = resolve(root, 'node_modules', lib.name);
  return lib.dirs
    .flatMap((d) => readdirSync(resolve(dir, d), { recursive: true, encoding: 'utf8' }).map((f) => `${d}${f.split('\\').join('/')}`))
    .filter((f) => carriedPath(lib, f) !== null)
    .sort();
}

export const libraryFile = (lib: CarriedLibrary, rel: string) => readFileSync(resolve(root, 'node_modules', lib.name, rel));

/** A bundled file: its code, and the files of the repository it was made of */
interface OwnFile {
  code: string;
  madeOf: string[];
}

/** The app's own files, each under its hashed name ('lib/gltf-transform-1a2b3c4d.js'), and those names */
export interface OwnFiles {
  files: Map<string, OwnFile>;
  names: { gltfTransform: string; view3d: string; gltfLibrary: string; gltfApp: string; canvas: string; svg: string; pathtracer: string; pathtracerWebgl2: string; play: string; denoiser: string };
}

const hashed = (name: string, { code }: OwnFile) => `lib/${name}-${createHash('sha256').update(code).digest('hex').slice(0, 8)}.js`;

/** A module of the app's bundled into one file, with what it names in `external` left as imports */
async function bundled(entry: string, minify: boolean, external: RegExp[]): Promise<OwnFile> {
  const out = await build({
    configFile: false,
    logLevel: 'error',
    build: { write: false, minify, target: 'es2022', copyPublicDir: false, modulePreload: false, lib: { entry: resolve(root, entry), formats: ['es'], fileName: 'bundle' }, rollupOptions: { external } }
  });
  const chunks = (Array.isArray(out) ? out : [out]).flatMap((o) => ('output' in o ? o.output : [])).filter((c) => c.type === 'chunk');
  const [chunk, ...more] = chunks;
  if (!chunk || more.length) throw new Error(`${entry}: bundled into ${chunks.length} scripts, not one`);
  return { code: chunk.code, madeOf: chunk.moduleIds.filter((m) => isAbsolute(m) && !m.includes('/node_modules/')) };
}

/** The path tracer's entry: the one place it joins the app, as a file of its own that only the 3D view imports */
const PATHTRACER = 'src/lib/pathtracer/index.ts';
/** The same for a browser without WebGPU: only such a browser fetches it, and never the other */
const PATHTRACER_WEBGL2 = 'src/lib/pathtracer/webgl2.ts';

export async function ownFiles(minify: boolean): Promise<OwnFiles> {
  // The command line's glTF-Transform's NodeIO names node:fs and node:path, which its bundle leaves empty: its
  // PlatformIO is the one used. A script's NodeIO uses them: left for the script's node to give
  const [engine, library, appExtensions, canvas, svg, pathtracer, pathtracerWebgl2, play, denoiser] = await Promise.all([
    bundled('sandbox/gltf-engine.ts', minify, []),
    bundled('sandbox/gltf-library.ts', minify, [/^node:/]),
    bundled('sandbox/gltf-app.ts', minify, [/^@gltf-transform\/core$/]),
    bundled('sandbox/canvas-library.ts', minify, [/^node:/]),
    bundled('sandbox/svg-engine.ts', minify, []),
    bundled(PATHTRACER, minify, []),
    bundled(PATHTRACER_WEBGL2, minify, []),
    bundled('src/lib/scene/play.ts', minify, [/^three$/]),
    bundled('sandbox/denoiser.ts', minify, [])
  ]);
  const viewFile = resolve(root, 'sandbox/view-3d.js');
  const view = { code: readFileSync(viewFile, 'utf8'), madeOf: [viewFile] };
  const names = {
    gltfTransform: hashed('gltf-transform', engine),
    view3d: hashed('view-3d', view),
    gltfLibrary: hashed('gltf-transform-library', library),
    gltfApp: hashed('gltf-app', appExtensions),
    canvas: hashed('canvas', canvas),
    svg: hashed('svg', svg),
    pathtracer: hashed('pathtracer', pathtracer),
    pathtracerWebgl2: hashed('pathtracer-webgl2', pathtracerWebgl2),
    play: hashed('play', play),
    denoiser: hashed('denoiser', denoiser)
  };
  return {
    files: new Map([
      [names.gltfTransform, engine],
      [names.view3d, view],
      [names.gltfLibrary, library],
      [names.gltfApp, appExtensions],
      [names.canvas, canvas],
      [names.svg, svg],
      [names.pathtracer, pathtracer],
      [names.pathtracerWebgl2, pathtracerWebgl2],
      [names.play, play],
      [names.denoiser, denoiser]
    ]),
    names
  };
}

/** What Settings → Running code lists of what is carried: each part with its files (paths from the app's base) and their sizes */
export interface CarriedPart {
  id: string;
  name: string;
  version?: string;
  files: [path: string, bytes: number][];
}

export function carriedParts({ files, names }: OwnFiles): CarriedPart[] {
  const own = (path: string): [string, number] => [path, Buffer.byteLength(files.get(path)?.code ?? '')];
  const libraries = LIBRARIES.map((l) => ({
    id: l.name,
    name: l.title,
    version: l.version,
    files: libraryFiles(l).map((f): [string, number] => [`lib/${l.name}@${l.version}/${f}`, libraryFile(l, f).length])
  }));
  // The 3D view draws with three.js, its path tracer draws what three.js loaded, the player moves it, and the
  // denoiser finishes the path tracer's pictures: all go with it
  for (const l of libraries) if (l.id === 'three') l.files.push(own(names.view3d), own(names.pathtracer), own(names.pathtracerWebgl2), own(names.play), own(names.denoiser));
  return [...libraries, { id: 'gltf-transform', name: 'glTF-Transform', version: installedVersion('@gltf-transform/core'), files: [own(names.gltfTransform), own(names.gltfLibrary), own(names.gltfApp)] }, { id: 'pictures', name: 'canvas, rsvg-convert', files: [own(names.canvas), own(names.svg)] }];
}

/** What the denoiser holds of Intel's, as the licenses name it above the Apache-2.0 text */
export const INTEL_PARTS =
  'Intel Open Image Denoise: the reader of its weights in oidn-webgpu (lib/tza.js, Copyright 2018 Intel Corporation, Apache-2.0), and its weights (rt_hdr_alb_nrm_small.tza, unchanged from RenderKit/oidn-weights 28883d17, Copyright Intel Corporation, Apache-2.0)';

/** The licenses of what is carried, as one text */
export function carriedLicenses(): string {
  const parts = LIBRARIES.map((l) => `${l.name} ${l.version}\n\n${readFileSync(resolve(root, 'node_modules', l.name, l.license), 'utf8').trim()}`);
  // What the app's own files hold (gltf-transform; the pictures' deflate, in three.js's copy), with their license files
  for (const [p, file] of [['@gltf-transform/core', 'LICENSE.md'], ['@gltf-transform/extensions', 'LICENSE.md'], ['property-graph', 'LICENSE'], ['ktx-parse', 'LICENSE'], ['fflate', 'LICENSE']] as const)
    parts.push(`${p} ${installedVersion(p)}\n\n${readFileSync(resolve(root, 'node_modules', p, file), 'utf8').trim()}`);
  // The path tracer (src/lib/pathtracer): what it has written after three.js, three-gpu-pathtracer and Cycles
  parts.push(`The path tracer\n\n${readFileSync(resolve(root, 'src/lib/pathtracer/NOTICE.txt'), 'utf8').trim()}`);
  // The denoiser (sandbox/denoiser.ts): oidn-webgpu, what it is built with, and the weights of Open Image Denoise
  for (const [p, file] of [['oidn-webgpu', 'LICENSE'], ['@petamoriken/float16', 'LICENSE']] as const)
    parts.push(`${p} ${installedVersion(p)}\n\n${readFileSync(resolve(root, 'node_modules', p, file), 'utf8').trim()}`);
  // Two things of Intel's under Apache-2.0, whose text upstream gives without a copyright line of its own
  // (RenderKit/oidn-weights' LICENSE.txt, which sandbox/denoiser/LICENSE.txt is): the reader of the weights' file
  // inside oidn-webgpu (lib/tza.js, headed "Copyright 2018 Intel Corporation"), and the weights, unchanged
  parts.push(`${INTEL_PARTS}\n\n${readFileSync(resolve(root, 'sandbox/denoiser/LICENSE.txt'), 'utf8').trim()}`);
  // bpy (src/lib/bpy): how it was made, and Blender's glTF add-on, which its glTF writer was written after
  parts.push(`bpy\n\n${readFileSync(resolve(root, 'src/lib/bpy/NOTICE.txt'), 'utf8').trim()}`);
  // Which bpy's reader of OpenEXR pictures follows (src/lib/bpy/pictures)
  parts.push(`OpenEXR\n\n${readFileSync(resolve(root, 'src/lib/bpy/pictures/LICENSE-OpenEXR.txt'), 'utf8').trim()}`);
  return `${parts.join('\n\n---\n\n')}\n`;
}
