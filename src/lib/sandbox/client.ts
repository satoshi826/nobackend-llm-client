// The app's side of the sandbox (sandbox/sandbox.html): an <iframe sandbox="allow-scripts allow-forms"> with no origin of
// its own, on the page of what it reaches: any https address, the sites the user allows (the page is told them, and
// their CSP, as it connects, before anything runs on it), or nothing. The page announces itself once on the window; from
// then on the app talks to it over a private MessagePort, so whatever the shown HTML posts on the window is never
// listened to, and only the page that announced itself first gets what the app hands over: code that navigates its
// frame to another sandbox page (one that reaches more) gets nothing.
import { isSiteHost, sandboxCsp, sandboxPage, type SandboxNetwork } from '../../../csp.config';
import { fetchableUrl } from '../fetcher/protocol';
import { PageError, type Completion, type CompletionChunk, type CompletionRequest } from '../chat/completions';
import { isOneOf, isRecord, messageOf } from '../parse';
import { parseParsed, type Parsed, type ParseScript } from '../../../sandbox/shell-protocol';

export { isSiteHost, LIBRARY_HOSTS, SANDBOX_NETWORKS, type SandboxNetwork } from '../../../csp.config';
/**
 * What the sandbox reaches: any https address, nothing, nothing because the user turned off models' use of the web
 * (a model's run or tried page; its page says so), or the sites listed (hosts)
 */
export type SandboxReach = 'web' | 'none' | 'webOff' | readonly string[];
/** The user's answer about sites not allowed that the sandbox asked for: allow them this once, always (to the list), every site from now on (no more asking), or not */
export type SiteAnswer = 'once' | 'always' | 'all' | 'deny';
const networkOf = (reach: SandboxReach): SandboxNetwork => (reach === 'webOff' ? 'none' : typeof reach === 'string' ? reach : 'allowlist');
/** The sandbox page for what it reaches */
export const sandboxUrl = (reach: SandboxReach) => `${import.meta.env.BASE_URL}${sandboxPage(networkOf(reach))}`;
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

/** A GET fetched again through the app: what came (`url` after redirects), or why nothing did */
export type Refetched = { url: string; mime: string; data: ArrayBuffer } | { error: string };
/** Fetch a GET again: for the conversation the page or code runs for, when it runs for one */
type Refetch = (url: string, signal: AbortSignal, conversationId?: string) => Promise<Refetched>;
let refetch: Refetch | null = null;
/**
 * In a build with a relay: a GET of an https address that a page or code in the sandbox made and its site refused
 * (CORS) is fetched again with `f` (the fetch page, which asks the user), when the sandbox's network reaches the address
 */
export function refetchThrough(f: Refetch) {
  refetch = f;
}

/**
 * Wait for the sandbox page in a frame to announce itself, then hand it a private port, whether it may ask for GETs to
 * be fetched again (refetch), on the page of no network whether that is because models may not use the web (webOff),
 * and on the page of the allowed sites, those sites and their CSP
 */
