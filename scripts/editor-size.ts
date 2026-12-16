// What a user downloads when the scene editor is opened, gzipped (level 9) like the other sizes: the JS and CSS of
// the editor's dev page (scripts/scene-editor/main.ts), built on its own because the app's build holds no editor yet.
// It is built with Vite's defaults plus the plugins that change what the code is (Preact, Tailwind), not with
// vite.config.ts, whose plugins make the app's pages, its Service Worker and its CSP. What is left out: the UI text
// of each language (virtual:language/* becomes an empty module, as does anything else virtual:), which the app's
// numbers count per language, and the carried libraries and the Service Worker, which the editor does not use.
import tailwindcss from '@tailwindcss/vite';
import preact from '@preact/preset-vite';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { build, type Plugin, type Rollup } from 'vite';

const ROOT = resolve(import.meta.dirname, '..');
const ENTRY = resolve(ROOT, 'scripts/scene-editor/main.ts');

const emptyVirtual: Plugin = {
  name: 'empty-virtual',
  enforce: 'pre',
  resolveId: (id) => (id.startsWith('virtual:') ? `\0${id}` : undefined),
  load: (id) => (id.startsWith('\0virtual:') ? 'export default {}' : undefined)
};

/** The editor when opened (its entry and what that imports, and the CSS), and with what it loads later (the path tracer) */
export async function editorSizes(): Promise<{ opened: number; withPathTracer: number }> {
  const result = await build({
    root: ROOT,
    configFile: false,
    logLevel: 'silent',
    plugins: [emptyVirtual, preact(), tailwindcss()],
    build: { write: false, rollupOptions: { input: ENTRY } }
  });
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((r) => ('output' in r ? r.output : []));
  const gz = (data: string | Uint8Array) => gzipSync(data, { level: 9 }).length;
  const chunks = new Map(outputs.flatMap((o): [string, Rollup.OutputChunk][] => (o.type === 'chunk' ? [[o.fileName, o]] : [])));
  const css = outputs.reduce((n, o) => n + (o.type === 'asset' && o.fileName.endsWith('.css') ? gz(o.source) : 0), 0);
  // The chunks loaded at once: the entry's, and those it imports statically, through each other
  const opened = new Set<string>();
  const visit = (name: string) => {
    const chunk = chunks.get(name);
    if (!chunk || opened.has(name)) return;
    opened.add(name);
    chunk.imports.forEach(visit);
  };
  for (const chunk of chunks.values()) if (chunk.isEntry) visit(chunk.fileName);
  const sum = (names: Iterable<string>) => [...names].reduce((n, name) => n + gz(chunks.get(name)?.code ?? ''), 0);
  return { opened: css + sum(opened), withPathTracer: css + sum(chunks.keys()) };
}
