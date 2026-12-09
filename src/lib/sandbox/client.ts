// The app's side of the sandbox (sandbox/sandbox.html): an <iframe sandbox="allow-scripts allow-forms"> with no origin of
// its own, on the page of what it reaches: any https address, the sites the user allows (the page is told them, and
// their CSP, as it connects, before anything runs on it), or nothing. The page announces itself once on the window; from
// then on the app talks to it over a private MessagePort, so whatever the shown HTML posts on the window is never
// listened to, and only the page that announced itself first gets what the app hands over: code that navigates its
// frame to another sandbox page (one that reaches more) gets nothing.
import { isSiteHost, sandboxCsp, sandboxPage, type SandboxNetwork } from '../../../csp.config';
import { fetchableUrl } from '../fetcher/protocol';
import { NotJsonError, type Completion, type CompletionChunk, type CompletionRequest } from '../chat/completions';
import { pythonWheel } from './python';

export { isSiteHost, LIBRARY_HOSTS, SANDBOX_NETWORKS, type SandboxNetwork } from '../../../csp.config';
/** What the sandbox reaches: any https address, nothing, or the sites listed (hosts) */
export type SandboxReach = 'web' | 'none' | readonly string[];
/** The user's answer about sites not allowed that the sandbox asked for: allow them this once, always (to the list), every site from now on (no more asking), or not */
export type SiteAnswer = 'once' | 'always' | 'all' | 'deny';
const networkOf = (reach: SandboxReach): SandboxNetwork => (typeof reach === 'string' ? reach : 'allowlist');
/** The sandbox page for what it reaches */
export const sandboxUrl = (reach: SandboxReach) => `${(import.meta as any).env?.BASE_URL ?? '/'}${sandboxPage(networkOf(reach))}`;
/** The sites blocked that the sandbox told of, in their own shape only (hosts, each once) */
export const cleanHosts = (raw: unknown): string[] => (Array.isArray(raw) ? [...new Set(raw.filter((h): h is string => typeof h === 'string' && isSiteHost(h)))].slice(0, 20) : []);
/**
 * Scripts may run, and forms may be submitted so that their submit handlers run (without allow-forms the browser drops a
 * submission before its submit event; the CSP's form-action 'none' still stops it from going anywhere). No same-origin
 * access, popups, top navigation or downloads
 */
export const SANDBOX_FLAGS = 'allow-scripts allow-forms';
/** A page that does not answer for this long is stuck (a script keeps it busy: an endless loop) and is removed */
export const STUCK_MS = 5_000;
/** The sandbox page that has not announced itself after this long will not (it failed to load) */
const CONNECT_MS = 10_000;

export interface RunResult {
  logs: string[];
  /** The value the code returned, as text */
  result?: string;
  error?: string;
  /** Sites not allowed that it asked for (on Ask) */
  blocked?: string[];
}

/** A GET fetched again through the app: what came (`url` after redirects), or why nothing did */
export type Refetched = { url: string; mime: string; data: ArrayBuffer } | { error: string };
let refetch: ((url: string, signal: AbortSignal) => Promise<Refetched>) | null = null;
/**
 * In a build with a relay: a GET of an https address that a page or code in the sandbox made and its site refused
 * (CORS) is fetched again with `f` (the fetch page, which asks the user), when the sandbox's network reaches the address
 */
export function refetchThrough(f: (url: string, signal: AbortSignal) => Promise<Refetched>) {
  refetch = f;
}

/**
 * Wait for the sandbox page in a frame to announce itself, then hand it a private port, whether it may ask for GETs to
 * be fetched again (refetch), and on the page of the allowed sites, those sites and their CSP
 */
function connect(frame: HTMLIFrameElement, reach: SandboxReach, signal?: AbortSignal): Promise<MessagePort> {
  return new Promise((resolve) => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow || (e.data as { type?: string })?.type !== 'sandbox-ready') return;
      window.removeEventListener('message', onMessage);
      const ch = new MessageChannel();
      const hosts = typeof reach === 'string' ? null : reach.filter(isSiteHost);
      frame.contentWindow!.postMessage({ type: 'connect', ...(refetch ? { refetch: true } : {}), ...(hosts ? { allow: { hosts, csp: sandboxCsp(hosts, false) } } : {}) }, '*', [ch.port2]);
      resolve(ch.port1);
    };
    window.addEventListener('message', onMessage);
    signal?.addEventListener('abort', () => window.removeEventListener('message', onMessage), { once: true });
  });
}

/** A page of a site: its own path in the site ('index.html') and the site's files it may use, by path ('css/a.css') */
export interface SandboxPage {
  path: string;
  /** Text, or a Blob (images, media) */
  files: Record<string, string | Blob>;
  /** What its site's files are named under in its log and what is read of it ('/user/game/'); without it, from the page */
  root?: string;
  /** Its localStorage: the items it starts with (asked at each showing), and where its changes go (checked: STORAGE_LIMIT) */
  storage?: { items(): Record<string, string>; save(items: Record<string, string>): void };
  /** What it may ask the app for (only a page the user shows, with the setting on; the page gets each as nbl.*) */
  api?: PageApi;
  /**
   * Where a picture of its view goes, for its file (asked at each showing; none: it is not pictured): taken
   * PICTURE_AFTER_MS after it starts, when the app is idle, its WebGL canvases keeping what they drew for it. An
   * ImageBitmap of a sane size, which the taker draws again and closes
   */
  picture?(): ((view: ImageBitmap) => void) | undefined;
}

/**
 * What a shown page may ask the app for (Settings → Running code, for developers). Each throws an Error whose message
 * the page gets (a TypeError as one). paths are inside the page's site ('data/a.json')
 */
