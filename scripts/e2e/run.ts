// End-to-end tests on the production build: builds the app against the mock providers, serves it with the real
// security headers (CSP, Trusted Types), and runs each flow in a fresh browser with no CSP violation, console error,
// uncaught error or request to another origin than the app's and the mock's allowed in any of its pages (the app, the
// key vault, the fetch page, the sandbox) and workers, and keyboard focus checks (focus.ts) on the screens they reach;
// in Chromium, accessibility checks (a11y.ts) there too (in other engines a11y() does nothing and no report is written).
// The build's sizes are compared with scripts/sizes.json (scripts/sizes.ts): one that moved fails the run.
//
//   npm run e2e                       every flow
//   npm run e2e -- --flows chat,backup  some of them
//   npm run e2e -- --changed          those a change since main needs, committed or not (covers.ts), saying which were
//                                     left out; --changed <ref> for a change since another commit
//   npm run e2e -- --shard 1/3        the first of three parts, which take about as long as each other (CI's machines)
//   npm run e2e -- --record           also writes in flows.json what the flows load (covers.ts)
//   npm run e2e -- --report <folder>  runs nothing: the accessibility report over the parts whose reports are in the folder
//   npm run e2e -- --workers 1        one at a time (by default as many at once as the CPU has cores, up to 4)
//   npm run e2e -- --headed           in a visible browser
//   npm run e2e -- --browser webkit   in WebKit or Firefox (chromium by default)
//
// A flow that fails is run once more at the end, alone, and fails the run only if it fails again: on a busy machine
// (CI's macOS runner) a page can miss a wait it meets alone. The flows that passed only then are named in the summary.
// Flows run side by side, each worker in a browser of its own (in one shared browser the pages wait on each other's
// drawing, and the run is hardly faster), a flow that deploys on a server and a copy of the build of its own, and a flow that measures time (alone) after the
// others, by itself. Each line is printed as its flow
// ends. Starts its own mock server (scripts/mock/, on a free port: one already running may be an older
// version) with its waits cut short, and stops everything it started. A screenshot at the end of each flow (and of a
// failing one), the screenshots a flow takes at its steps (in a folder named after it, at the width it runs at and at
// a phone's), and, in Chromium, the accessibility report (a11y-report.json) go to
// .claude/artifacts/branches/<branch>/screens/e2e/.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { availableParallelism } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { chromium, devices, firefox, webkit, type Browser, type BrowserContext, type BrowserContextOptions, type ConsoleMessage, type Page, type Request } from 'playwright';
import { fieldsOf, isOneOf, messageOf, recordOf, stringsOf } from '../../src/lib/parse.ts';
import { mockEnv } from '../mock/env.ts';
import { checkSizes } from '../sizes.ts';
import { check, describe, failing, parseReport, report, type Finding } from './a11y.ts';
import { areasOf, changedSince, COVERS, coversFile, flowsFor, parseCovers, readFlows, shardOf, type Engine, type MadeOf } from './covers.ts';
import { checkFocus } from './focus.ts';
import { WAIT_MS, within } from './flows/helpers.ts';
import { FLOWS, type Flow } from './flows/index.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const TMP = join(ROOT, 'tmp/e2e');

/** The longest any mock wait lasts (scripts/mock/http.mjs): the flows wait for what they check, not for the pace */
const MOCK_MAX_WAIT_MS = '2';
/** The longest a flow may take, over twice what the longest does on CI: one that waits for ever fails by its name, and the others go on */
const FLOW_MAX_MS = 10 * 60_000;

