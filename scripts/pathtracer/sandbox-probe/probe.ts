// Does the renderer work in the app's sandbox? Serves a production build (dist/, made by `npx vite build`) with its
// real headers, opens the app, frames each sandbox page as the app does (sandbox="allow-scripts allow-forms", the
// connect message, a private port), and has the page run one render on its main thread and one in a worker it starts
// from a blob, as the app's node and python workers start. The same render at the top level (the sandbox page opened
// directly: it has the same CSP and an origin) is what the times and the bits are compared with.
//   node --no-warnings=ExperimentalWarning scripts/pathtracer/sandbox-probe/probe.ts [chromium|webkit] [reps]
// Prints one JSON line for each case and a table.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { chromium, webkit, type Page } from 'playwright';
import { build } from 'rolldown';

const ROOT = resolve(import.meta.dirname, '../../..');
const DIST = join(ROOT, 'dist');
const engine = process.argv[2] === 'webkit' ? 'webkit' : 'chromium';
const reps = Number(process.argv[3] ?? 3);
const CFG = { scene: 'cornell', width: 640, height: 360, samples: 64 };
/** The result handed to the app in the transfer test: 1280×720, four floats a pixel */
const RESULT_FLOATS = 1280 * 720 * 4;

if (!existsSync(join(DIST, 'sandbox/index.html'))) throw new Error('No production build in dist/: run `npx vite build` first');

const bundled = await build({ input: join(import.meta.dirname, 'entry.ts'), write: false, logLevel: 'silent', output: { format: 'iife', name: 'ptProbe' } });
const bundle = bundled.output[0].code;

const port = await new Promise<number>((ok) => {
  const s = createServer().listen(0, () => {
    const address = s.address();
    s.close(() => ok(typeof address === 'object' && address ? address.port : 0));
  });
});
const server = spawn('node', [join(ROOT, 'scripts/serve-with-headers.mjs'), DIST, String(port)], { stdio: 'ignore' });
const base = `http://localhost:${port}/`;
await new Promise((ok) => setTimeout(ok, 500));

/** Main thread, then a worker from a blob; `reps` renders in each, to tell the first (which compiles) from the rest */
const both = `
${bundle}
const cfg = ${JSON.stringify(CFG)};
const reps = ${reps};
const visibility = document.visibilityState;
const main = [];
for (let i = 0; i < reps; i++) main.push(await ptProbe.probe(cfg));
const source = ${JSON.stringify(bundle)} + '\\nself.onmessage = async (e) => { self.postMessage(await ptProbe.probe(e.data)); };';
const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
const worker = [];
let workerError;
try {
  const w = new Worker(url);
  for (let i = 0; i < reps; i++)
    worker.push(await new Promise((ok, fail) => {
      w.onmessage = (e) => ok(e.data);
      w.onerror = (e) => fail(new Error(e.message || 'worker error'));
      w.postMessage(cfg);
    }));
  w.terminate();
} catch (error) {
  workerError = String(error);
}
const report = { visibility, visibilityAfter: document.visibilityState, main, worker, workerError };
`;

/** The page's side of the transfer test: results made ahead, each handed over whole when asked for */
const inFrame = `${both}
const ch = new MessageChannel();
const results = [];
for (let i = 0; i < 5; i++) {
  const f = new Float32Array(${RESULT_FLOATS});
  for (let j = 0; j < f.length; j += 97) f[j] = j;
  results.push(f);
}
ch.port1.onmessage = (e) => {
  if (e.data === 'ping') ch.port1.postMessage('pong');
  else if (e.data === 'spin') {
    // Keeps this page's main thread busy: does the app's stall with it?
    const until = performance.now() + 400;
    while (performance.now() < until);
    ch.port1.postMessage('spun');
  }
  else {
    const f = results.pop();
    ch.port1.postMessage(f, [f.buffer]);
  }
};
parent.postMessage({ type: 'pt-probe', report }, '*', [ch.port2]);
`;

interface Case {
  name: string;
  /** The sandbox page framed in the app, or null for the top level */
  page: string | null;
  style?: string;
  allow?: { hosts: string[]; csp: string };
  /** Another tab is brought to the front while it renders */
  behind?: boolean;
}