export interface PageApi {
  files?: {
    list(): Promise<string[]>;
    /** Text, a Blob for an image, null when there is no such file */
    read(path: string): Promise<string | Blob | null>;
    write(path: string, text: string): Promise<void>;
  };
  /**
   * nbl.chat.completions.create: parse checks what the page sent (parseCompletionRequest, with what create kept of its
   * earlier answers); with stream, create gives each chunk to onChunk as it comes, and nothing at the end
   */
  completions?: {
    parse(params: unknown): CompletionRequest;
    create(req: CompletionRequest, signal: AbortSignal, onChunk: (chunk: CompletionChunk) => void): Promise<Completion | undefined>;
  };
  /** nbl.models(): the models create may name */
  models?(): Promise<PageModel[]>;
}

/** A model a page may name: id as create takes it, and its price in USD per million tokens */
export interface PageModel {
  id: string;
  name: string;
  context_length?: number;
  pricing?: { input?: number; output?: number };
}

/** The calls a page with this api gets (sandbox/sandbox.html builds nbl from them) */
const apiNames = (api: PageApi) => [
  ...(api.files ? ['files.list', 'files.read', 'files.write'] : []),
  ...(api.completions ? ['chat.completions.create'] : []),
  ...(api.models ? ['models'] : [])
];

/** An error as the page gets it: a TypeError, an AbortError or an Error, with the text of an answer that is not JSON */
function errorAnswer(e: unknown) {
  const err = e as Error | undefined;
  return {
    error: err?.message || String(e),
    ...(e instanceof TypeError ? { errorName: 'TypeError' } : err?.name === 'AbortError' ? { errorName: 'AbortError' } : {}),
    ...(e instanceof NotJsonError ? { errorText: e.text } : {})
  };
}

/**
 * Answer a page's call, checking what it sent before using it. signal stops it (the page stopped it, was closed or was
 * shown again); a streamed answer's chunks come before its result, as { type: 'callChunk', id, value }
 */
async function answerCall(port: MessagePort, api: PageApi, d: { id: number; name?: unknown; args?: unknown }, signal: AbortSignal) {
  const args = (d.args && typeof d.args === 'object' ? d.args : {}) as Record<string, unknown>;
  const str = (k: string) => {
    if (typeof args[k] !== 'string') throw new Error(`${k} must be a string`);
    return args[k] as string;
  };
  try {
    let value: unknown;
    if (d.name === 'files.list' && api.files) value = await api.files.list();
    else if (d.name === 'files.read' && api.files) value = await api.files.read(str('path'));
    else if (d.name === 'files.write' && api.files) value = await api.files.write(str('path'), str('text'));
    else if (d.name === 'chat.completions.create' && api.completions)
      value = await api.completions.create(api.completions.parse(args.params), signal, (chunk) => {
        port.postMessage({ type: 'callChunk', id: d.id, value: chunk });
      });
    else if (d.name === 'models' && api.models) value = await api.models();
    else throw new Error(`${String(d.name)} is not available to this page`);
    port.postMessage({ type: 'callResult', id: d.id, value });
  } catch (e) {
    port.postMessage({ type: 'callResult', id: d.id, ...errorAnswer(e) });
  }
}

/**
 * Time that stops while held: a run's or a tried page's time does not count while a request of it waits to be fetched
 * again through the app (the user may be asked)
 */
interface Clock {
  /** Runs fn after ms of time not held; returns what cancels it */
  after(ms: number, fn: () => void): () => void;
  hold(): void;
  release(): void;
}
function holdableClock(): Clock {
  type Wait = { left: number; since: number; timer?: ReturnType<typeof setTimeout>; fn(): void };
  let held = 0;
  const waits = new Set<Wait>();
  const start = (w: Wait) => {
    w.since = Date.now();
    w.timer = setTimeout(() => (waits.delete(w), w.fn()), w.left);
  };
  return {
    after(ms, fn) {
      const w: Wait = { left: ms, since: 0, fn };
      waits.add(w);
      if (!held) start(w);
      return () => (clearTimeout(w.timer), waits.delete(w));
    },
    hold() {
      if (held++) return;
      for (const w of waits) {
        clearTimeout(w.timer);
        w.left -= Date.now() - w.since;
      }
    },
    release() {
      if (!held || --held) return;
      for (const w of waits) start(w);
    }
  };
}
/** Wait ms of the clock's time (a stop given ends the wait at once) */
const sleepOn = (clock: Clock, ms: number, signal?: AbortSignal) =>
  new Promise<void>((r) => {
    const cancel = clock.after(ms, r);
    signal?.addEventListener('abort', () => (cancel(), r()), { once: true });
  });

/**
 * Answer the sandbox's request to fetch again a GET its site refused ({ type: 'refetch', id, url }) with { type:
 * 'refetched', id, url, mime, data } or { type: 'refetched', id, error }: only in a build that set refetchThrough, for
 * an https address the sandbox reaches, and while what asked is there (signal); the clock is held meanwhile
 */
async function answerRefetch(port: MessagePort, reach: SandboxReach, d: { id?: unknown; url?: unknown }, signal: AbortSignal | undefined, clock?: Clock) {
  if (typeof d.id !== 'number') return;
  const u = typeof d.url === 'string' ? fetchableUrl(d.url) : null;
  const reaches = !!u && (reach === 'web' || (typeof reach !== 'string' && reach.includes(u.host)));
  let r: Refetched = { error: 'The app does not fetch it again.' };
  if (refetch && u && reaches && signal && !signal.aborted) {
    clock?.hold();
    try {
      r = await refetch(u.href, signal);
    } finally {
      clock?.release();
    }
  }
  if ('error' in r) port.postMessage({ type: 'refetched', id: d.id, error: String(r.error) });
  else if (typeof r.url === 'string' && typeof r.mime === 'string' && r.data instanceof ArrayBuffer) port.postMessage({ type: 'refetched', id: d.id, url: r.url, mime: r.mime, data: r.data }, [r.data]);
  else port.postMessage({ type: 'refetched', id: d.id, error: 'The fetch page sent no file.' });
}

