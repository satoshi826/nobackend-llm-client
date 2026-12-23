// The CLI (nbl): the app's logic in a page of a browser without a window, its files the folder it runs in, its
// questions in the terminal. The keys stay in the key vault's page (nbl keys sets them there): they never reach Node
import { createHash } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { detectLang, formatNumber, getLang, setLang } from '../src/lib/i18n/index.ts';
import { fieldsOf, isOneOf, listOf, messageOf, stringOf, stringsOf } from '../src/lib/parse.ts';
import { Browser, BrowserGone, findBrowser, type Page } from './browser.ts';
import { fetchQuestion, pressFetch } from './fetch.ts';
import { Folder, MAX_FILES, TooManyFiles } from './files.ts';
import { t } from './messages.ts';
import { linesOf, parseEvent, type Event, type Opening } from './protocol.ts';
import { siteOf } from './site.ts';
import { Terminal, type Streams } from './terminal.ts';

export interface World extends Streams {
  cwd: string;
  env: Record<string, string | undefined>;
  /** Where its pages are built (cli/build.ts) */
  web: string;
}

/** What ends the CLI with a word to the user, and no more */
class Told extends Error {}

const APP = 'https://app.nbl.localhost';

// ---- The command line ----

const COMMANDS = ['keys', 'models', 'allowed'] as const;
interface Command {
  what: 'chat' | (typeof COMMANDS)[number] | 'help';
  last: boolean;
  model?: string;
  /** The message, or the provider whose key to set */
  text?: string;
}

function parseArgs(args: string[]): Command {
  const c: Command = { what: 'chat', last: false };
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? '';
    if (a === '--') {
      words.push(...args.slice(i + 1));
      break;
    }
    if (a === '-c' || a === '--continue') c.last = true;
    else if (a === '-h' || a === '--help') c.what = 'help';
    else if (a === '-m' || a === '--model') {
      const model = args[++i];
      if (!model) throw new Told(t('needsValue', { option: a }));
      c.model = model;
    } else if (a.startsWith('-')) throw new Told(t('badOption', { option: a }));
    else words.push(a);
  }
  const [first] = words;
  if (c.what === 'chat' && isOneOf(COMMANDS, first) && args[0] === first) {
    c.what = first;
    words.shift();
  }
  if (words.length) c.text = words.join(' ');
  return c;
}

// ---- What it keeps ----

/** The CLI's own folder: the browser's profile (the vault's keys, the conversations) and the trash */
function homeOf(env: World['env']): string {
  if (env.NBL_CLI_HOME) return env.NBL_CLI_HOME;
  if (process.platform === 'darwin') return join(homedir(), 'Library/Application Support/nobackend-llm-client-cli');
  return join(env.XDG_DATA_HOME || join(homedir(), '.local/share'), 'nobackend-llm-client-cli');
}

/** One nbl at a time: a profile is one browser's. The system's own lock on a file, gone with the process however it ends; gives the way to let go of it */
function hold(home: string): () => void {
  const lock = new DatabaseSync(join(home, 'running'));
  try {
    lock.exec('BEGIN EXCLUSIVE');
  } catch (e) {
    lock.close();
    throw fieldsOf(e).errcode === SQLITE_BUSY ? new Told(t('busy')) : e;
  }
  return () => lock.close();
}
const SQLITE_BUSY = 5;

/** The folder to work in: not one that holds the user's whole home, whose files are more than a model should read and write, nor the CLI's own */
async function folderAt(cwd: string, home: string): Promise<Folder> {
  const folder = await Folder.at(cwd, join(home, 'trash'));
  const holds = (dir: string, path: string) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
  const own = await realpath(home);
  if (holds(folder.root, await realpath(homedir())) || holds(folder.root, own) || holds(own, folder.root)) throw new Told(t('folderTooWide', { folder: folder.root }));
  return folder;
}

const few = (files: string[]) => (files.length > 5 ? t('andMore', { files: files.slice(0, 5).join(', '), n: formatNumber(files.length - 5) }) : files.join(', '));

/** Conversations, settings and what is always allowed belong to a folder: each has a database of its own */
const databaseOf = (root: string) => `nobackend-llm-client-cli-${createHash('sha256').update(root).digest('hex').slice(0, 16)}`;

// ---- The conversation ----

class Session {
  private readonly page: Page;
  private readonly terminal: Terminal;
  private readonly events: Event[] = [];
  /** Aborts what is asked now, when the answer is stopped */
  private asking = new AbortController();
  running = false;

  constructor(page: Page, terminal: Terminal) {
    this.page = page;
    this.terminal = terminal;
  }

  private call(name: string, ...args: unknown[]): Promise<unknown> {
    return this.page.evaluate(`nbl.${name}(${args.map((a) => JSON.stringify(a)).join(', ')})`);
  }

