// What each flow covers, and so which flows a change needs (npm run e2e -- --changed).
//
// A file whose code every visit to the app loads (at its start, or ahead once the browser is idle) needs every flow.
// What the app loads on demand is told by area, a folder of the source: flows.json names the areas each flow loads
// code of, recorded from what its pages request (--record). A file that is neither (the build, the mock, public/, a
// file no flow loads) needs every flow too, but for those of NO_FLOW.
//
// It cannot go stale unseen: every run in Chromium compares what its flows load with flows.json, and fails when a flow
// loads an area its entry lacks; a flow without an entry always runs (and fails npm test: covers.test.ts).
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fieldsOf, finiteOf, isRecord, stringsOf } from '../../src/lib/parse.ts';

/** What the build's files were made of (vite.config.ts), as paths from the repository's folder */
export interface MadeOf {
  /** The build's own config */
  config: string[];
  /** By the path a file is served at */
  files: Record<string, string[]>;
}

export interface Cover {
  /** How long it takes in CI in each engine, as its log says (this machine's time for a new flow, until then): the shards are balanced by it */
  seconds: { chromium?: number; webkit?: number };
  loads: string[];
}
export type Engine = keyof Cover['seconds'];

export const COVERS = 'scripts/e2e/flows.json';
const FLOWS_DIR = 'scripts/e2e/flows/';
/** Files that no flow runs or is served, unless the build has them */
const NO_FLOW = [
  /\.test\.tsx?$/,
  /\.md$/,
  /^src\/test-/,
  /^(docs|desktop|relay|\.claude|\.github)\//,
  /^scripts\/(ax|bpy-diff|lint|pathtracer|perf|scene-editor|shell-diff)\//,
  // Every run compares the sizes and what the flows load
  /^scripts\/(sizes\.json|e2e\/(covers\.ts|flows\.json|flows\/index\.ts))$/
];

/** The folder a file's code is told under: src/lib/scene, src/features/media, sandbox */
export const areaOf = (file: string) => /^src\/(lib|features|components)\/[^/]+(?=\/)/.exec(file)?.[0] ?? dirname(file);

export function parseCovers(raw: unknown): Record<string, Cover> {
  if (!isRecord(raw)) throw new Error(`${COVERS} is not an object`);
  return Object.fromEntries(
    Object.entries(raw).map(([name, v]) => {
      const { seconds, loads } = fieldsOf(v);
      const { chromium, webkit } = fieldsOf(seconds);
      return [name, { seconds: { chromium: finiteOf(chromium), webkit: finiteOf(webkit) }, loads: stringsOf(loads) }];
    })
  );
}

/** The file's text: a line for each flow, by name */
export const coversFile = (covers: Record<string, Cover>) =>
  `{\n${Object.entries(covers)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, c]) => `  ${JSON.stringify(name)}: ${JSON.stringify({ ...c, loads: [...c.loads].sort() })}`)
    .join(',\n')}\n}\n`;

/** The areas of the files served at `paths`, but for the code every visit loads */
export const areasOf = (paths: Iterable<string>, files: MadeOf['files'], everyVisit: ReadonlySet<string>) =>
  new Set([...paths].flatMap((p) => files[p] ?? []).filter((f) => !everyVisit.has(f)).map(areaOf));

/** The files changed since `base` forked from here, committed or not */
export function changedSince(base: string, root: string): string[] {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  return [...new Set([...git('diff', '--name-only', '--no-renames', '-z', `${base}...HEAD`), ...git('diff', '--name-only', '--no-renames', '-z', 'HEAD'), ...git('ls-files', '-z', '--others', '--exclude-standard')])];
}

/** The flows that run the code of each module of flows/: its own, and those of the modules that import it, through others too */
export function flowsByModule(texts: Record<string, string>): Map<string, string[]> {
  const modules = Object.entries(texts).map(([module, text]) => ({
    module,
    names: [...text.matchAll(/^ {2}name: '([\w-]+)',$/gm)].map((m) => m[1] ?? ''),
    imports: [...text.matchAll(/^import .* from '\.\/([\w-]+\.ts)';$/gm)].map((m) => m[1])
  }));
  return new Map(
    modules.map((m) => {
      const users = new Set([m]);
      for (const user of users) for (const by of modules) if (by.imports.includes(user.module)) users.add(by);
      users.forEach((u) => u.module === 'index.ts' && users.delete(u));
      return [`${FLOWS_DIR}${m.module}`, [...users].flatMap((u) => u.names)];
    })
  );
}
/** flowsByModule() of the modules in the repository */
export const readFlows = (root: string) => flowsByModule(Object.fromEntries(readdirSync(join(root, FLOWS_DIR)).map((f) => [f, readFileSync(join(root, FLOWS_DIR, f), 'utf8')])));

