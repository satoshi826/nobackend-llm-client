// Checks the dependency rules of docs/principles.md §5 (no tooling needed):
//   lib → state → components → features, one way only; features use each other only through logic.ts or index.ts;
//   the logic (src/state outside screen/, and each feature's logic.ts with what it reaches) knows no screen; the
//   filesystem (src/lib/vfs) knows nothing of models, the app's state or its words;
//   only src/main.tsx loads features; the key vault and the fetch page do not depend on the app, and run only the
//   code from outside their folder that is listed in PAGE_CODE; the shell (src/lib/shell), the path tracer
//   (src/lib/pathtracer) and bpy (src/lib/bpy) import nothing outside themselves;
//   the CLI's page (cli/page) knows no screen either, and the app nothing of the CLI;
//   the sandbox's scripts (sandbox/) run nothing of the app's but the shell and the names rule of the filesystem.
// Tests are exempt (they may wire features together). Exit code 1 when a rule is broken.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const ROOT = resolve(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../..');
const rel = (p) => relative(ROOT, p).split(sep).join('/');
const isTest = (f) => /\.test\.tsx?$/.test(f);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

function resolveImport(from, spec) {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(from), spec.replace(/\?.*$/, ''));
  for (const cand of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) {
    try {
      if (statSync(cand).isFile()) return cand;
    } catch {
      /* try the next one */
    }
  }
  return null;
}

/** The imports of a file: each with whether it only brings types (erased when built, so no code of it runs) */
function importsOf(file) {
  const src = readFileSync(file, 'utf8');
  return [...src.matchAll(/(?:^|[\s;])(?:import|export)\s(type\s)?[^'"`]*?from\s+['"]([^'"]+)['"]|(?<![\w.$])import\(\s*['"]([^'"]+)['"]\s*\)|^import\s+['"]([^'"]+)['"]/gm)].map((m) => ({
    spec: m[2] ?? m[3] ?? m[4],
    typeOnly: !!m[1]
  }));
}