  async open(o: Opening): Promise<void> {
    const { error, lines } = fieldsOf(await this.call('open', o));
    if (error) throw new Told(stringOf(error));
    this.terminal.note(...linesOf(lines));
  }

  private async next(): Promise<Event> {
    for (;;) {
      const e = this.events.shift();
      if (e) return e;
      this.events.push(...listOf(await this.call('next')).map(parseEvent));
    }
  }

  /** Sends a message and shows its answer; whether it came to its end */
  async send(text: string): Promise<boolean> {
    this.running = true;
    this.asking = new AbortController();
    void this.call('send', text).catch(() => undefined);
    for (;;) {
      const e = await this.next();
      switch (e.type) {
        case 'text':
          this.terminal.write(e.text);
          break;
        case 'note':
          this.terminal.note(...e.lines);
          break;
        case 'ask': {
          const { signal } = this.asking;
          const reply = signal.aborted ? null : await this.terminal.ask(e, signal);
          if (!signal.aborted) await this.call('answer', e.id, reply);
          break;
        }
        case 'fetch':
          await this.fetch();
          break;
        case 'idle':
          this.terminal.endLine();
          this.running = false;
          return e.ok;
      }
    }
  }

  /** While the fetch page is open: what it asks is asked in the terminal, and its own button pressed as the user answers */
  private async fetch(): Promise<void> {
    const { signal } = this.asking;
    while (await this.call('fetching')) {
      const q = await fetchQuestion(this.page);
      if (!q) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        continue;
      }
      const reply = q.choices.length > 1 ? await this.terminal.ask({ ...q, own: '' }, signal) : null;
      if (signal.aborted) return;
      if (!reply && !this.terminal.interactive) this.terminal.note({ text: t('noTerminal'), as: 'dim' });
      await pressFetch(this.page, q, !!reply && 'key' in reply && reply.key === 'y');
    }
  }

  async stop(): Promise<void> {
    this.asking.abort();
    await this.call('stop');
    this.terminal.note({ text: t('stopped'), as: 'dim' });
  }
}

// ---- The commands ----

async function chat(c: Command, page: Page, terminal: Terminal, folder: Folder, interrupt: Interrupt, piped: string | undefined): Promise<number> {
  const { secrets, unfit } = await folder.list();
  if (secrets.length) terminal.note({ text: t('secrets', { files: few(secrets) }), as: 'dim' });
  if (unfit.length) terminal.note({ text: t('unfit', { files: few(unfit) }), as: 'dim' });
  const session = new Session(page, terminal);
  await session.open({ database: databaseOf(folder.root), folder: folder.name, lang: getLang(), last: c.last, ...(c.model ? { model: c.model } : {}) });
  // The first Ctrl-C stops the answer; one while nothing runs, or after it, ends the CLI
  let stopping = false;
  interrupt.with = () => {
    if (!session.running || stopping) return false;
    stopping = true;
    void session.stop().catch(() => undefined);
    return true;
  };
  const answered = async (text: string) => {
    const ok = await session.send(text);
    const trash = folder.tookOut();
    if (trash) terminal.note({ text: t('deleted', { trash }), as: 'dim' });
    return ok;
  };
  const text = [c.text, piped].filter(Boolean).join('\n\n');
  if (text || piped !== undefined) return (await answered(text)) ? 0 : 1;
  terminal.note({ text: t('promptHint'), as: 'dim' });
  for (;;) {
    const message = await terminal.message();
    if (message === undefined) return 0;
    if (message.trim()) await answered(message);
    stopping = false;
  }
}

async function keys(c: Command, page: Page, terminal: Terminal): Promise<number> {
  const { error } = fieldsOf(await page.evaluate(`nbl.keys(${JSON.stringify(getLang())}, ${JSON.stringify(c.text)})`));
  if (error) throw new Told(stringOf(error));
  terminal.note({ text: t('keysOpen') });
  let names: string[] = [];
  for (let open = true; open; ) {
    names = await page.evaluate('nbl.keysSet()').then(stringsOf, () => names);
    open = await Promise.race([page.closed.then(() => false), new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 500))]);
  }
  terminal.note({ text: names.length ? t('keysSet', { names: names.join(', ') }) : t('keysNone') });
  return 0;
}

async function models(page: Page, terminal: Terminal): Promise<number> {
  const r = fieldsOf(await page.evaluate(`nbl.models(${JSON.stringify({ database: databaseOf(''), lang: getLang() })})`));
  if (r.error) throw new Told(stringOf(r.error));
  terminal.write(stringsOf(r.models).map((m) => `${m}\n`).join(''));
  return 0;
}

