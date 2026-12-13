// What the Service Worker (sw/sw.js) is told of a build (vite.config.ts serviceWorkerPlugin): the scripts, stylesheets
// and fonts it caches at install (precache), every file under assets/ (assets), and the libraries the app carries
// (libs: under lib/, each library's folder or file once). Neither a carried library nor a part only some use (the
// chunks of a module named *.on-use.ts or .tsx, and what only they import) is precached: someone who never makes a
// page, a script or a 3D model that needs one downloads none of it. Each is cached once used, and kept across updates
// while a build still has it (an asset's name and a library's folder or file carry its hash or version), so it works
// offline after.

export interface ServiceWorkerLists {
  precache: string[];
  assets: string[];
  libs: string[];
}

/** A script of the build as Rollup tells of it: its file, its name (the module it stands for, without extension), and how it is reached */
export interface BuiltChunk {
  fileName: string;
  isEntry: boolean;
  imports: string[];
  dynamicImports: string[];
  name: string;
}

const ON_USE = /\.on-use$/;

/**
 * The scripts reached only through an import of a part only some use: all but those an entry reaches by its imports
 * and by its dynamic imports of other modules
 */
export function onUseFiles(chunks: BuiltChunk[]): Set<string> {
  const byName = new Map(chunks.map((c) => [c.fileName, c]));
  const reached = new Set<string>();
  const reach = (name: string) => {
    if (reached.has(name)) return;
    reached.add(name);
    const c = byName.get(name);
    if (!c) return;
    c.imports.forEach(reach);
    for (const d of c.dynamicImports) if (!ON_USE.test(byName.get(d)?.name ?? '')) reach(d);
  };
  for (const c of chunks) if (c.isEntry) reach(c.fileName);
  return new Set(chunks.map((c) => c.fileName).filter((f) => !reached.has(f)));
}

/**
 * The lists for a build's files (paths from the build's top: 'assets/a-1.js', 'lib/three@0.187.0/build/three.module.js'),
 * leaving out of precache the files onUse names
 */
export function serviceWorkerLists(files: string[], base: string, onUse: Set<string> = new Set()): ServiceWorkerLists {
  const assets = files
    .filter((f) => f.startsWith('assets/'))
    .map((f) => `${base}${f}`)
    .sort();
  const precache = files
    .filter((f) => f.startsWith('assets/') && /\.(js|css|woff2)$/.test(f) && !onUse.has(f))
    .map((f) => `${base}${f}`)
    .sort();
  const libs = [...new Set(files.filter((f) => f.startsWith('lib/')).map((f) => `${base}${/^lib\/[^/]+\//.exec(f)?.[0] ?? f}`))].sort();
  return { precache, assets, libs };
}