function args() {
  const a = process.argv.slice(2);
  const value = (flag: string) => {
    const i = a.indexOf(flag);
    return i >= 0 ? a[i + 1] : undefined;
  };
  const workers = Number(value('--workers') ?? Math.min(4, availableParallelism()));
  if (!Number.isInteger(workers) || workers < 1) throw new Error('--workers takes a whole number from 1');
  const engines = { chromium, firefox, webkit };
  const browser = value('--browser') ?? 'chromium';
  if (!isOneOf(['chromium', 'firefox', 'webkit'], browser)) throw new Error('--browser takes chromium, firefox or webkit');
  const engine: Engine = browser === 'webkit' ? 'webkit' : 'chromium';
  const names = value('--flows')?.split(',');
  const unknown = names?.filter((n) => !FLOWS.some((f) => f.name === n));
  if (unknown?.length) throw new Error(`--flows: there is no flow ${unknown.join(', ')}`);
  const [, shard, of] = /^(\d+)\/(\d+)$/.exec(value('--shard') ?? '1/1')?.map(Number) ?? [];
  if (!shard || !of || shard > of) throw new Error('--shard takes the part and how many there are, as 1/3');
  const since = value('--changed');
  return {
    names,
    changed: a.includes('--changed') ? (since && !since.startsWith('--') ? since : 'main') : undefined,
    shard,
    of,
    record: a.includes('--record'),
    report: value('--report'),
    workers,
    headed: a.includes('--headed'),
    browser: engines[browser],
    engine
  };
}

const o = args();

/** What a run without --flows takes: in CI, not those about the path tracer */
const ALL = process.env.CI ? FLOWS.filter((f) => !f.pathTracer) : FLOWS;

/** Screenshots being taken of a page, and when the last one ended (markScreenshots) */
const shooting = new WeakMap<Page, { taking: number; ended: number }>();
/**
 * What WebKit logs that is no problem of the app's: its own line for each style the CSP refuses, which the violation
 * listener tells too (with the directive and the element); a style attribute refused in markup parsed off the page
 * (DOMParser, as DOMPurify parses: it styles nothing, and other browsers do not report it), told on the document; and
 * the <style> Playwright puts in every frame for a screenshot, while one of its page is taken and a moment after
 */