/** Answer the sandbox's asking for a wheel of the Python packages the app ships ({ type: 'pythonFile', id, name }) */
function answerPythonFile(port: MessagePort, id: number, name: string) {
  pythonWheel(name).then(
    (value) => {
      port.postMessage({ type: 'callResult', id, value });
    },
    (err) => {
      port.postMessage({ type: 'callResult', id, error: String((err as Error)?.message ?? err) });
    }
  );
}

/** A line of a shown page's console, or something that went wrong on it (sandbox/sandbox.html, watchPage) */
export interface PageLog {
  level: 'log' | 'info' | 'warn' | 'error' | 'debug' | 'exception' | 'resource' | 'csp';
  text: string;
}
const LOG_LEVELS = new Set<string>(['log', 'info', 'warn', 'error', 'debug', 'exception', 'resource', 'csp']);

/** Log entries as the sandbox sent them, in their own shape only */
function cleanLogs(raw: unknown): PageLog[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((e) => (e && LOG_LEVELS.has(e.level) && typeof e.text === 'string' ? [{ level: e.level, text: e.text.slice(0, 1000) }] : []));
}

/** Whether a log entry says something went wrong (shown to the user as an error) */
export const isProblem = (l: PageLog) => l.level === 'error' || l.level === 'exception' || l.level === 'resource' || l.level === 'csp';

/** Characters a page may keep in its localStorage (keys and values together): within a file's limit once saved as JSON */
export const STORAGE_LIMIT = 1_500_000;

/** A page's localStorage items as it sent them: strings only and within STORAGE_LIMIT, else null */
export function cleanStorage(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  let chars = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== 'string') return null;
    chars += k.length + v.length;
    if (chars > STORAGE_LIMIT) return null;
  }
  return raw as Record<string, string>;
}

/**
 * Show html in a sandbox frame (call when the frame is created, on the page of `reach`: sandboxUrl) and keep checking
 * that the page answers; onStuck runs when it stops answering, so the caller can remove the frame. With page, the
 * html's references to the site's files use those files (sandbox/rewrite.js), its localStorage is the page's own, and
 * it is pictured for its file when page.picture asks for it.
 * onLog gets its console output and errors as they come, onBlocked each site not allowed that it asked for. Returns a
 * cleanup function
 */
export function renderInFrame(
  frame: HTMLIFrameElement,
  html: string,
  onStuck: () => void,
  { page, reach = 'none', onLog, onBlocked }: { page?: SandboxPage; reach?: SandboxReach; onLog?: (logs: PageLog[]) => void; onBlocked?: (host: string) => void } = {}
): () => void {
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setInterval> | undefined;
  // A sandbox page that never announces itself (it failed to load) counts as stuck, rather than a blank frame
  const waiting = setTimeout(() => {
    ctrl.abort();
    onStuck();
  }, CONNECT_MS);
  void connect(frame, reach, ctrl.signal).then((port) => {
    clearTimeout(waiting);
    if (ctrl.signal.aborted) return port.close();
    let last = Date.now();
    let n = 0;
    // The page's calls not answered yet, by id: each stops when the page stops it, or with the page
    const calls = new Map<number, AbortController>();
    const answer = (api: PageApi, d: { id: number }) => {
      const stop = new AbortController();
      const end = () => stop.abort();
      calls.set(d.id, stop);
      ctrl.signal.addEventListener('abort', end, { once: true });
      void answerCall(port, api, d, stop.signal).finally(() => (calls.delete(d.id), ctrl.signal.removeEventListener('abort', end)));
    };
    const picture = page?.picture?.();
    port.onmessage = (e) => {
      const d = e.data as { type?: string; items?: unknown; entries?: unknown; id?: unknown; host?: unknown };
      if (d?.type === 'pong') last = Date.now();
      else if (d?.type === 'started' && picture) void pictureForFile(port, picture, ctrl.signal);
      else if (d?.type === 'blocked') cleanHosts([d.host]).forEach((h) => onBlocked?.(h));
      else if (d?.type === 'refetch') void answerRefetch(port, reach, d, ctrl.signal);
      else if (d?.type === 'call' && typeof d.id === 'number' && page?.api && !calls.has(d.id)) answer(page.api, d as { id: number });
      else if (d?.type === 'callAbort' && typeof d.id === 'number') calls.get(d.id)?.abort();
      else if (d?.type === 'log') onLog?.(cleanLogs(d.entries));
      else if (d?.type === 'storage' && page?.storage) {
        // What the shown page sent: kept only in the shape storage has
        const items = cleanStorage(d.items);
        if (items) page.storage.save(items);
      }
    };
    // With page: path and files (Blobs go across without copying their bytes), the localStorage it starts with, and
    // the calls it may make
    port.postMessage({
      type: 'render',
      html,
      ...(page ? { path: page.path, files: page.files, root: page.root, storage: page.storage?.items(), api: page.api && apiNames(page.api) } : {}),
      ...(picture ? { keepDrawings: true } : {})
    });
    timer = setInterval(() => {
      if (Date.now() - last <= STUCK_MS) {
        port.postMessage({ type: 'ping', n: ++n });
        return;
      }
      clearInterval(timer);
      port.close();
      onStuck();
    }, 1000);
    // On the way out the page sends what it had not saved yet: the port stays open for that a moment
    ctrl.signal.addEventListener('abort', () => (clearInterval(timer), setTimeout(() => port.close(), 300)), { once: true });
  });
  return () => {
    clearTimeout(waiting);
    ctrl.abort();
  };
}

