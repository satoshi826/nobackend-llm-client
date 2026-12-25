// What a user downloads when the scene editor is opened, gzipped (level 9) like the other sizes: the JS and CSS of
// the editor's dev page (scripts/scene-editor/main.ts), built on its own because the app's build holds no editor yet.
// It is built with Vite's defaults plus the plugins that change what the code is (Preact, Tailwind), not with
// vite.config.ts, whose plugins make the app's pages, its Service Worker and its CSP. What is left out: the UI text
// of each language (virtual:language/* becomes an empty module, as does anything else virtual:), which the app's
// numbers count per language, and the carried libraries, the Service Worker and what a Python run loads for .blend
// files (?sandbox-part), which the editor does not use.
import tailwindcss from '@tailwindcss/vite';
import preact from '@preact/preset-vite';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { build, type Plugin, type Rollup } from 'vite';

const ROOT = resolve(import.meta.dirname, '..');
const ENTRY = resolve(ROOT, 'scripts/scene-editor/main.ts');
/** The modes loaded when they first open, by the module their `load` imports (the layout mode is the editor opened) */
const MODES = { animation: 'src/features/scene-editor/extensions/animation/timeline.tsx' };

export type EditorSizes = { opened: number; withPathTracer: number; modes: Record<keyof typeof MODES, number> };

const leftOut: Plugin = {
  name: 'left-out',
  enforce: 'pre',
  resolveId: (id) => (/^virtual:|\?sandbox-part$/.test(id) ? `\0left-out:${id}` : undefined),
  load: (id) => (id.startsWith('\0left-out:') ? 'export default {}' : undefined)
};

/**
 * The editor when opened (its entry and what that imports, and the CSS), with everything it loads later (the path
 * tracer, the modes), and what opening each mode adds to it
 */
export async function editorSizes(): Promise<EditorSizes> {
  const result = await build({
    root: ROOT,
    configFile: false,
    logLevel: 'silent',
    plugins: [leftOut, preact(), tailwindcss()],
    build: { write: false, rollupOptions: { input: ENTRY } }
  });
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((r) => ('output' in r ? r.output : []));
  const gz = (data: string | Uint8Array) => gzipSync(data, { level: 9 }).length;
  const chunks = new Map(outputs.flatMap((o): [string, Rollup.OutputChunk][] => (o.type === 'chunk' ? [[o.fileName, o]] : [])));
  const css = outputs.reduce((n, o) => n + (o.type === 'asset' && o.fileName.endsWith('.css') ? gz(o.source) : 0), 0);
  // The chunks a chunk loads: itself, and those it imports statically, through each other
  const loads = (name: string, into = new Set<string>()): Set<string> => {
    const chunk = chunks.get(name);
    if (!chunk || into.has(name)) return into;
    into.add(name);
    for (const next of chunk.imports) loads(next, into);
    return into;
  };
  const opened = new Set<string>();
  for (const chunk of chunks.values()) if (chunk.isEntry) loads(chunk.fileName, opened);
  const sum = (names: Iterable<string>) => [...names].reduce((n, name) => n + gz(chunks.get(name)?.code ?? ''), 0);
  const added = (module: string): number => {
    const chunk = [...chunks.values()].find((c) => c.facadeModuleId === resolve(ROOT, module));
    if (!chunk) throw new Error(`The editor's build has no chunk of its own for ${module}`);
    return sum([...loads(chunk.fileName)].filter((name) => !opened.has(name)));
  };
  const modes = { animation: added(MODES.animation) };
  return { opened: css + sum(opened), withPathTracer: css + sum(chunks.keys()), modes };
}
