// What everyone downloads, and what opening the scene editor and each of its modes downloads, compared with the numbers recorded in
// scripts/sizes.json: the Service Worker's install list (the precache sw.js holds: scripts/sw-lists.ts), its files
// gzipped and counted, and the JS loaded before the first screen in each language (scripts/perf/size.ts). Measured on
// the production build made against the mock providers, as npm run e2e builds it, which checks its own build against
// the file. The editor is not in the app yet, so its numbers come from a build of its own (scripts/editor-size.ts)
// that only npm run sizes makes: e2e checks the app's numbers alone. A change that moves a number rewrites the file
// in its commit, so the growth shows in the diff:
//
//   npm run sizes               builds the app and compares
//   npm run sizes -- --write    builds the app and rewrites scripts/sizes.json
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fieldsOf, finiteOf, stringsOf } from '../src/lib/parse.ts';
import { editorSizes } from './editor-size.ts';
import { mockEnv } from './mock/env.ts';
import { startupSize } from './perf/size.ts';

const ROOT = resolve(import.meta.dirname, '..');
const FILE = join(ROOT, 'scripts/sizes.json');
export const REWRITE = 'npm run sizes -- --write';

/**
 * What each number is, and by how much it may move before the check fails: a size by 1 KB, which the hashes in file
 * names and the mock's port (a few bytes after gzip) stay well within; a count not at all
 */
const MEASURES = {
  precacheGzipBytes: { what: "The Service Worker's install list (precache in sw.js): its files gzipped (level 9), summed", margin: 1024 },
  precacheFiles: { what: 'How many files that list holds', margin: 0 },
  firstScreenJsGzipBytesJa: { what: 'The JS loaded before the first screen, UI in Japanese (scripts/perf/size.ts), gzipped', margin: 1024 },
  firstScreenJsGzipBytesEn: { what: 'The same, UI in English', margin: 1024 },
  firstScreenJsGzipBytesZh: { what: 'The same, UI in Chinese', margin: 1024 },
  editorOpenedGzipBytes: { what: 'What opening the scene editor loads (scripts/editor-size.ts), in the layout mode it opens in: its JS and CSS gzipped, without the path tracer, which only Render needs, nor the other modes, and without the UI text', margin: 1024 },
  editorWithPathTracerGzipBytes: { what: 'The same with everything it loads later: the path tracers, of which the first Render loads the one the browser runs (the WebGPU one, or the WebGL2 one), and the modes', margin: 1024 },
  editorAnimationModeGzipBytes: { what: 'What opening the animation mode adds to the editor opened: its timeline and the code that animates, gzipped', margin: 1024 }
} as const;

type Measure = keyof typeof MEASURES;
export type Sizes = Record<Measure, number>;
/** The numbers of the app's build */
export type AppSizes = Omit<Sizes, 'editorOpenedGzipBytes' | 'editorWithPathTracerGzipBytes' | 'editorAnimationModeGzipBytes'>;
const NAMES = Object.keys(MEASURES).filter((k): k is Measure => k in MEASURES);

/** The numbers of the build in dir */
export function measureSizes(dir: string): AppSizes {
  const sw = readFileSync(join(dir, 'sw.js'), 'utf8');
  const list = /^self\.__PRECACHE__ = (.*);$/m.exec(sw)?.[1];
  if (!list) throw new Error(`${join(dir, 'sw.js')} holds no install list (self.__PRECACHE__ = …)`);
  const precache = stringsOf(JSON.parse(list)).map((url) => url.slice(url.indexOf('assets/')));
  const js = startupSize(dir).js;
  return {
    precacheGzipBytes: precache.reduce((n, f) => n + gzipSync(readFileSync(join(dir, f)), { level: 9 }).length, 0),
    precacheFiles: precache.length,
    firstScreenJsGzipBytesJa: js.ja,
    firstScreenJsGzipBytesEn: js.en,
    firstScreenJsGzipBytesZh: js.zh
  };
}

