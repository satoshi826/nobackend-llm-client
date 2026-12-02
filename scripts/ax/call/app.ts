// A session of ax:call as it is kept (tmp/ax/sessions/<name>.json), and running it in the app: server.ts, started on
// first use and reused while it runs (it stops after a while without a call; a change to server.ts starts a new one).
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AxState, Step, Turn } from './session.ts';

export const ROOT = resolve(import.meta.dirname, '../../..');
const TMP = join(ROOT, 'tmp/ax');
export const APP_FILE = join(TMP, 'app.json');
export const LOCK_FILE = join(TMP, 'app.lock');
const LOG_FILE = join(TMP, 'app.log');
const SERVER = join(import.meta.dirname, 'server.ts');

/** A call as the tester gave it: with its note on what the call rests on */
export interface SessionStep extends Step {
  note?: string;
}

export interface Session {
  scene: string;
  /** The scenario it was started from (scripts/ax/scenarios.ts) */
  scenario?: string;
  /** The user's message of each turn, the first in place of the scene's [REQUEST] (none: [REQUEST] stays) */
  requests: string[];
  /** The tools whose approval card or fetch the user declines */
  decline: string[];
  /** The tools of whose written files the user saves none */
  noSave: string[];
  /** The file tools the app offers: list_files, search_files, move_file, delete_file and append_file in place of the shell (bash), else the shell */
  variant?: 'classic';
  /** The turns so far: their calls, and the answer that ended each */
  turns: { steps: SessionStep[]; answer?: string }[];
  /** What each call printed when it was made */
  printed: string[];
}

const sessionFile = (name: string) => join(TMP, 'sessions', `${name}.json`);
export const loadSession = (name: string): Session | undefined => (existsSync(sessionFile(name)) ? JSON.parse(readFileSync(sessionFile(name), 'utf8')) : undefined);
export function saveSession(name: string, s: Session) {
  mkdirSync(join(TMP, 'sessions'), { recursive: true });
  writeFileSync(sessionFile(name), JSON.stringify(s, null, 2));
}

/** The turns to run: each with its request, its calls (without the tester's notes) and its answer */
export const turnsOf = (s: Session): Turn[] =>
  s.turns.map((t, i) => ({ ...(s.requests[i] !== undefined ? { request: s.requests[i] } : {}), steps: t.steps.map(({ note: _n, ...step }) => step), ...(t.answer !== undefined ? { answer: t.answer } : {}) }));

/** The running app, as server.ts writes it */
export interface AppInfo {
  url: string;
  pid: number;
  /** server.ts's modification time when it started */
  stamp: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (url: string) => fetch(`${url}/ping`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);

/** The running app's address, starting it when none runs (one starts it while others wait) */
async function app(): Promise<string> {
  mkdirSync(TMP, { recursive: true });
  const stamp = statSync(SERVER).mtimeMs;
  let exited: number | null | undefined;
  for (const end = Date.now() + 90_000; Date.now() < end; await sleep(150)) {
    const info: AppInfo | undefined = existsSync(APP_FILE) ? JSON.parse(readFileSync(APP_FILE, 'utf8')) : undefined;
    if (info?.stamp === stamp && (await alive(info.url))) return info.url;
    if (info) {
      // An older one, or one that is gone
      try {
        process.kill(info.pid);
      } catch {
        // gone already
      }
      rmSync(APP_FILE, { force: true });
    }
    if (exited !== undefined) throw new Error(`The app stopped as it started (exit code ${exited}): see ${LOG_FILE}.`);
    if (existsSync(LOCK_FILE) && Date.now() - statSync(LOCK_FILE).mtimeMs > 90_000) rmSync(LOCK_FILE, { force: true });
    try {
      closeSync(openSync(LOCK_FILE, 'wx'));
    } catch {
      continue; // another call is starting it
    }
    const log = openSync(LOG_FILE, 'w');
    const child = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', SERVER], { cwd: ROOT, detached: true, stdio: ['ignore', log, log] });
    child.on('exit', (code) => {
      exited = code;
      rmSync(LOCK_FILE, { force: true });
    });
    child.unref();
  }
  throw new Error(`The app did not start in 90 seconds: see ${LOG_FILE}.`);
}

/** Run a session's turns in the app: what each call printed, and what the session left */
export async function runInApp(s: Session): Promise<{ printed: string[]; state: AxState }> {
  const res = await fetch(`${await app()}/run`, { method: 'POST', body: JSON.stringify({ scene: s.scene, turns: turnsOf(s), variant: s.variant }) });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}