const webkitNoise = (m: ConsoleMessage) => {
  if (/^Refused to apply a stylesheet because its hash|^CSP violation: style-src-attr blocked inline on #document /.test(m.text())) return true;
  const page = m.page();
  const s = page && shooting.get(page);
  return !!s && m.text().startsWith('CSP violation: style-src-elem blocked inline ') && (s.taking > 0 || Date.now() - s.ended < 1000);
};
/**
 * What WebKit logs, as an error, of a Blob's bytes being read (arrayBuffer, stream) when their page goes away: the app
 * copies a changed conversation as its page is hidden, and a reload cuts that off (what is not copied yet is, at the
 * next start). Bytes that cannot be read, a blob: URL that is gone and a fetch refused are each told in other words.
 * So is the look for a new release (version.json), which the next start makes again, and a write to a cache (the mark a
 * start leaves in one), whose rejection the app takes: one it does not is an "Unhandled Promise Rejection". Playwright
 * takes what WebKit says, "Cannot load blob:http://…", apart at its first colon
 */
const webkitCutOff = (e: Error) =>
  (e.name === 'Cache API operation failed' && e.message === 'Context is stopped') ||
  e.message.endsWith(' due to access control checks.') && (e.name === 'Cannot load blob' || (e.name === 'Fetch API cannot load http' && /^\/localhost:\d+\/version\.json /.test(e.message)));
function markScreenshots(page: Page) {
  const s = { taking: 0, ended: 0 };
  shooting.set(page, s);
  const screenshot = page.screenshot.bind(page);
  page.screenshot = async (options) => {
    s.taking++;
    try {
      return await screenshot(options);
    } finally {
      s.taking--;
      s.ended = Date.now();
    }
  };
}

async function up(url: string) {
  for (let i = 0; i < 100; i++) {
    if (await fetch(url).then(() => true, () => false)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer().listen(0, () => {
      const address = s.address();
      if (!address || typeof address === 'string') return fail(new Error(`The server listens at ${address}, not at a port`));
      s.close(() => ok(address.port));
    });
    s.on('error', fail);
  });
}

/** What the files of every build so far were made of */
const madeOf: MadeOf = { config: [], files: {} };

/** Runs vite build (vite.config.ts here) into outDir with the mock providers (and env) */
async function build(mock: string, outDir: string, env: Record<string, string> = {}) {
  const file = `${outDir}.made-of.json`;
  await new Promise<void>((ok, fail) =>
    spawn('npx', ['vite', 'build', '--config', join(import.meta.dirname, 'vite.config.ts'), '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error'], {
      cwd: ROOT,
      env: { ...process.env, ...mockEnv(mock), ...env, E2E_MADE_OF: file },
      stdio: 'inherit'
    })
      .on('error', fail)
      .on('exit', (code) => (code ? fail(new Error(`vite build ended with ${code}`)) : ok()))
  );
  const { config, files } = fieldsOf(JSON.parse(readFileSync(file, 'utf8')));
  madeOf.config = stringsOf(config);
  Object.assign(madeOf.files, recordOf(files, stringsOf));
}

/** Adds what the context's pages request of the app to paths, as its files are named; not what the Service Worker keeps by itself */
const watchLoads = (context: BrowserContext, url: string, paths: Set<string>) =>
  context.on('request', (r) => {
    if (r.url().startsWith(url) && !r.serviceWorker()) paths.add(decodeURIComponent(new URL(r.url()).pathname.slice(1)).replace(/^$|\/$/, '$&index.html'));
  });

/** The files whose code a visit to the app loads though nothing is done in it: what it starts with, and what it loads ahead once the browser is idle (src/components/lazy.tsx) */
async function everyVisit(url: string): Promise<Set<string>> {
  const browser = await o.browser.launch();
  const context = await browser.newContext(CONTEXT);
  const paths = new Set<string>();
  watchLoads(context, url, paths);
  const page = await context.newPage();
  await page.goto(url);
  // Asked for after the app asked: called back after it
  await page.evaluate(() => new Promise<void>((done) => ('requestIdleCallback' in window ? requestIdleCallback(() => done()) : setTimeout(done, 2500))));
  await page.waitForLoadState('networkidle');
  await browser.close();
  return new Set([...paths].flatMap((p) => madeOf.files[p] ?? []));
}

/** Serves dir with the real headers on a free port; the server goes in children, to be stopped */
async function serve(dir: string, children: ChildProcess[]) {
  const port = await freePort();
  children.push(spawn('node', [join(ROOT, 'scripts/serve-with-headers.mjs'), dir, String(port)], { stdio: 'ignore' }));
  const url = `http://localhost:${port}/`;
  if (!(await up(url))) throw new Error(`The build is not served at ${url}`);
  return url;
}

function screensDir() {
  let branch = 'main';
  try {
    branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    /* not a checkout: the default name */
  }
  const dir = join(ROOT, '.claude/artifacts/branches', branch, 'screens/e2e');
  // Only this run's: no failure shot left from an earlier one
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** The phone size each step screenshot is also taken at */
const PHONE = { width: 375, height: 812 };

/**
 * The options of a phone's browser in each engine (newContext({ phone: true })): Chrome on an Android phone, Safari on an
 * iPhone, each with its user agent, touch and scale; Firefox, which emulates no phone, at a phone's size only
 */
const phoneOptions = (): BrowserContextOptions => {
  const { defaultBrowserType: _, ...phone } = o.browser === webkit ? devices['iPhone 15'] : devices['Pixel 7'];
  return o.browser === firefox ? { viewport: phone.viewport } : phone;
};

/** Waits until nothing scrolls for a few frames (after a resize, the conversation keeps its end in view) */
const still = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => {
        let last = '';
        let same = 0;
        const frame = () => {
          const now = [...document.querySelectorAll('*')].map((e) => e.scrollTop).join();
          same = now === last ? same + 1 : 0;
          last = now;
          if (same >= 3) done();
          else requestAnimationFrame(frame);
        };
        frame();
      })
  );

/** The sites a flow serves, by who may request them: the page (its address, or the start of the addresses of its pages) */
type Reach = Record<'fetch' | 'sandbox', { origins: string[]; page: string }>;

/** Console errors that are expected */
const EXPECTED = [
  // Every page's CSP refuses peer connections in browsers that know the directive; Chrome does not, and says so
  "Unrecognized Content-Security-Policy directive 'webrtc'",
  // Requests made while offline (the update flow): the update check, model lists
  'net::ERR_INTERNET_DISCONNECTED'
];