// ---- trying a page: shown in a hidden frame, its log and text read back ----
export interface PageInspection {
  logs: PageLog[];
  /** The text the page shows (document.body.innerText) */
  text: string;
  /** What the script given returned, or the error it threw */
  scriptResult?: string;
  scriptError?: string;
  /** The script had not ended after SCRIPT_MS, the page answering all along (it was waiting on something) */
  scriptTimedOut?: boolean;
  /**
   * It was closed before it was read: it stopped answering for STUCK_MS, beginning in the wait after it started (`at`
   * ms after), while the script ran, or as it was read after; or the sandbox did not load it and start it within
   * RUN_TIMEOUT_MS (nothing of the page ran)
   */
  closed?: { stuck: 'wait' | 'script' | 'reading'; at: number } | { stuck?: undefined; notStarted: true };
  /** Where its key elements are, when asked for */
  layout?: PageLayout;
  /** A picture of its view, when asked for, or why there is none (in English, one clause with no final period) */
  screenshot?: { image: Blob } | { error: string };
  /** Sites not allowed that it asked for (on Ask) */
  blocked?: string[];
}
/** The sizes of a tried page's view: a desktop window, or a phone held upright */
export const INSPECT_VIEWS = { desktop: { width: 1024, height: 768 }, phone: { width: 375, height: 812 } };
export type InspectView = keyof typeof INSPECT_VIEWS;
/** A tried page's picture is at most this long on its longer side (the views are within it) */
const SHOT_SIDE = 1024;
/** A picture arriving larger than this on a side is not taken (the page may have sent it) */
const SHOT_MAX_ARRIVING = 4096;
/** How long the script given to a tried page may run */
export const SCRIPT_MS = 10_000;

/** Where a tried page's key elements are, in CSS pixels of its view (scrolled to the top) */
export interface PageLayout {
  /** The whole page, scrolled or not */
  page: { width: number; height: number };
  boxes: LayoutBox[];
  /** Key elements past LAYOUT_BOXES, not listed */
  more: number;
}
export interface LayoutBox {
  /** The element's tag, with its id ('button#start') */
  name: string;
  /** Its text, alt text or image file, shortened; a canvas's drawing size */
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Not drawn (display, visibility, opacity, no size), or drawn outside the view */
  hidden?: 'hidden' | 'outside';
}
/** Key elements listed at most */
const LAYOUT_BOXES = 30;

/**
 * Run on a tried page: its key elements (headings, buttons, form fields, images, canvases, those with an id), in
 * document order, with their boxes. An image with no alt is told by the whole URL it loads, which the sandbox names
 * as its file (a data: URL is cut like any label)
 */
const LAYOUT_CODE = `const all = [...document.querySelectorAll('[id], h1, h2, h3, h4, h5, h6, button, input, select, textarea, img, canvas, video, svg')].filter((el) => !el.closest('svg') || el.tagName.toLowerCase() === 'svg');
const short = (s) => { s = String(s || '').replace(/\\s+/g, ' ').trim(); return s.length > 40 ? s.slice(0, 40) + '…' : s; };
const boxes = all.slice(0, ${LAYOUT_BOXES}).map((el) => {
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const tag = el.tagName.toLowerCase();
  const src = tag === 'img' && !el.getAttribute('alt') && !/^data:/.test(el.src) ? el.src : '';
  const label = tag === 'img' ? el.getAttribute('alt') || el.getAttribute('src') : tag === 'canvas' ? el.width + '×' + el.height + ' px drawing' : tag === 'input' || tag === 'select' || tag === 'textarea' ? el.getAttribute('placeholder') || el.value || el.type : el.innerText || el.getAttribute('aria-label');
  const hidden = !r.width || !r.height || cs.visibility !== 'visible' || Number(cs.opacity) === 0 ? 'hidden' : r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight ? 'outside' : undefined;
  return { name: tag + (el.id ? '#' + el.id : ''), label: src || short(label), x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height), hidden };
});
const root = document.scrollingElement || document.documentElement;
return { page: { width: root.scrollWidth, height: root.scrollHeight }, boxes, more: Math.max(0, all.length - boxes.length) };`;

/** A layout as the page sent it, in its own shape only (the page may have changed anything it runs with) */
function cleanLayout(raw: string | undefined): PageLayout | undefined {
  try {
    const v = JSON.parse(raw ?? '') as { page?: { width?: unknown; height?: unknown }; boxes?: unknown; more?: unknown };
    const num = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : 0);
    const str = (x: unknown, max = 60) => (typeof x === 'string' ? x.slice(0, max) : '');
    const boxes = (Array.isArray(v.boxes) ? v.boxes.slice(0, LAYOUT_BOXES) : []).map((b: Record<string, unknown>): LayoutBox => ({
      name: str(b?.name),
      // An image's file: a whole path
      label: str(b?.label, 300),
      x: num(b?.x),
      y: num(b?.y),
      width: num(b?.width),
      height: num(b?.height),
      ...(b?.hidden === 'hidden' || b?.hidden === 'outside' ? { hidden: b.hidden } : {})
    }));
    return { page: { width: num(v.page?.width), height: num(v.page?.height) }, boxes, more: num(v.more) };
  } catch {
    return undefined;
  }
}

/** The library that pictures a page in the sandbox (its UMD build, as text): loaded when a picture is first asked for */
let shotLibrary: Promise<string> | undefined;
function loadShotLibrary(): Promise<string> {
  shotLibrary ??= import('modern-screenshot/dist/index.js?raw').then((m) => m.default);
  // A failed load is tried again next time
  shotLibrary.catch(() => (shotLibrary = undefined));
  return shotLibrary;
}