export function connect(frame: HTMLIFrameElement, reach: SandboxReach, signal?: AbortSignal): Promise<MessagePort> {
  return new Promise((resolve) => {
    const onMessage = (e: MessageEvent) => {
      const page = frame.contentWindow;
      if (!page || e.source !== page || !isRecord(e.data) || e.data.type !== 'sandbox-ready') return;
      window.removeEventListener('message', onMessage);
      const ch = new MessageChannel();
      const hosts = typeof reach === 'string' ? null : reach.filter(isSiteHost);
      page.postMessage({ type: 'connect', ...(refetch ? { refetch: true } : {}), ...(reach === 'webOff' ? { webOff: true } : {}), ...(hosts ? { allow: { hosts, csp: sandboxCsp(hosts, false) } } : {}) }, '*', [ch.port2]);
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
  /**
   * What the app tells the page while it is shown (at each showing, all of it anew): called with what sends it, gives
   * what ends it. The page finds what it was told so far in window.appTold, and hears of more by the event 'app-told'
   */
  tell?(send: (told: Record<string, unknown>) => void): () => void;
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

/**
 * A model a page may name: id as create takes it, its price in USD per million tokens, what it can do as the app's
 * list says (each left out where the list does not say), and default on the model of a new chat
 */
export interface PageModel {
  id: string;
  name: string;
  context_length?: number;
  pricing?: { input?: number; output?: number };
  capabilities: { tools?: boolean; json_schema?: boolean; reasoning?: boolean };
  default?: true;
}

/** The calls a page with this api gets (sandbox/sandbox.html builds nbl from them) */
export const apiNames = (api: PageApi) => [
  ...(api.files ? ['files.list', 'files.read', 'files.write'] : []),
  ...(api.completions ? ['chat.completions.create'] : []),
  ...(api.models ? ['models'] : [])
];

/**
 * What a sandbox page sends the app over its port (sandbox/sandbox.html), in the shape the app reads: a job's answer
 * keeps its fields for the job's own parse (sandboxJob's `answer`)
 */
export type FromSandbox =
  | { type: 'pong' | 'started' }
  | { type: 'blocked'; host: string }
  | { type: 'refetch'; id: number; url: string; job?: string }
  | { type: 'call'; id: number; name: string; args: unknown }
  | { type: 'callAbort'; id: number }
  | { type: 'log'; entries: PageLog[] }
  | { type: 'storage'; items: Record<string, string> }
  | { type: 'pythonFile'; id: number; name: string }
  | { type: 'pythonKeep'; name: string; data: Blob }
  | { type: 'library'; id: number; path: string }
  | { type: 'later'; job: string; ms: number }
  | { type: 'evalResult'; id: string; result?: string; error?: string; bytes?: Blob }
  | { type: 'shotResult'; id: string; image: unknown; error?: string }
  | { type: 'result' | 'shellResult'; id: string; fields: Record<string, unknown> };

/** A message from a sandbox page, or undefined when it is not one */
export function parseFromSandbox(raw: unknown): FromSandbox | undefined {
  if (!isRecord(raw)) return undefined;
  const { type, id, name, job, error } = raw;
  const errorOf = typeof error === 'string' ? { error } : {};
  switch (type) {
    case 'pong':
    case 'started':
      return { type };
    case 'blocked':
      return typeof raw.host === 'string' ? { type, host: raw.host } : undefined;
    case 'refetch':
      return typeof id === 'number' && typeof raw.url === 'string' && (job === undefined || typeof job === 'string') ? { type, id, url: raw.url, ...(job !== undefined && { job }) } : undefined;
    case 'call':
      return typeof id === 'number' && typeof name === 'string' ? { type, id, name, args: raw.args } : undefined;
    case 'callAbort':
      return typeof id === 'number' ? { type, id } : undefined;
    case 'log':
      return { type, entries: cleanLogs(raw.entries) };
    case 'storage': {
      const items = cleanStorage(raw.items);
      return items ? { type, items } : undefined;
    }
    case 'pythonFile':
      return typeof id === 'number' && typeof name === 'string' ? { type, id, name } : undefined;
    case 'library':
      return typeof id === 'number' && typeof raw.path === 'string' ? { type, id, path: raw.path } : undefined;
    case 'pythonKeep':
      return typeof name === 'string' && raw.data instanceof Blob ? { type, name, data: raw.data } : undefined;
    case 'later':
      return typeof job === 'string' && typeof raw.ms === 'number' && raw.ms > 0 ? { type, job, ms: raw.ms } : undefined;
    case 'evalResult':
      return typeof id === 'string' ? { type, id, ...(typeof raw.result === 'string' && { result: raw.result }), ...(raw.bytes instanceof Blob && { bytes: raw.bytes }), ...errorOf } : undefined;
    case 'shotResult':
      return typeof id === 'string' ? { type, id, image: raw.image, ...errorOf } : undefined;
    case 'result':
    case 'shellResult':
      return typeof id === 'string' ? { type, id, fields: raw } : undefined;
  }
  return undefined;
}

/** An error as the page gets it: a TypeError, an AbortError or an Error, with a PageError's fields */
function errorAnswer(e: unknown) {
  return {
    error: messageOf(e) || String(e),
    ...(e instanceof TypeError ? { errorName: 'TypeError' } : isRecord(e) && e.name === 'AbortError' ? { errorName: 'AbortError' } : {}),
    ...(e instanceof PageError ? { errorFields: e.fields } : {})
  };
}

/**
 * Answer a page's call, checking what it sent before using it. signal stops it (the page stopped it, was closed or was
 * shown again); a streamed answer's chunks come before its result, as { type: 'callChunk', id, value }
 */
async function answerCall(port: MessagePort, api: PageApi, d: { id: number; name: string; args: unknown }, signal: AbortSignal) {
  const args = isRecord(d.args) ? d.args : {};
  const str = (k: string) => {
    if (typeof args[k] !== 'string') throw new Error(`${k} must be a string`);
    return args[k];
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
    else throw new Error(`${d.name} is not available to this page`);
    port.postMessage({ type: 'callResult', id: d.id, value });
  } catch (e) {
    port.postMessage({ type: 'callResult', id: d.id, ...errorAnswer(e) });
  }
}

/**
 * What answers a shown or tried page's calls of its api over port: given each message from the page, true when it was
 * a call or the stopping of one, which it answers or stops. Each call stops when the page stops it, or with `signal`
 */
export function callAnswerer(port: MessagePort, api: PageApi, signal: AbortSignal): (d: FromSandbox) => boolean {
  const calls = new Map<number, AbortController>();
  return (d) => {
    if (d.type === 'callAbort') calls.get(d.id)?.abort();
    else if (d.type !== 'call') return false;
    else if (!calls.has(d.id)) {
      const id = d.id;
      const stop = new AbortController();
      const end = () => stop.abort();
      calls.set(id, stop);
      signal.addEventListener('abort', end, { once: true });
      void answerCall(port, api, d, stop.signal).finally(() => (calls.delete(id), signal.removeEventListener('abort', end)));
    }
    return true;
  };
}

/**
 * Time that stops while held: a tried page's time does not count while a request of it waits to be fetched again
 * through the app (the user may be asked)
 */
export interface Clock {
  /** Runs fn after ms of time not held; returns what cancels it */
  after(ms: number, fn: () => void): () => void;
  hold(): void;
  release(): void;
}
export function holdableClock(): Clock {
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
export const sleepOn = (clock: Clock, ms: number, signal?: AbortSignal) =>
  new Promise<void>((r) => {
    const cancel = clock.after(ms, r);
    signal?.addEventListener('abort', () => (cancel(), r()), { once: true });
  });

/**
 * Answer the sandbox's request to fetch again a GET its site refused ({ type: 'refetch', id, url }) with { type:
 * 'refetched', id, url, mime, data } or { type: 'refetched', id, error }: only in a build that set refetchThrough, for
 * an https address the sandbox reaches, and while what asked is there (signal); the clock is held meanwhile.
 * conversationId: the conversation what asked runs for, if any
 */
export async function answerRefetch(port: MessagePort, reach: SandboxReach, d: { id: number; url: string }, signal: AbortSignal | undefined, conversationId?: string, clock?: Clock) {
  const u = fetchableUrl(d.url);
  const reaches = !!u && (reach === 'web' || (typeof reach !== 'string' && reach.includes(u.host)));
  let r: Refetched = { error: 'The app does not fetch it again.' };
  if (refetch && u && reaches && signal && !signal.aborted) {
    clock?.hold();
    try {
      r = await refetch(u.href, signal, conversationId);
    } finally {
      clock?.release();
    }
  }
  if ('error' in r) port.postMessage({ type: 'refetched', id: d.id, error: r.error });
  else port.postMessage({ type: 'refetched', id: d.id, url: r.url, mime: r.mime, data: r.data }, [r.data]);
}

/**
 * Answer the sandbox's asking for a file a Python loads as it runs, a package's wheel or one of bpy's
 * ({ type: 'pythonFile', id, name }): a Blob, or null for a wheel it fetches from Pyodide's CDN
 */
function answerPythonFile(port: MessagePort, id: number, name: string) {
  import('./python').then(({ pythonFile }) => pythonFile(name)).then(
    (value) => {
      port.postMessage({ type: 'callResult', id, value });
    },
    (err: unknown) => {
      port.postMessage({ type: 'callResult', id, error: messageOf(err) });
    }
  );
}

/**
 * Answer the sandbox's asking for a file of a library the app carries ({ type: 'library', id, path }), which a page or
 * a node run imports: a Blob, or null when no carried library has it
 */
export function answerLibrary(port: MessagePort, id: number, path: string) {
  import('./carried').then(({ libraryBlob }) => libraryBlob(path)).then(
    (value) => {
      port.postMessage({ type: 'callResult', id, value });
    },
    async (err: unknown) => {
      const error = (await siteUpdated()) ? 'the app was updated since it was opened, and the site no longer has this version of it: the user must reload the app' : `the app could not fetch it (${messageOf(err)})`;
      port.postMessage({ type: 'callResult', id, error });
    }
  );
}

declare const __APP_BUILD__: { commit: string } | undefined;

/**
 * Whether the site now serves another build than this page's (vite.config.ts writes version.json): a file of this
 * build that is fetched only when first used (a carried part named by its hash) may then be gone
 */
async function siteUpdated(): Promise<boolean> {
  if (typeof __APP_BUILD__ === 'undefined' || !__APP_BUILD__) return false;
  try {
    const r = await fetch(`${import.meta.env.BASE_URL}version.json`, { cache: 'no-store', credentials: 'omit' });
    const info: unknown = r.ok ? await r.json() : null;
    return isRecord(info) && typeof info.commit === 'string' && info.commit !== __APP_BUILD__.commit;
  } catch {
    return false;
  }
}

/** A line of a shown page's console, or something that went wrong on it (sandbox/sandbox.html, watchPage) */
export interface PageLog {
  level: (typeof LOG_LEVELS)[number];
  text: string;
}
const LOG_LEVELS = ['log', 'info', 'warn', 'error', 'debug', 'exception', 'resource', 'csp'] as const;

/** Log entries as the sandbox sent them, in their own shape only */
export function cleanLogs(raw: unknown): PageLog[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((e) => (isRecord(e) && isOneOf(LOG_LEVELS, e.level) && typeof e.text === 'string' ? [{ level: e.level, text: e.text.slice(0, 1000) }] : []));
}

/** Whether a log entry says something went wrong (shown to the user as an error) */
export const isProblem = (l: PageLog) => l.level === 'error' || l.level === 'exception' || l.level === 'resource' || l.level === 'csp';

/** Characters a page may keep in its localStorage (keys and values together): within a file's limit once saved as JSON */
export const STORAGE_LIMIT = 1_500_000;

/** A page's localStorage items as it sent them: strings only and within STORAGE_LIMIT, else null */
export function cleanStorage(raw: unknown): Record<string, string> | null {
  if (!isRecord(raw)) return null;
  const items: Record<string, string> = {};
  let chars = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== 'string') return null;
    chars += k.length + v.length;
    if (chars > STORAGE_LIMIT) return null;
    items[k] = v;
  }
  return items;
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
    const calls = page?.api && callAnswerer(port, page.api, ctrl.signal);
    const picture = page?.picture?.();
    port.onmessage = (e) => {
      const d = parseFromSandbox(e.data);
      if (!d) return;
      if (d.type === 'pong') last = Date.now();
      else if (d.type === 'started' && picture) void pictureForFile(port, picture, ctrl.signal);
      else if (d.type === 'blocked') cleanHosts([d.host]).forEach((h) => onBlocked?.(h));
      else if (d.type === 'refetch') void answerRefetch(port, reach, d, ctrl.signal);
      else if (d.type === 'library') answerLibrary(port, d.id, d.path);
      else if (calls && calls(d)) return;
      else if (d.type === 'log') onLog?.(d.entries);
      // What the shown page sent: kept only in the shape storage has
      else if (d.type === 'storage') page?.storage?.save(d.items);
    };
    // With page: path and files (Blobs go across without copying their bytes), the localStorage it starts with, and
    // the calls it may make
    port.postMessage({
      type: 'render',
      html,
      ...(page ? { path: page.path, files: page.files, root: page.root, storage: page.storage?.items(), api: page.api && apiNames(page.api) } : {}),
      ...(picture ? { keepDrawings: true } : {})
    });
    const untold = page?.tell?.((told) => {
      port.postMessage({ type: 'tell', told });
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
    ctrl.signal.addEventListener('abort', () => (clearInterval(timer), untold?.(), setTimeout(() => port.close(), 300)), { once: true });
  });
  return () => {
    clearTimeout(waiting);
    ctrl.abort();
  };
}

// ---- trying a page (inspect.ts, loaded on first use): what it reads back ----
export interface PageInspection {
  logs: PageLog[];
  /** The text the page shows (document.body.innerText), or with a selector that of the elements it matches */
  text: string;
  /** With a selector: how many elements it matched, or why it is not a selector */
  selected?: { matched: number } | { invalid: string };
  /** What the script given returned, or the error it threw */
  scriptResult?: string;
  /** What the script returned when it was bytes (a Blob, ArrayBuffer or typed array) */
  scriptBytes?: Blob;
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
  /** Its images and whether each loaded, when asked for */
  images?: PageImages;
  /** A picture of its view, when asked for, or why there is none (in English, one clause with no final period) */
  screenshot?: { image: Blob } | { error: string };
  /** Sites not allowed that it asked for (on Ask) */
  blocked?: string[];
}
/** The sizes of a tried page's view: a desktop window, or a phone held upright */
export const INSPECT_VIEWS = { desktop: { width: 1024, height: 768 }, phone: { width: 375, height: 812 } };
export type InspectView = keyof typeof INSPECT_VIEWS;
/** A picture arriving larger than this on a side is not taken (the page may have sent it) */
const SHOT_MAX_ARRIVING = 4096;
/** How long the script given to a tried page may run */
export const SCRIPT_MS = 10_000;

/** What became of an image of a tried page: loaded, failed to load, still loading, or no source given */
export const IMAGE_STATES = ['loaded', 'failed', 'loading', 'none'] as const;
/** A tried page's images (the first ones; more: how many were left out), each with its natural size once loaded */
export interface PageImages {
  list: { src: string; state: (typeof IMAGE_STATES)[number]; width?: number; height?: number }[];
  more: number;
}

/** Where a tried page's key elements are, in CSS pixels of its view (scrolled to the top) */
export interface PageLayout {
  /** The view the page had: the one asked, unless the browser gave its frame another (inspect.ts fitView) */
  view: { width: number; height: number };
  /** The browser laid the page out: else no element has a box (it gives none to a frame it does not draw) */
  laidOut: boolean;
  /** The whole page, scrolled or not */
  page: { width: number; height: number };
  boxes: LayoutBox[];
  /** Key elements past those listed (inspect.ts LAYOUT_BOXES) */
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

/** The library that pictures a page in the sandbox (its UMD build, as text): loaded when a picture is first asked for */
let shotLibrary: Promise<string> | undefined;
export function loadShotLibrary(): Promise<string> {
  shotLibrary ??= import('modern-screenshot/dist/index.js?raw').then((m) => m.default);
  // A failed load is tried again next time
  shotLibrary.catch(() => (shotLibrary = undefined));
  return shotLibrary;
}

/** A picture as the sandbox sent it: an ImageBitmap of a sane size only (the page may have sent anything; another is closed) */
export function arrivedShot(raw: unknown): ImageBitmap {
  if (!(raw instanceof ImageBitmap)) throw new Error('the sandbox sent no picture');
  if (raw.width && raw.height && raw.width <= SHOT_MAX_ARRIVING && raw.height <= SHOT_MAX_ARRIVING) return raw;
  raw.close();
  throw new Error('the picture has an unexpected size');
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
export async function pictureForFile(port: MessagePort, take: (view: ImageBitmap) => void, stop: AbortSignal): Promise<void> {
  await sleep(PICTURE_AFTER_MS, stop);
  if (!stop.aborted) await idle();
  const code = stop.aborted ? null : await loadShotLibrary().catch(() => null);
  if (!code || stop.aborted) return;
  const id = crypto.randomUUID();
  let onShot = (_e: MessageEvent) => {};
  const answer = new Promise<unknown>((resolve) => {
    onShot = (e) => {
      const d = parseFromSandbox(e.data);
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

/** Wait ms (a stop given ends the wait at once) */
export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((r) => {
    const timer = setTimeout(r, ms);
    signal?.addEventListener('abort', () => (clearTimeout(timer), r()), { once: true });
  });

// ---- running code: hidden sandbox frames, jobs answered by id over their ports ----
// Worker runs that reach the same share one frame (each worker is stopped after its run; of the allowed sites, only
// the latest list keeps one). A job on the page itself (dom: parsing scripts) gets a frame of its own that is removed
// afterwards: what it leaves there (the names a page's scripts declare) would reach every later job
interface Hidden {
  frame: HTMLIFrameElement;
  /** null: its page did not load within CONNECT_MS */
  port: Promise<MessagePort | null>;
}
const shared = new Map<string, Hidden>();
const reachKey = (reach: SandboxReach) => (typeof reach === 'string' ? reach : `allowlist:${reach.join(' ')}`);
/**
 * Jobs waiting for their answer, by id: answer checks the shape of what arrives itself; alive: its page is there (a
 * pong); later: time went by that does not count; its requests fetched again end with it (signal)
 */
interface Pending {
  port: MessagePort;
  answer(d: Record<string, unknown>): void;
  alive(): void;
  later?(ms: number): void;
  signal: AbortSignal;
  conversationId?: string;
}
const pending = new Map<string, Pending>();

/** Drop a shared frame (stuck past its time limit, not loaded, or of sites no longer the list); the next run makes a fresh one */
function resetShared(key: string) {
  shared.get(key)?.frame.remove();
  shared.delete(key);
}

/**
 * Stop the Python started ahead in every shared frame but the one of `but` (python3 runs there now): one in a page of
 * a network the user no longer has would go on loading packages for a command that never comes; with none, in every
 * frame (Python was removed)
 */
export function dropSpares(but?: SandboxReach) {
  const key = but && reachKey(but);
  for (const [k, h] of shared)
    if (k !== key)
      void h.port.then((port) => {
        port?.postMessage({ type: 'dropSpare' });
      });
}

function hiddenFrame(reach: SandboxReach): Hidden {
  const f = document.createElement('iframe');
  f.setAttribute('sandbox', SANDBOX_FLAGS);
  f.setAttribute('aria-hidden', 'true');
  f.tabIndex = -1;
  f.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden';
  const giveUp = new AbortController();
  const connected = connect(f, reach, giveUp.signal).then((port) => {
    port.onmessage = (e) => {
      const d = parseFromSandbox(e.data);
      if (d?.type === 'refetch') {
        const job = d.job === undefined ? undefined : pending.get(d.job);
        void answerRefetch(port, reach, d, job?.signal, job?.conversationId);
      }
      // A shell's Python loading a package: its wheel, if kept or shipped; one it fetched from Pyodide's CDN, to keep
      else if (d?.type === 'pythonFile') answerPythonFile(port, d.id, d.name);
      // A node run importing a carried library: its files
      else if (d?.type === 'library') answerLibrary(port, d.id, d.path);
      else if (d?.type === 'pythonKeep') void import('./python').then(({ keepPythonPackage }) => keepPythonPackage(d.name, d.data)).catch(() => {});
      else if (d?.type === 'later') pending.get(d.job)?.later?.(d.ms);
      else if (d?.type === 'pong') {
        for (const job of pending.values()) if (job.port === port) job.alive();
      } else if (d?.type === 'result' || d?.type === 'shellResult') {
        pending.get(d.id)?.answer(d.fields);
        pending.delete(d.id);
      }
    };
    return port;
  });
  f.src = sandboxUrl(reach);
  document.body.append(f);
  const late = sleep(CONNECT_MS).then(() => {
    giveUp.abort();
    return null;
  });
  return { frame: f, port: Promise.race([connected, late]) };
}

export const RUN_TIMEOUT_MS = 10_000;
/**
 * A worker's run asked to stop is answered within this (the sandbox gives a shell's worker half of it to answer); one
 * that is not is taken as stopped with nothing printed
 */
const STOP_MS = 1000;
/** Past its time limit, a run is over when the sandbox leaves this many questions, a second apart, unanswered */
const UNANSWERED_MAX = 3;
const LOST = "Stopped: the app's sandbox, which runs this, no longer answered after the time limit. What it printed is lost; the next run gets a fresh sandbox.";
const NOT_LOADED = `Nothing ran: the app's sandbox page did not load within ${CONNECT_MS / 1000} s. A browser extension that blocks content (an ad blocker) may be blocking it, or the app is offline.`;

/** Why a run did not end by itself: its time limit, or the user */
export type Stopped = 'time' | 'user';
/** A stop as the model reads it (limitMs: the run's time limit; printed: its output until then comes before it) */
export const stoppedText = (why: Stopped, limitMs = RUN_TIMEOUT_MS, printed = false) =>
  (why === 'time' ? `Stopped after ${limitMs / 1000} s, its time limit` : 'Stopped by the user') + (printed ? ': the output above is what it printed until then, cut off there.' : '.');
export const stoppedOf = (d: Record<string, unknown>): Stopped | undefined => (d.stopped === 'time' || d.stopped === 'user' ? d.stopped : undefined);

/**
 * Send a job to the sandbox page of what it reaches (none by default: the app's own code needs none) with transfer (ports or
 * buffers it takes over), and wait for its answer, taken by `answer` in its own shape. A worker's job stopped by its
 * time limit (timeoutMs) or the signal is answered by the sandbox with what it printed so far ({ stopped }); a job on
 * the page (dom) is stopped by dropping its frame. The sandbox counts a worker's time, and tells (later) of what does
 * not count: a request of it waiting to be fetched again through the app, a shell's Python starting, and the app being
 * suspended by the browser. Nor does the page's loading count, which has a limit of its own (CONNECT_MS)
 */
export async function sandboxJob<T>(
  message: Record<string, unknown>,
  {
    dom = false,
    reach = 'none',
    signal,
    transfer = [],
    timeoutMs = RUN_TIMEOUT_MS,
    later,
    conversationId
  }: { dom?: boolean; reach?: SandboxReach; signal?: AbortSignal; transfer?: Transferable[]; timeoutMs?: number; later?(ms: number): void; conversationId?: string },
  answer: (d: Record<string, unknown>) => T
): Promise<T> {
  if (signal?.aborted) return answer({ stopped: 'user' });
  const key = reachKey(reach);
  const own = dom ? hiddenFrame(reach) : null;
  let h = own ?? shared.get(key);
  if (!h) {
    if (typeof reach !== 'string') for (const k of shared.keys()) if (k.startsWith('allowlist:')) resetShared(k);
    const made = (h = hiddenFrame(reach));
    shared.set(key, made);
    void made.port.then((port) => {
      if (!port && shared.get(key) === made) resetShared(key);
    });
  }
  const stopped = new Promise<null>((resolve) => signal?.addEventListener('abort', () => resolve(null), { once: true }));
  const port = await Promise.race([h.port, stopped]);
  if (!port || signal?.aborted) {
    own?.frame.remove();
    return answer(signal?.aborted ? { stopped: 'user' } : { error: NOT_LOADED });
  }
  const id = crypto.randomUUID();
  const fetching = new AbortController();
  return new Promise((resolve) => {
    const end = (d: Record<string, unknown>) => {
      clearTimeout(timer);
      pending.delete(id);
      fetching.abort();
      signal?.removeEventListener('abort', onAbort);
      own?.frame.remove();
      resolve(answer(d));
    };
    // A worker is stopped by the sandbox itself, which knows what time counts: from its limit on, the sandbox is only
    // asked whether it is still there. Not once only: after the app was suspended, a timer may come before an answer
    let unanswered = 0;
    const onLimit = () => {
      if (own) return end({ stopped: 'time' });
      if (unanswered++ === UNANSWERED_MAX) {
        resetShared(key);
        return end({ error: LOST });
      }
      port.postMessage({ type: 'ping', n: 0 });
      timer = setTimeout(onLimit, 1000);
    };
    let timer = setTimeout(onLimit, timeoutMs);
    const onAbort = () => {
      if (own) return end({ stopped: 'user' });
      port.postMessage({ type: 'stop', id });
      clearTimeout(timer);
      timer = setTimeout(() => end({ stopped: 'user' }), STOP_MS);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    pending.set(id, { port, answer: end, alive: () => (unanswered = 0), later, signal: fetching.signal, conversationId });
    port.postMessage({ ...message, id, timeoutMs }, transfer);
  });
}

/**
 * Parse scripts on a sandbox page of its own, running none of them (a page's classic scripts declare their names there,
 * as on the page): what it found of each, or undefined when the page did not answer
 */
export function parseOnPage(scripts: ParseScript[]): Promise<Parsed[] | undefined> {
  return sandboxJob({ type: 'parse', scripts }, { dom: true }, (d) => {
    const parsed = parseParsed(d.parsed);
    return parsed?.length === scripts.length ? parsed : undefined;
  });
}