const VISIBLE = 'position:fixed;left:0;top:0;width:320px;height:200px;border:0';
// What the Ask page is narrowed to (csp.config.ts sandboxCsp(hosts, false), which node cannot import as it is)
const hosts = ['cdn.jsdelivr.net', 'unpkg.com'];
const sites = hosts.map((h) => `https://${h}`).join(' ');
const allowCsp = `default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: ${sites}; style-src 'unsafe-inline' ${sites}; img-src data: blob: ${sites}; font-src data: ${sites}; media-src data: blob: ${sites}; worker-src blob:; connect-src ${hosts.map((h) => `wss://${h}`).join(' ')} ${sites}; frame-src ${sites}; base-uri 'none'; form-action 'none'; webrtc 'block'`;
const cases: Case[] = [
  { name: 'top level', page: null },
  { name: '/sandbox/ (network none), frame visible', page: 'sandbox/', style: VISIBLE },
  // src/lib/sandbox/client.ts hiddenFrame: where code runs
  { name: '/sandbox/, hidden frame (0×0, visibility:hidden)', page: 'sandbox/', style: 'position:fixed;width:0;height:0;border:0;visibility:hidden' },
  // src/lib/sandbox/inspect.ts: where preview_page and preview_3d draw
  { name: '/sandbox/, frame behind the app (opacity:0)', page: 'sandbox/', style: 'position:fixed;left:0;top:0;width:800px;height:600px;border:0;opacity:0;pointer-events:none;z-index:-2147483648' },
  { name: '/sandbox/allowlist/, frame visible', page: 'sandbox/allowlist/', style: VISIBLE, allow: { hosts, csp: allowCsp } },
  { name: '/sandbox/web/, frame visible', page: 'sandbox/web/', style: VISIBLE },
  { name: '/sandbox/, hidden frame, another tab in front', page: 'sandbox/', style: 'position:fixed;width:0;height:0;border:0;visibility:hidden', behind: true }
];

async function inApp(page: Page, c: Case): Promise<unknown> {
  return page.evaluate(
    async ({ url, style, code, allow, floats }) => {
      // In the page: nothing of this file is there
      const field = (d: unknown, key: string): unknown => (typeof d === 'object' && d !== null ? Reflect.get(d, key) : undefined);
      const f = document.createElement('iframe');
      f.setAttribute('sandbox', 'allow-scripts allow-forms');
      f.style.cssText = style;
      const port = await new Promise<MessagePort>((ok) => {
        const on = (e: MessageEvent): void => {
          if (e.source !== f.contentWindow || field(e.data, 'type') !== 'sandbox-ready') return;
          removeEventListener('message', on);
          const ch = new MessageChannel();
          f.contentWindow?.postMessage({ type: 'connect', ...(allow ? { allow } : {}) }, '*', [ch.port2]);
          ok(ch.port1);
        };
        addEventListener('message', on);
        f.src = url;
        document.body.append(f);
      });
      const got = new Promise<{ report: unknown; port: MessagePort | undefined } | { error: string }>((ok) => {
        addEventListener('message', (e) => {
          if (e.source === f.contentWindow && field(e.data, 'type') === 'pt-probe') ok({ report: field(e.data, 'report'), port: e.ports[0] });
        });
        port.onmessage = (e) => {
          const error = field(e.data, 'error');
          if (field(e.data, 'type') === 'evalResult' && typeof error === 'string') ok({ error });
        };
      });
      port.postMessage({ type: 'eval', id: 'probe', code });
      const r = await got;
      if ('error' in r || !r.port) {
        f.remove();
        return r;
      }
      const p = r.port;
      const ask = async (what: string): Promise<{ ms: number; data: unknown }> => {
        const t = performance.now();
        const data = await new Promise<unknown>((ok) => {
          p.onmessage = (e) => ok(e.data);
          p.postMessage(what);
        });
        return { ms: performance.now() - t, data };
      };
      const median = (ms: number[]): number => ms.toSorted((a, b) => a - b)[Math.floor(ms.length / 2)] ?? NaN;
      const pings: number[] = [];
      for (let i = 0; i < 21; i++) pings.push((await ask('ping')).ms);
      const transfers: number[] = [];
      let whole = true;
      for (let i = 0; i < 5; i++) {
        const { ms, data } = await ask('result');
        transfers.push(ms);
        whole &&= data instanceof Float32Array && data.length === floats && data[97 * 1000] === 97 * 1000;
      }
      // The longest the app's own timer waited while the frame's main thread was busy for 400 ms
      let last = performance.now();
      let stall = 0;
      const timer = setInterval(() => {
        const now = performance.now();
        stall = Math.max(stall, now - last);
        last = now;
      }, 5);
      await ask('spin');
      clearInterval(timer);
      f.remove();
      return { report: r.report, pingMs: median(pings), transferMs: median(transfers), transfers, whole, stallMs: stall };
    },
    { url: base + (c.page ?? ''), style: c.style ?? '', code: inFrame, allow: c.allow, floats: RESULT_FLOATS }
  );
}