/** A picture as the sandbox sent it: an ImageBitmap of a sane size only (the page may have sent anything; another is closed) */
function arrivedShot(raw: unknown): ImageBitmap {
  if (!(raw instanceof ImageBitmap)) throw new Error('the sandbox sent no picture');
  if (raw.width && raw.height && raw.width <= SHOT_MAX_ARRIVING && raw.height <= SHOT_MAX_ARRIVING) return raw;
  raw.close();
  throw new Error('the picture has an unexpected size');
}

/** A tried page's picture as the sandbox sent it, drawn again at most SHOT_SIDE long as WebP (PNG where the browser writes no WebP) */
async function shotImage(raw: unknown): Promise<Blob> {
  const shot = arrivedShot(raw);
  try {
    const scale = Math.min(1, SHOT_SIDE / Math.max(shot.width, shot.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(shot.width * scale)), Math.max(1, Math.round(shot.height * scale)));
    canvas.getContext('2d')!.drawImage(shot, 0, 0, canvas.width, canvas.height);
    return await canvas.convertToBlob({ type: 'image/webp', quality: 0.8 });
  } finally {
    shot.close();
  }
}

/** How long a page has run when it is pictured for its file, and how long its picture may take after it is asked for */
const PICTURE_AFTER_MS = 1500;
const PICTURE_MS = 10_000;

/** When the app has nothing else to do (at most a second from now; Safari has no requestIdleCallback) */
const idle = () => new Promise<void>((resolve) => ('requestIdleCallback' in window ? requestIdleCallback(() => resolve(), { timeout: 1000 }) : setTimeout(resolve, 0)));

/**
 * Picture a started page for its file (SandboxPage.picture), PICTURE_AFTER_MS after it started and when the app is
 * idle, and give the picture to take. Settles when that is done, at most PICTURE_MS after it was asked for; nothing
 * comes of a failure (the page's doing, or a browser that cannot picture it), or of a page going first (stop)
 */
async function pictureForFile(port: MessagePort, take: (view: ImageBitmap) => void, stop: AbortSignal): Promise<void> {
  await sleep(PICTURE_AFTER_MS, stop);
  if (!stop.aborted) await idle();
  const code = stop.aborted ? null : await loadShotLibrary().catch(() => null);
  if (!code || stop.aborted) return;
  const id = crypto.randomUUID();
  let onShot = (_e: MessageEvent) => {};
  const answer = new Promise<unknown>((resolve) => {
    onShot = (e) => {
      const d = e.data as { type?: string; id?: unknown; image?: unknown } | null;
      if (d?.type === 'shotResult' && d.id === id) resolve(d.image);
    };
  });
  // Beside the port's own listener: what the page is told and answers otherwise stays as it is
  port.addEventListener('message', onShot);
  port.postMessage({ type: 'shot', id, code });
  const image = await Promise.race([answer, sleep(PICTURE_MS, stop)]);
  port.removeEventListener('message', onShot);
  try {
    if (image) take(arrivedShot(image));
  } catch {
    // No picture: the card shows the page's code, and it is pictured again the next time it is shown
  }
}

/**
 * Show a page in a hidden sandbox frame of the size of `view`, on the sandbox page of `reach` (none by default; its
 * localStorage only in memory, nothing saved; with freshStorage it starts empty instead of with the page's items), wait
 * `waitMs` from its start (the sandbox says when its document is written: its own scripts and files have all of that
 * time), run `script` on it if given (for at most
 * SCRIPT_MS), and read back its log, the text it shows, with layout where its key elements are, and with screenshot a
 * picture of its view. A page that does not answer for STUCK_MS is closed then, whatever it was doing. The frame is
 * removed afterwards (once its picture for its file is taken, when page.picture asks for one)
 */