const RULES = [
  { name: 'lib-is-independent', from: /^src\/lib\//, to: /^src\/(state|components|features)\//, why: 'lib/ is pure logic and storage' },
  {
    name: 'vfs-knows-no-model',
    from: /^src\/lib\/vfs\//,
    to: /^src\/(lib\/(chat|tools|providers|i18n)|state|features)\//,
    why: 'the filesystem is a part of its own: what a model may do is its clients\' to apply'
  },
  { name: 'state-has-no-ui', from: /^src\/state\//, to: /^src\/(components|features)\//, why: 'state/ must not import UI or features' },
  { name: 'core-ui-knows-no-feature', from: /^src\/components\//, to: /^src\/features\//, why: 'core components use components/extensions.ts instead' },
  { name: 'only-the-entry-loads-features', from: /^src\/(?!features\/|main\.tsx$)/, to: /^src\/features\//, why: 'features are loaded from src/features/index.ts by main.tsx' },
  { name: 'nothing-knows-the-cli', from: /^(?!cli\/)/, to: /^cli\//, why: 'the CLI stands on the app, never the app on it' },
  { name: 'vault-is-separate', from: /^vault\//, to: /^src\/(state|components|features)\//, why: 'the key vault page must not depend on the app' },
  { name: 'pathtracer-is-carried', from: /^(?!src\/lib\/pathtracer\/)/, to: /^src\/lib\/pathtracer\//, why: 'the path tracer joins the app as a file of its own (scripts/carried.ts) that only the 3D view loads: no module of the app imports it' },
  { name: 'bpy-joins-in-one-place', from: /^(?!src\/lib\/bpy\/|sandbox\/(bpy|bpy-blend)\.ts$)/, to: /^src\/lib\/bpy\//, why: 'bpy is joined to the app in one place, a script of its own that only a Python running code that imports bpy loads, and its part for .blend files as another' },
  { name: 'blend-has-one-door', from: /^src\/lib\/bpy\/blend\/(?!core\.ts$)/, to: /^src\/lib\/bpy\/(?!blend\/)/, why: 'bpy’s part for .blend files is loaded by itself, and takes what it shares with bpy from blend/core.ts' },
  { name: 'fetch-is-separate', from: /^fetch\//, to: /^src\/(state|components|features)\//, why: 'the fetch page must not depend on the app' }
];

const files = [...walk(join(ROOT, 'src')), ...walk(join(ROOT, 'vault')), ...walk(join(ROOT, 'fetch')), ...walk(join(ROOT, 'sandbox')), ...walk(join(ROOT, 'cli/page'))].filter((f) => !isTest(f));
/** What the sandbox's scripts may run from outside their folder: they run on untrusted input next to code a model wrote */
const SANDBOX_CODE = /^(src\/lib\/shell\/|src\/lib\/vfs\/names\.ts$|src\/lib\/parse\.ts$|src\/lib\/scene\/(scatter|parts)\.ts$|src\/lib\/bpy\/)/;
/** A library the app carries, bundled into one file of its own (scripts/carried.ts): its entry may import its packages */
const CARRIED = new Map([
  ['sandbox/gltf-engine.ts', /^@gltf-transform\/(core|extensions)$/],
  ['sandbox/gltf-library.ts', /^@gltf-transform\/(core|extensions)$/],
  // Node's modules as the shell's node gives them to the script that loads this one (sandbox/node.js), left out of its bundle
  ['sandbox/canvas-library.ts', /^node:(fs|buffer)$/],
  ['sandbox/png.ts', /^three\/examples\/jsm\/libs\/fflate\.module\.js$/],
  ['sandbox/denoiser.ts', /^oidn-webgpu$/]
]);
const problems = [];
let edges = 0;
for (const file of files) {
  const from = rel(file);
  for (const { spec, typeOnly } of importsOf(file)) {
    const target = resolveImport(file, spec);
    if (from.startsWith('sandbox/') && !typeOnly && !CARRIED.get(from)?.test(spec) && !(target && (rel(target).startsWith('sandbox/') || SANDBOX_CODE.test(rel(target)))))
      problems.push(`sandbox-runs-little: ${from} → ${target ? rel(target) : spec} (the sandbox runs only its own code, the shell, src/lib/vfs/names.ts, src/lib/parse.ts, and src/lib/scene/scatter.ts and parts.ts, src/lib/bpy, and a carried library’s file the packages CARRIED lists for it)`);
    // The shell knows files only through its ShellFs and nothing of models or the app: no package, no other module
    if (from.startsWith('src/lib/shell/') && !(target && rel(target).startsWith('src/lib/shell/')))
      problems.push(`shell-is-alone: ${from} → ${target ? rel(target) : spec} (src/lib/shell imports nothing outside itself)`);
    // The path tracer is a part of its own, as the shell is: nothing of the app, no package (three.js least of all)
    if (from.startsWith('src/lib/pathtracer/') && !(target && rel(target).startsWith('src/lib/pathtracer/')))
      problems.push(`pathtracer-is-alone: ${from} → ${target ? rel(target) : spec} (src/lib/pathtracer imports nothing outside itself)`);
    if (from.startsWith('src/lib/bpy/') && !(target && rel(target).startsWith('src/lib/bpy/')))
      problems.push(`bpy-is-alone: ${from} → ${target ? rel(target) : spec} (src/lib/bpy imports nothing outside itself)`);
    if (!target) continue;
    edges++;
    const to = rel(target);
    if (!typeOnly && !/^(src\/lib\/bpy\/blend\/|sandbox\/bpy-blend\.ts$)/.test(from) && /^src\/lib\/bpy\/blend\/(?!core\.ts$)/.test(to))
      problems.push(`blend-loads-by-itself: ${from} → ${to} (only a run that names a .blend file loads what reads and writes them: sandbox/bpy-blend.ts)`);
    for (const r of RULES) if (r.from.test(from) && r.to.test(to)) problems.push(`${r.name}: ${from} → ${to} (${r.why})`);
    // A feature may use another feature only through that feature's logic.ts (its logic) or index.ts (its views)
    const a = /^src\/features\/([^/]+)\//.exec(from);
    const b = /^src\/features\/([^/]+)\/(.+)$/.exec(to);
    if ((a || from.startsWith('cli/')) && b && a?.[1] !== b[1] && !/^(logic|index)\.tsx?$/.test(b[2])) problems.push(`features-use-public-api: ${from} → ${to} (use src/features/${b[1]}/logic.ts or index.ts)`);
  }
}

// The logic runs without a screen, which follows its signals: src/state outside screen/, each feature's logic.ts, and the
// CLI's page, with all they reach
const LOGIC = /^(src\/(state\/(?!screen\/)|features\/[^/]+\/logic\.ts$)|cli\/page\/)/;
const SCREEN = /^src\/(state\/screen|components)\/|\.tsx$/;
/** Each file reached, and the one that imports it (none: where the logic starts) */
const reachedBy = new Map(files.filter((f) => LOGIC.test(rel(f))).map((f) => [f, undefined]));
for (const file of reachedBy.keys())
  for (const { spec } of importsOf(file)) {
    const target = resolveImport(file, spec);
    if (!target || !/\.tsx?$/.test(target)) continue;
    if (!SCREEN.test(rel(target))) {
      if (!reachedBy.has(target)) reachedBy.set(target, file);
      continue;
    }
    const way = [rel(target)];
    for (let f = file; f; f = reachedBy.get(f)) way.unshift(rel(f));
    problems.push(`logic-knows-no-screen: ${way.join(' → ')} (the logic runs without a screen, which follows its signals)`);
  }

/**
 * The code each separate page runs from outside its own folder: the scripts its entry reaches through imports that
 * bring code, and packages. Everything here runs on the page's origin, where the key vault holds the keys and the fetch
 * page reaches any address, so a file joining a list is reviewed for that before it is added. The lists are in
 * scripts/lint/page-code.json, which the app's build reads too: the messages.ts files there keep all their languages
 * (vite.config.ts languageChunksPlugin).
 */
const PAGE_CODE = JSON.parse(readFileSync(join(ROOT, 'scripts/lint/page-code.json'), 'utf8'));

for (const [page, listed] of Object.entries(PAGE_CODE)) {
  const reached = new Set();
  const seen = new Set();
  const todo = [join(ROOT, page, 'main.ts')];
  while (todo.length) {
    const file = todo.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const { spec, typeOnly } of importsOf(file)) {
      if (typeOnly) continue;
      if (!spec.startsWith('.')) {
        reached.add(spec);
        continue;
      }
      const target = resolveImport(file, spec);
      if (!target || !/\.tsx?$/.test(target)) continue;
      if (!rel(target).startsWith(`${page}/`)) reached.add(rel(target));
      todo.push(target);
    }
  }
  for (const f of reached)
    if (!listed.includes(f))
      problems.push(`${page}-code-is-listed: ${page}/main.ts now runs ${f} (it would run on the ${page} page's origin: review it, then add it to PAGE_CODE)`);
  for (const f of listed) if (!reached.has(f)) problems.push(`${page}-code-is-listed: ${page}/main.ts no longer runs ${f} (remove it from PAGE_CODE)`);
}

if (problems.length) {
  console.error(`Dependency rules broken (${problems.length}):\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`Dependency rules OK (${files.length} files, ${edges} imports checked)`);
