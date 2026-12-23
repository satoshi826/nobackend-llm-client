// The browser the CLI runs the app's page in: Chrome with a profile of the CLI's own, driven over its debugging pipe.
// No port is opened, on the pipe or for the pages: the browser hands the CLI every request to the pages' origins, and
// what else the pages request (the providers' answers, with the keys sent for them) stays in the browser.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { fieldsOf, listOf, stringOf } from '../src/lib/parse.ts';
import type { Answer, Request } from './files.ts';

/** The origins the CLI serves (scripts/variants.ts cli) */
const ORIGINS = 'https://*.nbl.localhost/*';

/** Asked of every start: nothing of the browser's own goes to the network, and it leaves the system's keychain alone */
const FLAGS = [
  '--no-first-run',
  '--no-default-browser-check',
  '--no-startup-window',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-default-apps',
  '--disable-domain-reliability',
  '--disable-extensions',
  '--disable-sync',
  '--no-pings',
  '--password-store=basic',
  '--use-mock-keychain',
  // The page waits, unseen, for the user's next message
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding'
];

const MAC = ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser'].flatMap((app) => ['/Applications', join(homedir(), 'Applications')].map((dir) => join(dir, `${app}.app/Contents/MacOS/${app}`)));
const LINUX = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser'];

/** The browser to run: the one NBL_CLI_BROWSER names, else the first installed */
export const findBrowser = (env: Record<string, string | undefined>): string | undefined =>
  env.NBL_CLI_BROWSER || (process.platform === 'darwin' ? MAC : (env.PATH ?? '').split(delimiter).flatMap((dir) => LINUX.map((name) => join(dir, name)))).find((p) => existsSync(p));

type Fields = Record<string, unknown>;
interface Waiting {
  resolve(result: Fields): void;
  reject(e: Error): void;
}

/** The browser closed, or the page went */
export class BrowserGone extends Error {}

export class Browser {
  private readonly process: ChildProcess;
  private readonly pipe: Writable;
  private readonly waiting = new Map<number, Waiting>();
  private readonly heard = new Map<string, ((params: Fields) => void)[]>();
  private last = 0;
  /** Resolves once the browser has ended */
  readonly ended: Promise<void>;

  private constructor(process: ChildProcess, to: Writable, from: Readable) {
    this.process = process;
    this.pipe = to;
    this.ended = new Promise((resolve) => {
      const gone = () => {
        for (const w of this.waiting.values()) w.reject(new BrowserGone('The browser has closed'));
        this.waiting.clear();
        resolve();
      };
      process.once('exit', gone);
      process.once('error', gone);
    });
    // What is sent as it ends goes nowhere
    to.on('error', () => undefined);
    from.on('error', () => undefined);
    let parts: Buffer[] = [];
    from.on('data', (chunk: Buffer) => {
      let start = 0;
      for (let end = chunk.indexOf(0); end >= 0; end = chunk.indexOf(0, start)) {
        this.receive(Buffer.concat([...parts, chunk.subarray(start, end)]).toString('utf8'));
        parts = [];
        start = end + 1;
      }
      if (start < chunk.length) parts.push(chunk.subarray(start));
    });
  }