// PT_HEADED=1: in a window, only the case with another tab in front (a headless browser hides no tab)
const headed = process.env.PT_HEADED === '1';
const browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ channel: 'chromium', headless: !headed, args: ['--enable-gpu', '--use-angle=metal'] });
const rows: string[] = [];
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  for (const c of headed ? cases.filter((c) => c.behind) : cases) {
    const page = await context.newPage();
    const messages: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') messages.push(m.text());
    });
    let out: unknown;
    let hiddenNow: unknown;
    try {
      if (c.page === null) {
        // The sandbox page opened directly has an origin and does nothing by itself; its CSP lets this run
        await page.goto(base + 'sandbox/');
        out = { report: await page.evaluate(`(async () => {${both}\nreturn report;})()`) };
      } else {
        await page.goto(base);
        const running = inApp(page, c);
        if (c.behind) {
          const other = await context.newPage();
          await other.goto(base + 'sandbox/');
          await other.bringToFront();
          hiddenNow = await page.evaluate('document.visibilityState');
          out = await running;
          await other.close();
        } else out = await running;
      }
    } catch (error) {
      out = { error: String(error) };
    }
    console.log(JSON.stringify({ engine, case: c.name, out, appVisibility: hiddenNow, console: messages }));
    rows.push(row(c.name, out));
    await page.close();
  }
} finally {
  await browser.close();
  server.kill();
}
console.log(['case | gpu | secure | main: create / render ms (later renders) | worker: create / render ms (later) | bits | timers, frames in 1 s (main) | ping / 14.7 MB transfer ms | the longest wait of a timer of the app while the frame is busy 400 ms', ...rows].join('\n'));

function row(name: string, out: unknown): string {
  const o = isRecord(out) ? out : {};
  if (typeof o.error === 'string') return `${name} | error: ${o.error.split('\n')[0]}`;
  const report = isRecord(o.report) ? o.report : {};
  const runs = (key: string): Record<string, unknown>[] => (Array.isArray(report[key]) ? report[key].filter(isRecord) : []);
  const main = runs('main');
  const worker = runs('worker');
  const first = main[0] ?? {};
  const times = (list: Record<string, unknown>[]): string => {
    const [a, ...rest] = list;
    if (!a) return typeof report.workerError === 'string' ? report.workerError : 'none';
    if (typeof a.error === 'string') return `error: ${a.error.split('\n')[0]}`;
    if (!a.gpu) return 'no navigator.gpu';
    if (a.adapter === null) return 'no adapter';
    return `${num(a.createMs)} / ${num(a.renderMs)} (${rest.map((r) => num(r.renderMs)).join(', ')})`;
  };
  const hashes = new Set([...main, ...worker].map((r) => String(r.hash)));
  const clocks = isRecord(first.clocks) ? `${String(first.clocks.timeouts)}, ${String(first.clocks.frames)}` : '';
  return [name, String(first.gpu), String(first.secure), times(main), times(worker), [...hashes].join(' '), `${clocks} (${String(report.visibility)}→${String(report.visibilityAfter)})`, o.pingMs === undefined ? '' : `${num(o.pingMs)} / ${num(o.transferMs)}${o.whole ? '' : ' (not whole)'}`, o.stallMs === undefined ? '' : num(o.stallMs)].join(' | ');
}

function num(v: unknown): string {
  return typeof v === 'number' ? v.toFixed(v < 10 ? 2 : 0) : String(v);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}
