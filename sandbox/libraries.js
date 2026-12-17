// The libraries the app carries (sandbox/libraries.json, which the build puts before this as LIBRARIES): a page in
// the sandbox and the shell's node import them by bare name ('three', 'three/addons/controls/OrbitControls.js') with
// no import map and no network, as their package's "exports" map the name. The app hands over each file when it is
// first imported (the sandbox page asks it over its port), never before. The build puts this file into the sandbox
// page's script (vite.config.ts), and the page gives libraryFile's source to the workers that run node, so it must
// keep to plain functions of what a worker has. It must not contain a closing script tag.
//   libraryFile(spec): the file of a carried library that a bare specifier names, as the app keeps it
//   ('three@0.187.0/build/three.module.js'; 'gltf-transform/…' for glTF-Transform's), or null when it names none.
//   libraryImports(path, code): what a library module imports, as files of carried libraries (relative specifiers
//   resolved from its own file, bare ones through libraryFile); what names none is left out.

function libraryFile(spec) {
  // glTF-Transform, bundled by the app (sandbox/gltf-library.ts) for both of its packages, and the extensions the app
  // adds, under a name of its own (sandbox/gltf-app.ts)
  if (spec === '@gltf-transform/core' || spec === '@gltf-transform/extensions') return 'gltf-transform/index.js';
  if (spec === 'app:gltf') return 'gltf-transform/app.js';
  for (const name of Object.keys(LIBRARIES)) {
    if (spec !== name && !spec.startsWith(name + '/')) continue;
    const lib = LIBRARIES[name];
    const sub = '.' + spec.slice(name.length);
    const at = name + '@' + lib.version + '/';
    for (const key of Object.keys(lib.exports)) {
      const target = lib.exports[key];
      if (key === sub) return at + target;
      if (!key.endsWith('/*') || !sub.startsWith(key.slice(0, -1))) continue;
      const rest = sub.slice(key.length - 1);
      if (/^(?:[\w.-]+\/)*[\w.-]+\.js$/.test(rest) && !rest.split('/').some((s) => s === '.' || s === '..')) return at + target.slice(0, -1) + rest;
    }
    return null;
  }
  return null;
}

function libraryImports(path, code) {
  const out = [];
  const re = /(\b(?:import|export)\b[\w\s{},*$]*?\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)(['"])([^'"\n]+)\2/g;
  for (const m of code.matchAll(re)) {
    const spec = m[3];
    if (!/^\.{1,2}\//.test(spec)) {
      const f = libraryFile(spec);
      if (f) out.push(f);
      continue;
    }
    const parts = path.split('/').slice(0, -1);
    for (const seg of spec.split('/')) {
      if (seg === '..') parts.pop();
      else if (seg && seg !== '.') parts.push(seg);
    }
    // Not above its library's own folder
    if (parts.length > 1 && parts[0] === path.split('/')[0]) out.push(parts.join('/'));
  }
  return out;
}