export async function inspectPage(
  html: string,
  page: SandboxPage | undefined,
  {
    waitMs,
    script,
    layout,
    screenshot,
    view = 'desktop',
    freshStorage,
    reach = 'none',
    signal
  }: { waitMs: number; script?: string; layout?: boolean; screenshot?: boolean; view?: InspectView; freshStorage?: boolean; reach?: SandboxReach; signal?: AbortSignal }
): Promise<PageInspection> {
  const size = INSPECT_VIEWS[view];
  const library = screenshot ? loadShotLibrary() : undefined;
  const f = document.createElement('iframe');
  f.setAttribute('sandbox', SANDBOX_FLAGS);
  f.setAttribute('aria-hidden', 'true');
  f.tabIndex = -1;
  f.inert = true;
  // Laid out at the view's size and drawn, but unseen and beneath the app: what the page shows depends on its size, and
  // a frame the browser does not draw (outside the window, visibility:hidden) gets no animation frames, so its
  // requestAnimationFrame loops would never run
  f.style.cssText = `position:fixed;left:0;top:0;width:${size.width}px;height:${size.height}px;border:0;opacity:0;pointer-events:none;z-index:-2147483648`;
  const giveUp = new AbortController();
  const ports = connect(f, reach, giveUp.signal);
  f.src = sandboxUrl(reach);
  document.body.append(f);
  // Its waits do not count while it waits for a request to be fetched again, which ends with the inspection
  const clock = holdableClock();
  const done = new AbortController();
  const logs: PageLog[] = [];
  const blocked = new Set<string>();
  const answers = new Map<string, (d: { result?: unknown; error?: unknown; image?: unknown }) => void>();
  let watch: ReturnType<typeof setInterval> | undefined;
  const blockedOf = () => (blocked.size ? { blocked: [...blocked] } : {});
  const forFile = page?.picture?.();
  // Its picture for its file, once it started: the frame stays for it after the inspection, unless the page was closed
  let picturing: Promise<void> | undefined;
  let read = false;
  try {
    // The sandbox has RUN_TIMEOUT_MS to load and to set the page up; the page's own time (waitMs, STUCK_MS) counts from
    // its start, so a slow device does not take the setup out of it
    const late = sleep(RUN_TIMEOUT_MS, signal).then(() => null);
    const notStarted = (): PageInspection => ({ logs, text: '', closed: { notStarted: true }, ...blockedOf() });
    const port = await Promise.race([ports, late]);
    if (!port) {
      giveUp.abort();
      return notStarted();
    }
    // What it was doing when it last answered, and when: a page silent for STUCK_MS since then is stuck
    type Stage = 'wait' | 'script' | 'reading';
    let stage: Stage = 'wait';
    let heard: { stage: Stage; at: number } = { stage, at: Date.now() };
    let started: (at: number) => void = () => {};
    const start = new Promise<number>((resolve) => (started = resolve));
    port.onmessage = (e) => {
      heard = { stage, at: Date.now() };
      const d = e.data as { type?: string; id?: string; entries?: unknown; result?: unknown; error?: unknown; image?: unknown; host?: unknown };
      if (d?.type === 'started') {
        started(heard.at);
        if (forFile) picturing = pictureForFile(port, forFile, done.signal);
      } else if (d?.type === 'blocked') cleanHosts([d.host]).forEach((h) => blocked.add(h));
      else if (d?.type === 'refetch') void answerRefetch(port, reach, d, done.signal, clock);
      else if (d?.type === 'log') logs.push(...cleanLogs(d.entries));
      else if ((d?.type === 'evalResult' || d?.type === 'shotResult') && typeof d.id === 'string') answers.get(d.id)?.(d);
    };
    port.postMessage({
      type: 'render',
      html,
      ...(page ? { path: page.path, files: page.files, root: page.root, storage: freshStorage ? undefined : page.storage?.items() } : {}),
      ...(screenshot || forFile ? { keepDrawings: true } : {}),
      tried: true
    });
    const opened = await Promise.race([start, late]);
    if (opened === null) return notStarted();
    heard = { stage, at: opened };
    const stuck = new Promise<'stuck'>((resolve) => {
      watch = setInterval(() => {
        if (Date.now() - heard.at > STUCK_MS) resolve('stuck');
        else port.postMessage({ type: 'ping', n: 0 });
      }, 1000);
    });
    // A check sent as each stage begins tells whether the page was still answering then
    const enter = (next: Stage) => {
      stage = next;
      port.postMessage({ type: 'ping', n: 0 });
    };
    const closed = (): PageInspection => ({ logs, text: '', closed: { stuck: heard.stage, at: heard.at - opened }, ...blockedOf() });
    /** Send the page a job and wait for its answer: null when there is none within `ms`, 'stuck' when the page stops answering first */
    const ask = (job: { type: string; code: string }, ms: number) =>
      Promise.race([
        new Promise<{ result?: unknown; error?: unknown; image?: unknown }>((resolve) => {
          const id = crypto.randomUUID();
          answers.set(id, resolve);
          port.postMessage({ ...job, id });
        }),
        sleepOn(clock, ms).then(() => null),
        stuck
      ]);
    /** Run code on the page: what it returned or threw, as text */
    const evalIn = (code: string, ms: number) =>
      ask({ type: 'eval', code }, ms).then((d) => (d && d !== 'stuck' ? { result: typeof d.result === 'string' ? d.result : undefined, error: typeof d.error === 'string' ? d.error : undefined } : d));
    if ((await Promise.race([sleepOn(clock, waitMs, signal), stuck])) === 'stuck') return closed();
    enter('script');
    const ran = script ? await evalIn(script, SCRIPT_MS) : undefined;
    if (ran === 'stuck') return closed();
    enter('reading');
    // Changes the script made, and logs it caused, have a moment to show
    if (script) await sleep(300);
    // Reading answers at once on a page that is not busy: one that does not answer is stuck
    const shown = await evalIn('return document.body ? document.body.innerText : ""', STUCK_MS);
    if (!shown || shown === 'stuck') return { ...closed(), scriptResult: ran?.result, scriptError: ran?.error };
    const boxes = layout ? await evalIn(LAYOUT_CODE, 2000) : undefined;
    const picture = library ? await takeShot(library, ask) : undefined;
    // The last logs go out at most 0.2 s after they happen
    await sleep(250);
    read = true;
    return {
      logs,
      text: shown.result ?? '',
      scriptResult: ran?.result,
      scriptError: ran?.error,
      ...(ran === null ? { scriptTimedOut: true } : {}),
      ...(boxes && boxes !== 'stuck' ? { layout: cleanLayout(boxes.result) } : {}),
      ...(picture ? { screenshot: picture } : {}),
      ...blockedOf()
    };
  } finally {
    clearInterval(watch);
    const end = () => (done.abort(), f.remove());
    if (read && picturing) void picturing.then(end);
    else end();
  }
}

/**
 * Picture a tried page with the library (its source on the way): the picture, or why there is none, as one clause the
 * tool's sentence ends with (an error's text, from the sandbox or the browser, on one line and without its final period)
 */
async function takeShot(
  library: Promise<string>,
  ask: (job: { type: string; code: string }, ms: number) => Promise<{ error?: unknown; image?: unknown } | null | 'stuck'>
): Promise<{ image: Blob } | { error: string }> {
  const why = (text: string) => ({ error: text.replace(/\s+/g, ' ').trim().slice(0, 300).replace(/[\s.]+$/, '') || 'no reason was given' });
  try {
    const d = await ask({ type: 'shot', code: await library }, 10_000);
    if (d === 'stuck') return why(`the page stopped answering for ${STUCK_MS / 1000} s while it was pictured`);
    if (!d) return why('the page did not finish its picture within 10 s');
    if (typeof d.error === 'string') return why(d.error);
    return { image: await shotImage(d.image) };
  } catch (e) {
    return why((e as Error)?.message || String(e));
  }
}

