// The app ax:call and ax:check run sessions in (app.ts starts it on first use): the dev server and a headless Chromium,
// kept between calls so a call does not wait for them to start. Each session runs in a browser context of its own
// (its own IndexedDB), so testers can run side by side. It stops after IDLE_MS without a call.
//
//   POST /run {scene, turns}  →  {printed, state} (harness.ts), or 500 with the error
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'vite';
import { chromium, type Route } from 'playwright';
import { APP_FILE, LOCK_FILE, parseAppInfo, parseRun, ROOT, type AppInfo } from './app.ts';
import type { Turn } from './session.ts';
import { pyodidePackage, PYODIDE_CDN } from '../../pyodide-packages.ts';

const IDLE_MS = 10 * 60_000;

const vite = await createServer({ root: ROOT, logLevel: 'error', server: { port: 0, host: '127.0.0.1' }, optimizeDeps: { entries: ['scripts/ax/call/harness.html'] } });
await vite.listen();
const browser = await chromium.launch();
const local = vite.resolvedUrls?.local[0];
if (!local) throw new Error('The dev server gave no local address');
const harness = `${local}scripts/ax/call/harness.html`;
// Loaded by the dev server, as it imports the app's code; what it exports is checked as far as it can be, as a function
const isFixtures = (m: Record<string, unknown>): m is typeof import('./fixtures.ts') => typeof m.fetchFixture === 'function';
const fixtures = await vite.ssrLoadModule('/scripts/ax/call/fixtures.ts');
if (!isFixtures(fixtures)) throw new Error('scripts/ax/call/fixtures.ts exports no fetchFixture');
const { fetchFixture } = fixtures;

/**
 * The web as pages and code in the sandbox reach it (its network is on by default): what fetch_file would get from
 * the fixtures, and Pyodide's packages from a cache checked against its lock file (../../pyodide-packages.ts), else a
 * host of theirs answers 404 and any other cannot be reached, so a session never reaches the network but to fill that
 * cache, and runs the same each time
 */
async function web(route: Route) {
  const url = route.request().url();
  if (url.startsWith(PYODIDE_CDN)) {
    const wheel = await pyodidePackage(url);
    return wheel ? route.fulfill({ status: 200, body: wheel, headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' } }) : route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' } });
  }
  const got = fetchFixture(url);
  if ('miss' in got) return got.miss === 'failed' && got.failure.kind === 'status' ? route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' } }) : route.abort('internetdisconnected');
  return route.fulfill({ status: 200, body: Buffer.from(got.data), headers: { 'content-type': got.mime, 'access-control-allow-origin': '*' } });
}

async function run(scene: string, turns: Turn[]) {
  const context = await browser.newContext();
  await context.route((u) => /^https?:$/.test(u.protocol) && u.hostname !== '127.0.0.1', web);
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    // The dev server may reload the page once, when it first prepares the dependencies or a file changes
    for (let tries = 0; ; tries++) {
      await page.goto(harness);
      try {
        await page.waitForFunction(() => !!window.axRun, null, { timeout: 30_000 });
        return await page.evaluate(([s, t]) => {
          if (!window.axRun) throw new Error('The harness has no axRun');
          return window.axRun(s, t);
        }, [scene, turns] as const);
      } catch (e) {
        if (tries >= 2) throw new Error(`${String(e)}${errors.length ? `\n${errors.join('\n')}` : ''}`);
      }
    }
  } finally {
    await context.close();
  }
}

let running = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const idle = () => {
  clearTimeout(timer);
  timer = setTimeout(() => void (running ? idle() : stop()), IDLE_MS);
};
async function stop() {
  try {
    if (parseAppInfo(JSON.parse(readFileSync(APP_FILE, 'utf8')))?.pid === process.pid) rmSync(APP_FILE);
  } catch {
    // another one's, or none
  }
  await browser.close();
  await vite.close();
  process.exit(0);
}
process.on('SIGTERM', () => void stop());

const http = createHttpServer(async (req, res) => {
  if (req.url === '/ping') {
    res.end('ok');
    return;
  }
  if (req.method !== 'POST' || req.url !== '/run') {
    res.writeHead(404).end();
    return;
  }
  running++;
  try {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { scene, turns } = parseRun(JSON.parse(body));
    const out = JSON.stringify(await run(scene, turns));
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(out);
  } catch (e) {
    res.writeHead(500).end(String(e));
  } finally {
    running--;
    idle();
  }
});
http.listen(0, '127.0.0.1', () => {
  const address = http.address();
  if (!address || typeof address === 'string') throw new Error('The server listens on no port');
  const { port } = address;
  const info: AppInfo = { url: `http://127.0.0.1:${port}`, pid: process.pid, stamp: statSync(import.meta.filename).mtimeMs };
  writeFileSync(APP_FILE, JSON.stringify(info));
  rmSync(LOCK_FILE, { force: true });
  idle();
});