/** The numbers the file records; one missing or not a number is absent */
export function parseSizes(raw: unknown): Partial<Sizes> {
  const out: Partial<Sizes> = {};
  for (const name of NAMES) {
    const value = finiteOf(fieldsOf(fieldsOf(raw)[name]).value);
    if (value !== undefined) out[name] = value;
  }
  return out;
}

/** The file's text for the numbers measured */
export function sizesFile(measured: Sizes): string {
  const about = `Written by \`${REWRITE}\`; npm run sizes (and, for the app's numbers, npm run e2e) fails when one moves by more than its margin (a size 1 KB, a count at all)`;
  const entries = Object.fromEntries(NAMES.map((name) => [name, { value: measured[name], what: MEASURES[name].what }]));
  return `${JSON.stringify({ about, ...entries }, null, 2)}\n`;
}

export interface SizeRow {
  name: Measure;
  recorded: number | undefined;
  measured: number;
  /** Whether it moved by more than its margin (or was not recorded) */
  moved: boolean;
}

/** Each number measured against the one recorded */
export function compareSizes(recorded: Partial<Sizes>, measured: Partial<Sizes>): SizeRow[] {
  return NAMES.flatMap((name) => {
    const m = measured[name];
    const r = recorded[name];
    return m === undefined ? [] : [{ name, recorded: r, measured: m, moved: r === undefined || Math.abs(m - r) > MEASURES[name].margin }];
  });
}

/** The comparison as lines to print: every number when one moved, else one line */
export function sizesReport(rows: SizeRow[]): string[] {
  if (!rows.some((r) => r.moved)) return ['Sizes: as recorded in scripts/sizes.json.'];
  const signed = (n: number) => (n > 0 ? `+${n}` : String(n));
  return [
    'Sizes: what is downloaded moved (scripts/sizes.json):',
    ...rows.map(({ name, recorded, measured, moved }) => `  ${moved ? '✗' : ' '} ${name}: ${recorded ?? 'none'} → ${measured}${recorded === undefined ? '' : ` (${signed(measured - recorded)})`}`)
  ];
}

async function editorNumbers() {
  const { opened, withPathTracer, modes } = await editorSizes();
  return { editorOpenedGzipBytes: opened, editorWithPathTracerGzipBytes: withPathTracer, editorAnimationModeGzipBytes: modes.animation };
}

const recorded = () => parseSizes(existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : {});

/** Compares the build in dir with the file: whether it holds, and the lines to print, with the command that records the new numbers when it does not */
export function checkSizes(dir: string): { ok: boolean; lines: string[] } {
  const rows = compareSizes(recorded(), measureSizes(dir));
  const ok = !rows.some((r) => r.moved);
  return { ok, lines: ok ? sizesReport(rows) : [...sizesReport(rows), `  Once the change is weighed, record the new numbers: ${REWRITE}`] };
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const dir = join(ROOT, 'tmp/sizes');
  // Against the mock's usual address (npm run mock), as e2e builds against its own: only the port differs
  const built = spawnSync('npx', ['vite', 'build', '--outDir', dir, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, env: { ...process.env, ...mockEnv('http://localhost:8787') }, stdio: 'inherit' });
  if (built.status !== 0) process.exit(built.status ?? 1);
  if (process.argv.includes('--write')) {
    const measured = { ...measureSizes(dir), ...(await editorNumbers()) };
    console.log(sizesReport(compareSizes(recorded(), measured)).join('\n'));
    writeFileSync(FILE, sizesFile(measured));
    console.log(`Wrote ${FILE}: commit it with the change.`);
  } else {
    const rows = compareSizes(recorded(), { ...measureSizes(dir), ...(await editorNumbers()) });
    console.log([...sizesReport(rows), ...(rows.some((r) => r.moved) ? [`  Once the change is weighed, record the new numbers: ${REWRITE}`] : [])].join('\n'));
    if (rows.some((r) => r.moved)) process.exitCode = 1;
  }
}