/** Wait ms (a stop given ends the wait at once) */
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((r) => {
    const timer = setTimeout(r, ms);
    signal?.addEventListener('abort', () => (clearTimeout(timer), r()), { once: true });
  });

// ---- running code: hidden sandbox frames, jobs answered by id over their ports ----
// Worker runs that reach the same share one frame (each worker is stopped after its run; of the allowed sites, only
// the latest list keeps one). A run on the page itself (dom) gets a frame of its own that is removed afterwards: code
// there could change the page for every later run
interface Hidden {
  frame: HTMLIFrameElement;
  port: Promise<MessagePort>;
}
const shared = new Map<string, Hidden>();
const reachKey = (reach: SandboxReach) => (typeof reach === 'string' ? reach : `allowlist:${reach.join(' ')}`);
/**
 * Jobs waiting for their answer, by id: answer checks the shape of what arrives itself; its requests fetched again
 * hold its clock and end with it (signal)
 */
const pending = new Map<string, { answer(d: Record<string, unknown>): void; clock: Clock; signal: AbortSignal }>();

/** Drop a shared frame (stuck past its time limit, or of sites no longer the list); the next run makes a fresh one */
function resetShared(key: string) {
  shared.get(key)?.frame.remove();
  shared.delete(key);
}

/**
 * Stop the Python started ahead in every shared frame but the one of `reach` (python3 runs there now): one in a page of
 * a network the user no longer has would go on loading packages for a command that never comes
 */
export function dropSparesBut(reach: SandboxReach) {
  const key = reachKey(reach);
  for (const [k, h] of shared)
    if (k !== key)
      void h.port.then((port) => {
        port.postMessage({ type: 'dropSpare' });
      });
}

function hiddenFrame(reach: SandboxReach): Hidden {
  const f = document.createElement('iframe');
  f.setAttribute('sandbox', SANDBOX_FLAGS);
  f.setAttribute('aria-hidden', 'true');
  f.tabIndex = -1;
  f.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden';
  const port = connect(f, reach).then((port) => {
    port.onmessage = (e) => {
      const d = e.data as Record<string, unknown> | null;
      if (d?.type === 'refetch') {
        const job = typeof d.job === 'string' ? pending.get(d.job) : undefined;
        void answerRefetch(port, reach, d, job?.signal, job?.clock);
        return;
      }
      // A shell's Python loading a package whose wheel the app ships
      if (d?.type === 'pythonFile') {
        if (typeof d.id === 'number' && typeof d.name === 'string') answerPythonFile(port, d.id, d.name);
        return;
      }
      // A shell's Python starting or loading its packages: its time does not count meanwhile
      if (d?.type === 'hold') {
        const job = typeof d.job === 'string' ? pending.get(d.job) : undefined;
        if (d.on === true) job?.clock.hold();
        else if (d.on === false) job?.clock.release();
        return;
      }
      if ((d?.type !== 'result' && d?.type !== 'scriptResult' && d?.type !== 'shellResult') || typeof d.id !== 'string') return;
      pending.get(d.id)?.answer(d);
      pending.delete(d.id);
    };
    return port;
  });
  f.src = sandboxUrl(reach);
  document.body.append(f);
  return { frame: f, port };
}

export const RUN_TIMEOUT_MS = 10_000;
/** A worker's run asked to stop is answered at once; one that is not by then is taken as stopped with nothing printed */
const STOP_MS = 1000;

/** Why a run did not end by itself: its time limit, or the user */
export type Stopped = 'time' | 'user';
/** A stop as the model reads it (limitMs: the run's time limit) */
export const stoppedText = (why: Stopped, limitMs = RUN_TIMEOUT_MS) => (why === 'time' ? `Stopped after ${limitMs / 1000} s.` : 'Stopped by the user.');
export const stoppedOf = (d: Record<string, unknown>): Stopped | undefined => (d.stopped === 'time' || d.stopped === 'user' ? d.stopped : undefined);

/**
 * Send a job to the sandbox page of what it reaches (none by default: the app's own code needs none) with transfer (ports or
 * buffers it takes over), and wait for its answer, taken by `answer` in its own shape. A worker's job stopped by its
 * time limit (timeoutMs) or the signal is answered by the sandbox with what it printed so far ({ stopped }); code on
 * the page (dom) is stopped by dropping its frame, and what it printed is lost. The time a request of it waits to be
 * fetched again through the app, and a shell's Python starting, do not count
 */
export async function sandboxJob<T>(
  message: Record<string, unknown>,
  { dom = false, reach = 'none', signal, transfer = [], timeoutMs = RUN_TIMEOUT_MS }: { dom?: boolean; reach?: SandboxReach; signal?: AbortSignal; transfer?: Transferable[]; timeoutMs?: number },
  answer: (d: Record<string, unknown>) => T
): Promise<T> {
  const key = reachKey(reach);
  const own = dom ? hiddenFrame(reach) : null;
  let h = own ?? shared.get(key);
  if (!h) {
    if (typeof reach !== 'string') for (const k of shared.keys()) if (k.startsWith('allowlist:')) resetShared(k);
    shared.set(key, (h = hiddenFrame(reach)));
  }
  const port = await h.port;
  const id = crypto.randomUUID();
  const clock = holdableClock();
  const fetching = new AbortController();
  return new Promise((resolve) => {
    const end = (d: Record<string, unknown>) => {
      cancelGuard();
      pending.delete(id);
      fetching.abort();
      signal?.removeEventListener('abort', onAbort);
      own?.frame.remove();
      resolve(answer(d));
    };
    // A worker is stopped by the sandbox itself, so no answer by then means the sandbox failed
    const limit = dom ? timeoutMs : timeoutMs + 2000;
    let cancelGuard = clock.after(limit, () => {
      if (!own) resetShared(key);
      end(own ? { stopped: 'time' } : { error: `Stopped: no answer within ${limit} ms.` });
    });
    const onAbort = () => {
      if (own) return end({ stopped: 'user' });
      port.postMessage({ type: 'stop', id });
      cancelGuard();
      const stopping = setTimeout(() => end({ stopped: 'user' }), STOP_MS);
      cancelGuard = () => clearTimeout(stopping);
    };
    if (signal?.aborted) return end({ stopped: 'user' });
    signal?.addEventListener('abort', onAbort, { once: true });
    pending.set(id, { answer: end, clock, signal: fetching.signal });
    port.postMessage({ ...message, id, timeoutMs }, transfer);
  });
}