/** Lists what is always allowed in the folder; in a terminal, takes back what the user picks */
async function allowed(page: Page, terminal: Terminal, folder: Folder): Promise<number> {
  let names = stringsOf(await page.evaluate(`nbl.allowed(${JSON.stringify({ database: databaseOf(folder.root), lang: getLang() })})`));
  if (!terminal.interactive) terminal.write(names.map((n) => `${n}\n`).join(''));
  while (names.length && terminal.interactive) {
    const choices = [...names.map((label, i) => ({ key: String(i + 1), label })), { key: 'n', label: t('keepAllowed') }];
    const r = await terminal.ask({ lines: [{ text: t('allowed'), as: 'strong' }], choices, own: '' }, new AbortController().signal);
    const name = r && 'key' in r ? names[Number(r.key) - 1] : undefined;
    if (name === undefined) return 0;
    names = stringsOf(await page.evaluate(`nbl.takeBack(${JSON.stringify(name)})`));
  }
  if (!names.length) terminal.note({ text: t('allowedNone') });
  return 0;
}

/** What a Ctrl-C does now: false when it is to end the CLI */
interface Interrupt {
  with: () => boolean;
}

/** What is piped in, to its end; waiting: told when that takes long, as with a pipe nobody closes */
async function readAll(stdin: Streams['stdin'], waiting: () => void): Promise<string> {
  const long = setTimeout(waiting, 3000);
  stdin.setEncoding('utf8');
  let text = '';
  for await (const c of stdin) text += String(c);
  clearTimeout(long);
  return text.trim();
}

/** Runs one command line; its exit status */
export async function run(args: string[], w: World): Promise<number> {
  // A locale is ja_JP.UTF-8 where a browser's language is ja-JP
  setLang(detectLang([(w.env.LC_ALL || w.env.LC_MESSAGES || w.env.LANG || 'en').replace(/[_.].*/, '')]));
  const interrupt: Interrupt = { with: () => false };
  let browser: Browser | undefined;
  /** The exit status, once the user or a closed pipe ended it before its end */
  let ended: number | undefined;
  const end = (status: number) => {
    ended ??= status;
    terminal.close();
    void browser?.close();
  };
  const terminal = new Terminal(w, () => {
    if (!interrupt.with()) end(130);
  });
  // Nobody reads on (nbl … | head): the status of a program such a pipe ends
  for (const out of [w.stdout, w.stderr]) out.on('error', () => end(141));
  let letGo: (() => void) | undefined;
  let folder: Folder | undefined;
  try {
    const c = parseArgs(args);
    if (c.what === 'help') {
      terminal.write(`${t('usage')}\n`);
      return 0;
    }
    const executable = findBrowser(w.env);
    const site = siteOf(w.web);
    if (!site) throw new Told(t('notBuilt'));
    if (!executable) throw new Told(t('noBrowser'));
    const home = homeOf(w.env);
    await mkdir(home, { recursive: true, mode: 0o700 });
    if (c.what === 'chat' || c.what === 'allowed') {
      folder = await folderAt(w.cwd, home);
      // Before the browser starts: a folder it cannot take is told at once
      await folder.list();
    }
    const piped = c.what === 'chat' && !w.stdin.isTTY ? await readAll(w.stdin, () => terminal.note({ text: t('waitingInput'), as: 'dim' })) : undefined;
    letGo = hold(home);
    browser = await Browser.start(executable, join(home, 'browser'), { window: c.what === 'keys', lang: getLang() });
    if (ended !== undefined) return ended;
    let page: Page | undefined;
    await browser.serve(async (r, frame) => {
      if (r.url.origin !== APP || !r.url.pathname.startsWith('/__files/')) return r.method === 'GET' ? site(r.url) : { status: 404 };
      // The folder is the page's own: no frame in it (the vault, the fetch page, the sandbox where a model's code runs) reaches it
      return folder && frame === page?.frame && r.headers['x-nbl-native'] === '1' ? folder.answer(r) : { status: 403 };
    });
    // A model server on this device, which the browser asks about otherwise
    await browser.send('Browser.grantPermissions', { origin: APP, permissions: ['loopbackNetwork'] }).catch(() => undefined);
    page = await browser.open(c.what === 'keys' ? { width: 560, height: 720 } : undefined);
    await page.load(`${APP}/`);
    await page.evaluate('new Promise((resolve) => { const look = () => (window.nbl ? resolve() : setTimeout(look, 20)); look(); })');
    if (c.what === 'keys') return await keys(c, page, terminal);
    if (c.what === 'models') return await models(page, terminal);
    if (!folder) return 1;
    const status = await (c.what === 'allowed' ? allowed(page, terminal, folder) : chat(c, page, terminal, folder, interrupt, piped));
    return ended ?? status;
  } catch (e) {
    if (ended !== undefined) return ended;
    if (e instanceof TooManyFiles) terminal.note({ text: t('tooManyFiles', { max: formatNumber(MAX_FILES) }), as: 'error' });
    else terminal.note({ text: e instanceof Told ? e.message : t('failed', { message: e instanceof BrowserGone ? e.message : messageOf(e) }), as: 'error' });
    return 1;
  } finally {
    terminal.close();
    folder?.close();
    await browser?.close();
    letGo?.();
  }
}
