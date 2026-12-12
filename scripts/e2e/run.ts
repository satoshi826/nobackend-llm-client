// End-to-end tests on the production build: builds the app against the mock providers, serves it with the real
// security headers (CSP, Trusted Types), and runs each flow in a fresh browser with no CSP violation, console error,
// uncaught error or request to another origin than the app's and the mock's allowed in any of its pages (the app, the
// key vault, the fetch page, the sandbox) and workers, and keyboard focus checks (focus.ts) on the screens they reach;
// in Chromium, accessibility checks (a11y.ts) there too (in other engines a11y() does nothing and no report is written).
//
//   npm run e2e                       every flow
//   npm run e2e -- --flows chat,lock  some of them
//   npm run e2e -- --workers 1        one at a time (by default as many at once as the CPU has cores, up to 4)
//   npm run e2e -- --headed           in a visible browser
//   npm run e2e -- --browser webkit   in WebKit or Firefox (chromium by default)
//
// A flow that fails is run once more at the end, alone, and fails the run only if it fails again: on a busy machine
// (CI's macOS runner) a page can miss a wait it meets alone. The flows that passed only then are named in the summary.
// Flows run side by side, each worker in a browser of its own (in one shared browser the pages wait on each other's
// drawing, and the run is hardly faster), and a flow that deploys on a server and a copy of the build of its own. Each line is printed as its flow
// ends. Starts its own mock server (scripts/mock/, on a free port: one already running may be an older
// version) with its waits cut short, and stops everything it started. A screenshot at the end of each flow (and of a
// failing one), the screenshots a flow takes at its steps (in a folder named after it, at the width it runs at and at
// a phone's), and, in Chromium, the accessibility report (a11y-report.json) go to
// .claude/artifacts/branches/<branch>/screens/e2e/.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, devices, firefox, webkit, type Browser, type BrowserContext, type BrowserContextOptions, type ConsoleMessage, type Page, type Request } from 'playwright';
import { isOneOf, messageOf } from '../../src/lib/parse.ts';
import { check, describe, failing, report, type Finding } from './a11y.ts';
import { checkFocus } from './focus.ts';
import { FLOWS, type Flow } from './flows/index.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const TMP = join(ROOT, 'tmp/e2e');
/** The providers the flows use, answered by the mock (README "Try it without real APIs") */
const mockEnv = (mock: string) => ({
  VITE_VENICE_BASE_URL: `${mock}/api/v1`,
  VITE_ANTHROPIC_BASE_URL: `${mock}/anthropic/v1`,
  VITE_OPENAI_BASE_URL: `${mock}/openai/v1`,
  VITE_TAVILY_BASE_URL: `${mock}/tavily`,
  VITE_JINA_BASE_URL: `${mock}/jina`
});

/** The longest any mock wait lasts (scripts/mock/http.mjs): the flows wait for what they check, not for the pace */
const MOCK_MAX_WAIT_MS = '2';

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
  return { flows: value('--flows')?.split(',') ?? FLOWS.map((f) => f.name), workers, headed: a.includes('--headed'), browser: engines[browser] };
}

const o = args();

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

/** Runs vite build into outDir with the mock providers (and env) */
const build = (mock: string, outDir: string, extra: string[] = [], env: Record<string, string> = {}) =>
  new Promise<void>((ok, fail) =>
    spawn('npx', ['vite', 'build', ...extra, '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, env: { ...process.env, ...mockEnv(mock), ...env }, stdio: 'inherit' })
      .on('error', fail)
      .on('exit', (code) => (code ? fail(new Error(`vite build ended with ${code}`)) : ok()))
  );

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
  context.on('console', (m) => {
    if (m.type() === 'error' && !(o.browser === webkit && webkitNoise(m)) && ![...EXPECTED, ...expected].some((x) => m.text().includes(x))) problems.add(`console error${m.location().url ? ` in ${m.location().url}` : ''}: ${m.text()}`);
  });
  context.on('weberror', (e) => {
    if (!expected.some((x) => e.error().message.includes(x))) problems.add(`uncaught: ${e.error().message}`);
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
  context.setDefaultTimeout(10_000);
  await watch(context, problems, allowed, expected, reach);
  return context;
}

async function main() {
  const flows = FLOWS.filter((f) => o.flows.includes(f.name));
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
    const shared = await serve(app, children);
    /** Builds made with a flow's own values (Flow.env), and their servers, by those values */
    const built = new Map<string, Promise<string>>();
    const builtWith = (env: Record<string, string>) => {
      const key = JSON.stringify(env);
      let site = built.get(key);
      if (!site) {
        const dir = join(TMP, 'builds', String(built.size));
        site = (async () => {
          await build(mock, dir, [], env);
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
        await build(mock, `${dir}-next`, ['--config', join(ROOT, 'scripts/e2e/vite.renamed.config.ts')], { E2E_RENAME: `r${++releases}` });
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
        return context;
      };
      const page = await (await open()).newPage();
      if (o.browser === webkit) markScreenshots(page);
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
        await flow.run({ page, url, mock, newContext: open, tmp, deploy, a11y, focus, shot });
        // Off any tooltip
        await page.mouse.move(0, 0);
        await page.screenshot({ path: join(screens, `${flow.name}.png`), animations: 'disabled' });
        if (problems.size) throw new Error('Problems in the pages');
        lines.push(`  ✓ ${flow.name}: ${flow.label} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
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
        for (const c of contexts) await c.close();
        console.error(lines.join('\n'));
      }
    };
    /** Runs the flows, as many at once as workers; the names of those that failed */
    const runAll = async (list: Flow[], workers: number) => {
      const queue = [...list];
      const failed: string[] = [];
      await Promise.all(
        Array.from({ length: Math.min(workers, list.length) }, async () => {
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
          for (let flow = queue.shift(); flow; flow = queue.shift()) if (!(await runFlow(fresh, flow))) failed.push(flow.name);
          await browser?.close();
          await (await phoneBrowser)?.close();
        })
      );
      return failed;
    };
    const first = await runAll(flows, o.workers);
    if (first.length) console.error(`Running again, alone: ${first.join(', ')}`);
    const failed = first.length ? await runAll(flows.filter((f) => first.includes(f.name)), 1) : [];
    const flaky = first.filter((name) => !failed.includes(name));
    if (o.browser === chromium) for (const line of report(findings, join(screens, 'a11y-report.json'), flows.length === FLOWS.length)) console.error(line);
    else console.error('Accessibility: not checked (Chromium only).');
    console.error(
      `${flows.length - failed.length}/${flows.length} flows passed in ${Math.round((Date.now() - started) / 1000)} s, ${Math.min(o.workers, flows.length)} at a time.${flaky.length ? ` Passed only when run again: ${flaky.join(', ')}.` : ''}${failed.length ? ` Failed: ${failed.join(', ')}.` : ''} Screenshots: ${screens}`
    );
    if (failed.length) process.exitCode = 1;
  } finally {
    stop();
    rmSync(TMP, { recursive: true, force: true });
  }
}

await main();