export interface RunOptions {
  /** Text files the code reads as `files` ({ name: text }) */
  files?: Record<string, string>;
  /** Run on the sandbox page instead of a worker, so the code has DOMParser (stopped by removing the frame) */
  dom?: boolean;
  /** What it reaches (none by default) */
  reach?: SandboxReach;
  /** Stops the run at once */
  signal?: AbortSignal;
}

/**
 * Run JavaScript in the sandbox: no access to the app, requests only where its network reaches, stopped after
 * RUN_TIMEOUT_MS. A run that is stopped gives what it logged until then (in a worker), and the stop as its error
 */
export function runJavaScript(code: string, { files = {}, dom = false, reach, signal }: RunOptions = {}): Promise<RunResult> {
  return sandboxJob({ type: 'run', code, files, dom }, { dom, reach, signal }, (d): RunResult => {
    const stopped = stoppedOf(d);
    const blocked = cleanHosts(d.blocked);
    return {
      logs: Array.isArray(d.logs) ? d.logs.map(String) : [],
      result: !stopped && typeof d.result === 'string' ? d.result : undefined,
      error: stopped ? stoppedText(stopped) : typeof d.error === 'string' ? d.error : undefined,
      ...(blocked.length ? { blocked } : {})
    };
  });
}

/** A run's output as plain text (console lines, then the returned value or the error) */
export function runText(r: RunResult): string {
  return [...r.logs, ...(r.result !== undefined ? [`→ ${r.result}`] : []), ...(r.error ? [`Error: ${r.error}`] : [])].join('\n');
}

// ---- JavaScript run as Node would run it (sandbox/node.js) ----
/** What a script runs with: paths are absolute; the files are in memory only, for this run */
export type ScriptJob = ScriptRun & ({ /** The script's path ('/skills/x/scripts/fill.js') */ main: string } | { /** The code itself, run as `node -e` runs it */ code: string });

interface ScriptRun {
  args: string[];
  /** Where relative paths start */
  cwd: string;
  /** The files it starts with: text, or bytes */
  files: Record<string, string | Uint8Array>;
  /** Directories nothing may be written in */
  readOnly: string[];
  /** Libraries require() and import give by name: the source of a CommonJS module each (libraries.ts) */
  libraries: Record<string, string>;
  /** Every library the app has, loaded or not (to say why one is missing) */
  libraryNames: string[];
}

export interface ScriptResult {
  /** Its exit code (1 for an error nothing caught, or when it did not end by itself) */
  code: number;
  /**
   * What it printed, each cut at a million characters; the *Chars say how much there was (for a run that did not end,
   * what was printed until then, and as much as was kept)
   */
  stdout: string;
  stderr: string;
  stdoutChars: number;
  stderrChars: number;
  /** The files it wrote, by path, as they were when it ended (none when it did not end by itself) */
  written: Record<string, string | Uint8Array>;
  /** It was stopped before it ended */
  stopped?: Stopped;
  /** The sandbox failed */
  error?: string;
  /** Sites not allowed that it asked for (on Ask) */
  blocked?: string[];
}

/** A script's result as the sandbox sent it, in its own shape only */
function cleanScriptResult(d: Record<string, unknown>): ScriptResult {
  const str = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '');
  const num = (k: string, or: number) => (typeof d[k] === 'number' && Number.isFinite(d[k]) ? Math.round(d[k] as number) : or);
  const printed = { stdout: str('stdout'), stderr: str('stderr'), stdoutChars: num('stdoutChars', str('stdout').length), stderrChars: num('stderrChars', str('stderr').length) };
  const stopped = stoppedOf(d);
  const blocked = cleanHosts(d.blocked);
  const told = { ...printed, ...(blocked.length ? { blocked } : {}) };
  if (stopped) return { code: 1, ...told, written: {}, stopped };
  if (typeof d.error === 'string') return { code: 1, ...told, written: {}, error: d.error };
  const written: Record<string, string | Uint8Array> = {};
  if (d.written && typeof d.written === 'object')
    for (const [path, v] of Object.entries(d.written)) if (path.startsWith('/') && (typeof v === 'string' || v instanceof Uint8Array)) written[path] = v;
  return { code: num('code', 1), ...told, written };
}

/**
 * Run a script in a sandbox worker of its own, or on the sandbox page itself with dom (document and DOMParser; stopped
 * by removing the frame, and then what it printed is lost): no access to the app, requests only where its network
 * reaches, stopped after RUN_TIMEOUT_MS
 */
export function runScript(job: ScriptJob, { dom = false, reach, signal }: { dom?: boolean; reach?: SandboxReach; signal?: AbortSignal } = {}): Promise<ScriptResult> {
  return sandboxJob({ type: 'script', job, dom }, { dom, reach, signal }, cleanScriptResult);
}