/**
 * Collects what must not happen in any page or frame of the context: console errors, which include every CSP and
 * Trusted Types violation (the sandbox's too), uncaught errors and rejections (but those the flow expects), and requests (fetches, navigations,
 * windows, workers' and the Service Worker's requests, web sockets) to an origin not in allowed, or, for the sites a
 * flow serves (reach), from anything but the fetch page (reach.fetch) or the sandbox's pages (reach.sandbox). The violation listener adds a plain line naming
 * the directive and the page; the browser runs it before each document's own scripts, out of the CSP's reach (not in
 * the sandbox, which has no origin)
 */
async function watch(context: BrowserContext, problems: Set<string>, allowed: Set<string>, expected: string[], reach: Reach) {
  const leaves = (url: string, from: string) => {
    const u = new URL(url);
    const origin = u.origin.replace(/^ws/, 'http');
    const served = (reach.fetch.origins.includes(origin) && from === reach.fetch.page) || (reach.sandbox.origins.includes(origin) && from.startsWith(reach.sandbox.page));
    if (/^(https?|wss?):$/.test(u.protocol) && !allowed.has(origin) && !served) problems.add(`request to ${u.origin}${u.pathname} from ${from}`);
  };
  const by = (r: Request) => {
    if (r.serviceWorker()) return 'the Service Worker';
    try {
      return r.frame().url().split(/[?#]/)[0] || 'a new page';
    } catch {
      return 'a navigation';
    }
  };
  context.on('request', (r) => leaves(r.url(), by(r)));
  context.on('page', (p) => p.on('websocket', (w) => leaves(w.url(), p.url())));
  if (o.browser === webkit) context.on('page', markScreenshots);
  context.on('console', (m) => {
    if (m.type() === 'error' && !(o.browser === webkit && webkitNoise(m)) && ![...EXPECTED, ...expected].some((x) => m.text().includes(x))) problems.add(`console error${m.location().url ? ` in ${m.location().url}` : ''}: ${m.text()}`);
  });
  context.on('weberror', (e) => {
    if (!(o.browser === webkit && webkitCutOff(e.error())) && !expected.some((x) => e.error().message.includes(x))) problems.add(`uncaught: ${e.error().message}`);
  });
  await context.addInitScript(() =>
    document.addEventListener('securitypolicyviolation', (e) =>
      console.error(`CSP violation: ${e.effectiveDirective} blocked ${e.blockedURI || 'inline'} on ${e.target instanceof Node ? e.target.nodeName : String(e.target)} in ${location.href.split(/[?#]/)[0]}`)
    )
  );
}

/** The options of every context. English, so the flows can find things by their labels */
const CONTEXT = { locale: 'en-US', viewport: { width: 1280, height: 860 }, acceptDownloads: true };

/** A fresh, watched browser context, from fresh() */
async function newContext(fresh: () => Promise<BrowserContext>, problems: Set<string>, allowed: Set<string>, expected: string[], reach: Reach) {
  const context = await fresh();
  // A browser launched with its context opens a page: the flows open their own
  for (const p of context.pages()) await p.close();
  context.setDefaultTimeout(WAIT_MS);
  await watch(context, problems, allowed, expected, reach);
  return context;
}

/** The report of a whole set run in parts: the findings of each, and that no flow was in none of them */
function reportParts(folder: string) {
  const parts = readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((f) => basename(f) === 'a11y-report.json')
    .map((f) => parseReport(JSON.parse(readFileSync(join(folder, f), 'utf8'))));
  const ran = new Set(parts.flatMap((p) => p.flows));
  const missing = ALL.filter((f) => !ran.has(f.name)).map((f) => f.name);
  for (const line of report(parts.flatMap((p) => p.findings), join(folder, 'a11y-report-all.json'), [...ran], !missing.length)) console.error(line);
  console.error(missing.length ? `No part ran ${missing.join(', ')}.` : `Every flow ran: ${ran.size} in ${parts.length} parts.`);
  if (missing.length) process.exitCode = 1;
}

/** Compares what each flow loads with flows.json, and writes it there with --record; whether each load is in it */
function checkCovers(loaded: Map<string, Set<string>>, visit: ReadonlySet<string>, seconds: Map<string, number>): boolean {
  const covers = parseCovers(JSON.parse(readFileSync(join(ROOT, COVERS), 'utf8')));
  const lacking: string[] = [];
  for (const [name, paths] of loaded) {
    const areas = areasOf(paths, madeOf.files, visit);
    const cover = covers[name];
    const missing = cover ? [...areas].filter((a) => !cover.loads.includes(a)) : [...areas];
    if (missing.length || !cover) lacking.push(`  ${name}: ${missing.join(', ') || 'has no entry'}`);
    const { loads = [], seconds: known } = cover ?? {};
    // A run of every flow records what they load now; one of some, what they load besides
    covers[name] = { seconds: { ...known, [o.engine]: known?.[o.engine] ?? seconds.get(name) }, loads: loaded.size === FLOWS.length ? [...areas] : [...new Set([...loads, ...areas])] };
  }
  if (o.record) {
    writeFileSync(join(ROOT, COVERS), coversFile(Object.fromEntries(Object.entries(covers).filter(([name]) => FLOWS.some((f) => f.name === name)))));
    console.error(`Wrote what the flows load: ${COVERS}`);
    return true;
  }
  if (!lacking.length) return true;
  console.error([`What a flow loads is missing in ${COVERS}, by which --changed chooses flows:`, ...lacking, `  Record it: npm run e2e -- --record --flows ${lacking.map((l) => l.trim().split(':')[0]).join(',')}`].join('\n'));
  return false;
}

async function main() {
  const children: ChildProcess[] = [];
  const stop = () => children.forEach((c) => c.kill());
  process.on('exit', stop);
  process.on('SIGINT', () => process.exit(130));
  const started = Date.now();
  try {
    const mockPort = await freePort();
    const mock = `http://localhost:${mockPort}`;
    children.push(spawn('node', [join(ROOT, 'scripts/mock/server.mjs'), String(mockPort)], { stdio: 'ignore', env: { ...process.env, MOCK_MAX_WAIT_MS } }));
    if (!(await up(`${mock}/api/v1/models`))) throw new Error(`The mock server did not start on ${mock}`);
    console.error('Building the app against the mock providers…');
    const app = join(TMP, 'app');
    await build(mock, app);
    const sizes = checkSizes(app);
    const shared = await serve(app, children);
    const visit = await everyVisit(shared);
    const covers = parseCovers(JSON.parse(readFileSync(join(ROOT, COVERS), 'utf8')));
    let chosen: Flow[] = o.names ? FLOWS.filter((f) => o.names?.includes(f.name)) : ALL;
    if (o.changed !== undefined) {
      const changed = changedSince(o.changed, ROOT);
      const { names, why } = flowsFor(changed, { flows: chosen.map((f) => f.name), covers, madeOf, everyVisit: visit, modules: readFlows(ROOT) });
      const left = chosen.filter((f) => !names.has(f.name)).map((f) => (f.pathTracer ? `${f.name} (not in CI)` : f.name));
      chosen = chosen.filter((f) => names.has(f.name));
      console.error([`Changed since ${o.changed}: ${changed.length} files`, ...why, `Running ${chosen.length} flows${chosen.length ? `: ${chosen.map((f) => f.name).join(', ')}` : ''}`, left.length ? `Left out ${left.length}, which CI runs: ${left.join(', ')}` : 'Left out none'].join('\n'));
    }
    const flows = shardOf(chosen, covers, o.engine, o.shard, o.of);
    if (o.of > 1) console.error(`Part ${o.shard} of ${o.of}: ${flows.length} of ${chosen.length} flows`);
    const loaded = new Map(flows.map((f) => [f.name, new Set<string>()]));
    const seconds = new Map<string, number>();
    /** Builds made with a flow's own values (Flow.env), and their servers, by those values */
    const built = new Map<string, Promise<string>>();
    const builtWith = (env: Record<string, string>) => {
      const key = JSON.stringify(env);
      let site = built.get(key);
      if (!site) {
        const dir = join(TMP, 'builds', String(built.size));
        site = (async () => {
          await build(mock, dir, env);
          return serve(dir, children);
        })();
        built.set(key, site);
      }
      return site;
    };
    /** The build and its server for a flow: its own copy for a flow that deploys, on which deploy() puts a new release */
    const site = async (flow: Flow) => {
      const notDeploying = () => Promise.reject(new Error(`${flow.name} is not marked as one that deploys`));
      if (flow.env) return { url: await builtWith(flow.env), deploy: notDeploying };
      if (!flow.deploys) return { url: shared, deploy: notDeploying };
      const dir = join(TMP, 'sites', flow.name);
      rmSync(dir, { recursive: true, force: true });
      cpSync(app, dir, { recursive: true });
      let releases = 0;
      const deploy = async () => {
        await build(mock, `${dir}-next`, { E2E_RENAME: `r${++releases}` });
        renameSync(dir, `${dir}-old`);
        renameSync(`${dir}-next`, dir);
        rmSync(`${dir}-old`, { recursive: true, force: true });
      };
      return { url: await serve(dir, children), deploy };
    };

    const screens = screensDir();
    const findings: Finding[] = [];
    /** Runs the flow; whether it passed */
    const runFlow = async (fresh: (o: BrowserContextOptions, phone: boolean) => Promise<BrowserContext>, flow: Flow): Promise<boolean> => {
      const t0 = Date.now();
      const { url, deploy } = await site(flow);
      const tmp = join(TMP, 'flows', flow.name);
      rmSync(tmp, { recursive: true, force: true });
      mkdirSync(tmp, { recursive: true });
      // Where requests may go: the app (with the vault and the fetch page on its origin) and the providers it was built
      // with, all answered by the mock
      const allowed = new Set([new URL(url).origin, ...Object.values(mockEnv(mock)).map((u) => new URL(u).origin)]);
      const problems = new Set<string>();
      const contexts: BrowserContext[] = [];
      const open = async ({ phone = false } = {}) => {
        // In WebKit, Playwright routes no request of a page a Service Worker controls: none for a flow that serves sites
        const options = { ...(o.browser === webkit && (flow.reach || flow.sandboxReach) ? { serviceWorkers: 'block' as const } : {}), ...(phone ? phoneOptions() : {}) };
        const reach = { fetch: { origins: flow.reach ?? [], page: `${url}fetch/` }, sandbox: { origins: flow.sandboxReach ?? [], page: `${url}sandbox/` } };
        const context = await newContext(() => fresh(options, phone), problems, allowed, flow.expected ?? [], reach);
        contexts.push(context);
        watchLoads(context, url, loaded.get(flow.name) ?? new Set());
        return context;
      };
      const page = await (await open()).newPage();
      const a11y = async (screen: string) => {
        if (o.browser !== chromium) return;
        const found = await check(page, screen);
        findings.push(...found);
        for (const f of found.filter(failing)) problems.add(`accessibility: ${describe(f)}`);
      };
      const focus = async (screen: string) => {
        for (const p of await checkFocus(page, screen)) problems.add(`focus hidden: ${p}`);
      };
      let shots = 0;
      const shot = async (name: string, { phone = true, moving = false } = {}) => {
        const n = String(++shots).padStart(2, '0');
        const file = (width: number) => join(screens, flow.name, `${n}-${name.replace(/ /g, '-')}-${width}.png`);
        // Off any tooltip
        await page.mouse.move(0, 0);
        const size = page.viewportSize();
        if (!size) throw new Error('The page has no viewport size');
        await page.screenshot({ path: file(size.width), animations: moving ? 'allow' : 'disabled' });
        if (!phone || moving || size.width === PHONE.width) return;
        await page.setViewportSize(PHONE);
        await still(page);
        await page.screenshot({ path: file(PHONE.width), animations: 'disabled' });
        await page.setViewportSize(size);
        // Before the flow goes on: what it clicks next is where it was
        await still(page);
      };
      // Printed at once when the flow ends, not mixed with the lines of the flows running beside it
      const lines: string[] = [];
      try {
        await within(FLOW_MAX_MS, 'the flow to end', flow.run({ page, url, mock, newContext: open, tmp, deploy, a11y, focus, shot }));
        // Off any tooltip
        await page.mouse.move(0, 0);
        await page.screenshot({ path: join(screens, `${flow.name}.png`), animations: 'disabled' });
        if (problems.size) throw new Error('Problems in the pages');
        lines.push(`  ✓ ${flow.name}: ${flow.label} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
        seconds.set(flow.name, Math.round((Date.now() - t0) / 1000));
        return true;
      } catch (e) {
        lines.push(`  ✗ ${flow.name}: ${flow.label} (${((Date.now() - t0) / 1000).toFixed(1)} s)`, `    ${messageOf(e).trim().replace(/\n+/g, '\n    ')}`);
        for (const p of problems) lines.push(`    ${p}`);
        const pages = contexts.flatMap((c) => c.pages());
        for (const [i, p] of pages.entries()) {
          const path = join(screens, `failed-${flow.name}${i ? `-${i + 1}` : ''}.png`);
          await p.screenshot({ path }).catch(() => {});
          lines.push(`    screenshot: ${path}`);
        }
        return false;
      } finally {
        console.error(lines.join('\n'));
        // A page that hangs may keep its browser from closing: it is left, and ends with the run
        for (const c of contexts) await within(30_000, 'a browser to close', c.close()).catch((e: unknown) => console.error(`  ${flow.name}: ${messageOf(e)}`));
      }
    };
    /** Runs the flows, as many at once as workers; the names of those that failed */
    const runAll = async (list: Flow[], workers: number) => {
      const queue = [...list];
      // The first worker takes every flow that draws in 3D, one after the other, then what is left
      const next = (worker: number) => {
        const at = queue.findIndex((f) => !!f.draws3d === (worker === 0));
        return at >= 0 ? queue.splice(at, 1)[0] : worker === 0 ? queue.shift() : undefined;
      };
      const failed: string[] = [];
      await Promise.all(
        Array.from({ length: Math.min(workers, list.length) }, async (_, worker) => {
          // A browser for the worker's flows; in WebKit, whose fresh contexts are private browsing (its IndexedDB stores
          // no Blob), one with a profile on disk for each context. A phone's in Chromium is Chromium as Chrome is, not its
          // headless shell: Chrome's site isolation puts the sandbox's frames in processes of their own, which the
          // browser sizes (made when a flow first asks for one)
          const browser = o.browser === webkit ? null : await o.browser.launch({ headless: !o.headed });
          let phoneBrowser: Promise<Browser> | undefined;
          const fresh = async (options: BrowserContextOptions, phone: boolean) => {
            if (phone && o.browser === chromium) return (await (phoneBrowser ??= chromium.launch({ headless: !o.headed, channel: 'chromium' }))).newContext({ ...CONTEXT, ...options });
            return browser ? browser.newContext({ ...CONTEXT, ...options }) : webkit.launchPersistentContext(mkdtempSync(join(TMP, 'profile-')), { ...CONTEXT, ...options, headless: !o.headed });
          };
          for (let flow = next(worker); flow; flow = next(worker)) if (!(await runFlow(fresh, flow))) failed.push(flow.name);
          await browser?.close();
          await (await phoneBrowser)?.close();
        })
      );
      return failed;
    };
    const first = [...(await runAll(flows.filter((f) => !f.alone), o.workers)), ...(await runAll(flows.filter((f) => f.alone), 1))];
    if (first.length) console.error(`Running again, alone: ${first.join(', ')}`);
    const failed = first.length ? await runAll(flows.filter((f) => first.includes(f.name)), 1) : [];
    const flaky = first.filter((name) => !failed.includes(name));
    if (o.browser === chromium) for (const line of report(findings, join(screens, 'a11y-report.json'), flows.map((f) => f.name), flows.length === FLOWS.length)) console.error(line);
    else console.error('Accessibility: not checked (Chromium only).');
    const covered = o.browser !== chromium || checkCovers(loaded, visit, seconds);
    console.error(sizes.lines.join('\n'));
    console.error(
      `${flows.length - failed.length}/${flows.length} flows passed in ${Math.round((Date.now() - started) / 1000)} s, ${Math.min(o.workers, flows.length)} at a time.${flaky.length ? ` Passed only when run again: ${flaky.join(', ')}.` : ''}${failed.length ? ` Failed: ${failed.join(', ')}.` : ''} Screenshots: ${screens}`
    );
    if (failed.length || !sizes.ok || !covered) process.exitCode = 1;
  } finally {
    stop();
    rmSync(TMP, { recursive: true, force: true });
  }
}

if (o.report) reportParts(resolve(o.report));
else {
  await main();
  // A browser that did not close would keep the run from ending; with none, it has ended before this
  setTimeout(() => process.exit(), 1000).unref();
}
