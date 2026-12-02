// The app ax:call and ax:check run sessions in (app.ts starts it on first use): the dev server and a headless Chromium,
// kept between calls so a call does not wait for them to start. Each session runs in a browser context of its own
// (its own IndexedDB), so testers can run side by side. It stops after IDLE_MS without a call.
//
//   POST /run {scene, turns, variant?}  →  {printed, state} (harness.ts), or 500 with the error
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { APP_FILE, LOCK_FILE, ROOT, type AppInfo } from './app.ts';
import type { Turn } from './session.ts';

const IDLE_MS = 10 * 60_000;

const vite = await createServer({ root: ROOT, logLevel: 'error', server: { port: 0, host: '127.0.0.1' }, optimizeDeps: { entries: ['scripts/ax/call/harness.html'] } });
await vite.listen();
const browser = await chromium.launch();
const harness = `${vite.resolvedUrls!.local[0]}scripts/ax/call/harness.html`;

async function run(scene: string, turns: Turn[], variant?: 'classic') {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    // The dev server may reload the page once, when it first prepares the dependencies or a file changes
    for (let tries = 0; ; tries++) {
      await page.goto(harness);
      try {
        await page.waitForFunction(() => !!window.axRun, null, { timeout: 30_000 });
        return await page.evaluate(([s, t, v]) => window.axRun!(s, t, v), [scene, turns, variant] as const);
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
    if ((JSON.parse(readFileSync(APP_FILE, 'utf8')) as AppInfo).pid === process.pid) rmSync(APP_FILE);
  } catch {
    // another one's, or none
  }
  await browser.close();
  await vite.close();
  process.exit(0);
}
process.on('SIGTERM', () => void stop());

const http = createHttpServer(async (req, res) => {
  if (req.url === '/ping') return res.end('ok');
  if (req.method !== 'POST' || req.url !== '/run') return res.writeHead(404).end();
  running++;
  try {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { scene, turns, variant } = JSON.parse(body) as { scene: string; turns: Turn[]; variant?: 'classic' };
    const out = JSON.stringify(await run(scene, turns, variant));
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(out);
  } catch (e) {
    res.writeHead(500).end(String(e));
  } finally {
    running--;
    idle();
  }
});
http.listen(0, '127.0.0.1', () => {
  const { port } = http.address() as { port: number };
  const info: AppInfo = { url: `http://127.0.0.1:${port}`, pid: process.pid, stamp: statSync(import.meta.filename).mtimeMs };
  writeFileSync(APP_FILE, JSON.stringify(info));
  rmSync(LOCK_FILE, { force: true });
  idle();
});