export interface Known {
  /** Every flow's name */
  flows: readonly string[];
  covers: Record<string, Cover>;
  madeOf: MadeOf;
  /** The files whose code every visit loads */
  everyVisit: ReadonlySet<string>;
  /** flowsByModule() */
  modules: ReadonlyMap<string, readonly string[]>;
}

/** The flows a change to these files needs, and why, a line for each reason */
export function flowsFor(changed: readonly string[], { flows, covers, madeOf, everyVisit, modules }: Known): { names: Set<string>; why: string[] } {
  const names = new Set<string>();
  const why = new Map<string, string[]>();
  const served = new Set(Object.values(madeOf.files).flat());
  const need = (file: string, reason: string, needed: readonly string[]) => {
    for (const f of needed) names.add(f);
    why.set(reason, [...(why.get(reason) ?? []), file]);
  };
  const unrecorded = flows.filter((f) => !covers[f]);
  if (unrecorded.length) need(unrecorded.join(', '), `not in ${COVERS} yet`, unrecorded);
  for (const file of changed) {
    const written = file.endsWith('/index.ts') ? undefined : modules.get(file);
    const area = areaOf(file);
    const loading = flows.filter((f) => covers[f]?.loads.includes(area));
    if (written) need(file, 'the flows written with it', written);
    else if (madeOf.config.includes(file)) need(file, 'every flow: it makes the build', flows);
    else if (everyVisit.has(file)) need(file, 'every flow: every visit loads it', flows);
    else if (!served.has(file) && NO_FLOW.some((r) => r.test(file))) need(file, 'no flow', []);
    else if (loading.length) need(file, `the ${loading.length} flows that load ${area}`, loading);
    else need(file, 'every flow: nothing tells which ones it needs', flows);
  }
  return { names, why: [...why].map(([reason, files]) => `  ${files.length > 4 ? `${files.slice(0, 3).join(', ')} and ${files.length - 3} more` : files.join(', ')}: ${reason}`) };
}

/** How many flows CI's machines run at once (run.ts takes as many as there are cores, up to 4): the same here on every machine, for each works out its own share */
const AT_ONCE: Record<Engine, number> = { chromium: 4, webkit: 3 };

/**
 * The flows of the shard-th of `of` machines, the longest first. A machine draws one 3D flow at a time beside its
 * others, so it takes as long as its 3D flows one after another, or as all its flows shared among those it runs at
 * once, if that is longer. Those flows go out first, then the others, the longest first, each to the machine that is
 * done soonest with it
 */
export function shardOf<F extends { name: string; draws3d?: boolean }>(flows: readonly F[], covers: Record<string, Cover>, engine: Engine, shard: number, of: number): F[] {
  const seconds = (f: F) => covers[f.name]?.seconds[engine] ?? 30;
  const machines: { drawn: number; total: number; flows: F[] }[] = Array.from({ length: of }, () => ({ drawn: 0, total: 0, flows: [] }));
  const longest = [...flows].sort((a, b) => seconds(b) - seconds(a));
  for (const f of [...longest.filter((f) => f.draws3d), ...longest.filter((f) => !f.draws3d)]) {
    const time = (m: { drawn: number; total: number }) => Math.max(m.drawn + (f.draws3d ? seconds(f) : 0), (m.total + seconds(f)) / AT_ONCE[engine]);
    const soonest = machines.reduce((a, b) => (time(b) < time(a) || (time(b) === time(a) && b.total < a.total) ? b : a));
    soonest.flows.push(f);
    soonest.total += seconds(f);
    if (f.draws3d) soonest.drawn += seconds(f);
  }
  return (machines[shard - 1]?.flows ?? []).sort((a, b) => seconds(b) - seconds(a));
}
