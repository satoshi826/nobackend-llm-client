// What the Service Worker (sw/sw.js) is told of a build (vite.config.ts serviceWorkerPlugin): the scripts, stylesheets
// and fonts it caches at install (precache), every file under assets/ (assets), and the libraries the app carries
// (libs: under lib/, each library's folder or file once). A carried library is never precached: someone who never
// makes a page, a script or a 3D view that imports one downloads none of it. It is cached once used, and kept across
// updates while a build still has it (its folder names its version, a file its hash), so it works offline after.

export interface ServiceWorkerLists {
  precache: string[];
  assets: string[];
  libs: string[];
}

/** The lists for a build's files (paths from the build's top: 'assets/a-1.js', 'lib/three@0.187.0/build/three.module.js') */
export function serviceWorkerLists(files: string[], base: string): ServiceWorkerLists {
  const assets = files
    .filter((f) => f.startsWith('assets/'))
    .map((f) => `${base}${f}`)
    .sort();
  const precache = assets.filter((f) => /\.(js|css|woff2)$/.test(f));
  const libs = [...new Set(files.filter((f) => f.startsWith('lib/')).map((f) => `${base}${/^lib\/[^/]+\//.exec(f)?.[0] ?? f}`))].sort();
  return { precache, assets, libs };
}