  /** profile: the folder it keeps its data in; window: shown on the screen (else headless) */
  static async start(executable: string, profile: string, { window = false, lang }: { window?: boolean; lang: string }): Promise<Browser> {
    const args = [...FLAGS, ...(window ? [] : ['--headless']), `--lang=${lang}`, '--remote-debugging-pipe', `--user-data-dir=${profile}`];
    // In a process group of its own: a Ctrl-C in the terminal is the CLI's to act on
    const child = spawn(executable, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], detached: true });
    const [, , , to, from] = child.stdio;
    if (!to || !('write' in to) || !from || !('read' in from)) throw new Error('The browser gave no pipe');
    const browser = new Browser(child, to, from);
    await browser.send('Browser.getVersion');
    // What a page of it was asked would never be answered
    browser.on('Inspector.targetCrashed', () => void browser.close());
    return browser;
  }

  private receive(text: string) {
    const m = fieldsOf(JSON.parse(text));
    const w = typeof m.id === 'number' ? this.waiting.get(m.id) : undefined;
    if (typeof m.id === 'number') this.waiting.delete(m.id);
    if (w && m.error) w.reject(new Error(stringOf(fieldsOf(m.error).message) ?? 'The browser refused'));
    else if (w) w.resolve(fieldsOf(m.result));
    else for (const f of this.heard.get(stringOf(m.method) ?? '') ?? []) f(fieldsOf(m.params));
  }

  /** A command of the DevTools protocol, to the browser or to a page attached to (sessionId) */
  send(method: string, params: Fields = {}, sessionId?: string): Promise<Fields> {
    if (this.process.exitCode !== null || this.process.signalCode !== null || !this.process.pid) return Promise.reject(new BrowserGone('The browser has closed'));
    const id = ++this.last;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.pipe.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }

  on(method: string, f: (params: Fields) => void) {
    this.heard.set(method, [...(this.heard.get(method) ?? []), f]);
  }

  /** Answers every request to the pages' origins; frame: the frame it was made in */
  async serve(answer: (r: Request, frame: string | undefined) => Promise<Answer>): Promise<void> {
    this.on('Fetch.requestPaused', (p) => {
      const req = fieldsOf(p.request);
      const body = listOf(req.postDataEntries).map((e) => Buffer.from(stringOf(fieldsOf(e).bytes) ?? '', 'base64'));
      const headers = Object.fromEntries(Object.entries(fieldsOf(req.headers)).map(([k, v]) => [k.toLowerCase(), stringOf(v) ?? '']));
      void answer({ method: stringOf(req.method) ?? '', url: new URL(stringOf(req.url) ?? ''), headers, body: Buffer.concat(body) }, stringOf(p.frameId))
        .then((a) =>
          this.send('Fetch.fulfillRequest', {
            requestId: p.requestId,
            responseCode: a.status,
            responseHeaders: Object.entries(a.headers ?? {}).map(([name, value]) => ({ name, value })),
            body: Buffer.from(a.body ?? '').toString('base64')
          })
        )
        // The request was given up meanwhile
        .catch(() => undefined);
    });
    await this.send('Fetch.enable', { patterns: [{ urlPattern: ORIGINS }] });
  }

  /** Opens a page, empty; size: in a window of that size */
  async open(size?: { width: number; height: number }): Promise<Page> {
    const id = stringOf((await this.send('Target.createTarget', { url: 'about:blank', ...(size ? { newWindow: true, ...size } : {}) })).targetId) ?? '';
    const session = stringOf((await this.send('Target.attachToTarget', { targetId: id, flatten: true })).sessionId) ?? '';
    return new Page(this, id, session);
  }

  /** Closes it as a user would, so what it holds is written; killed when it does not end */
  async close(): Promise<void> {
    void this.send('Browser.close').catch(() => undefined);
    const timer = setTimeout(() => this.process.kill('SIGKILL'), 10_000);
    await this.ended;
    clearTimeout(timer);
  }
}

export class Page {
  /** Its main frame, whose id is the page's */
  readonly frame: string;
  private readonly browser: Browser;
  private readonly session: string;
  /** Resolves once the page is closed */
  readonly closed: Promise<void>;

  constructor(browser: Browser, id: string, session: string) {
    this.browser = browser;
    this.frame = id;
    this.session = session;
    this.closed = Promise.race([browser.ended, new Promise<void>((resolve) => browser.on('Target.detachedFromTarget', (p) => p.sessionId === session && resolve()))]);
  }

  private send(method: string, params?: Fields) {
    return this.browser.send(method, params, this.session);
  }

  async load(url: string): Promise<void> {
    await Promise.all([this.send('Page.enable'), this.send('Inspector.enable')]);
    const { errorText } = await this.send('Page.navigate', { url });
    if (errorText) throw new Error(`${url}: ${stringOf(errorText)}`);
  }

  /** What an expression of the page's comes to (a promise: once it has), or in a frame of it, apart from that frame's own scripts */
  async evaluate(expression: string, world?: number): Promise<unknown> {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, ...(world === undefined ? {} : { contextId: world }) });
    if (r.exceptionDetails) {
      const d = fieldsOf(r.exceptionDetails);
      throw new Error(stringOf(fieldsOf(d.exception).description) ?? stringOf(d.text) ?? 'The page failed');
    }
    return fieldsOf(r.result).value;
  }

  /** A world of the CLI's own in the frame of an origin that the page holds, for `evaluate`: it sees the frame's document, not its scripts' values */
  async worldIn(origin: string): Promise<number | undefined> {
    const tree = fieldsOf((await this.send('Page.getFrameTree')).frameTree);
    const frame = listOf(tree.childFrames)
      .map((f) => fieldsOf(fieldsOf(f).frame))
      .find((f) => f.securityOrigin === origin);
    if (!frame) return undefined;
    const { executionContextId } = await this.send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'nbl-cli' });
    return typeof executionContextId === 'number' ? executionContextId : undefined;
  }
}
