// A session of ax:call as it is kept (tmp/ax/sessions/<name>.json), and running it in the app: server.ts, started on
// first use and reused while it runs (it stops after a while without a call; a change to server.ts starts a new one).
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fieldsOf, isRecord, isStrings } from '../../../src/lib/parse.ts';
import type { AxState, CallRecord, FileState, Step, Turn } from './session.ts';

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
  /** The turns so far: their calls, and the answer that ended each */
  turns: { steps: SessionStep[]; answer?: string }[];
  /** What each call printed when it was made */
  printed: string[];
}

// ---- What crosses from a file or from server.ts: checked, not copied, so a session is saved again as it was read ----

const isString = (v: unknown) => typeof v === 'string';
const isNumber = (v: unknown) => typeof v === 'number';
/** v is absent or passes `is` */
const maybe = (v: unknown, is: (x: unknown) => boolean) => v === undefined || is(v);
const all = (v: unknown, is: (x: unknown) => boolean) => Array.isArray(v) && v.every(is);

const isStep = (v: unknown): v is SessionStep =>
  isRecord(v) && isString(v.name) && maybe(v.decline, (x) => typeof x === 'boolean') && maybe(v.note, isString);
const isTurn = (v: unknown): v is Turn => isRecord(v) && all(v.steps, isStep) && maybe(v.request, isString) && maybe(v.answer, isString);
const isSession = (v: unknown): v is Session =>
  isRecord(v) &&
  isString(v.scene) &&
  maybe(v.scenario, isString) &&
  isStrings(v.requests) &&
  isStrings(v.decline) &&
  all(v.turns, (t) => isRecord(t) && all(t.steps, isStep) && maybe(t.answer, isString)) &&
  isStrings(v.printed);
const isFiles = (v: unknown) => isRecord(v) && Object.values(v).every((f): f is FileState => isRecord(f) && isString(f.mime) && isNumber(f.bytes) && maybe(f.text, isString));
const isCall = (v: unknown): v is CallRecord =>
  isRecord(v) && isString(v.name) && maybe(v.result, (r) => isRecord(r) && isString(r.content) && typeof r.isError === 'boolean') && isStrings(v.asked);
const isState = (v: unknown): v is AxState =>
  isRecord(v) &&
  isFiles(v.before) &&
  all(v.turns, (t) => isRecord(t) && all(t.calls, isCall) && isFiles(t.files) && isStrings(t.folders) && maybe(t.answer, isString)) &&
  isStrings(v.offered) &&
  maybe(v.workDir, isString) &&
  isRecord(v.tokens) &&
  isNumber(v.tokens.requests) &&
  isNumber(v.tokens.sent);

/** The running app as APP_FILE has it; none when the file holds something else */
export const parseAppInfo = (raw: unknown): AppInfo | undefined => (isRecord(raw) && isString(raw.url) && isNumber(raw.pid) && isNumber(raw.stamp) ? { url: raw.url, pid: raw.pid, stamp: raw.stamp } : undefined);

/** What runInApp asks server.ts to run */
export function parseRun(raw: unknown): { scene: string; turns: Turn[] } {
  const { scene, turns } = fieldsOf(raw);
  if (!isString(scene) || !Array.isArray(turns) || !turns.every(isTurn)) throw new Error('A run is {scene, turns}');
  return { scene, turns };
}

const isImages = (v: unknown): v is string[][] => Array.isArray(v) && v.every((x) => isStrings(x));

/** What server.ts gives back for a run */
function parseRunResult(raw: unknown): { printed: string[]; images: string[][]; state: AxState } {
  if (!isRecord(raw) || !isStrings(raw.printed) || !isImages(raw.images) || !isState(raw.state)) throw new Error('The app gave back something other than {printed, images, state}');
  return { printed: raw.printed, images: raw.images, state: raw.state };
}

const sessionFile = (name: string) => join(TMP, 'sessions', `${name}.json`);
export function loadSession(name: string): Session | undefined {
  if (!existsSync(sessionFile(name))) return undefined;
  const s: unknown = JSON.parse(readFileSync(sessionFile(name), 'utf8'));
  if (!isSession(s)) throw new Error(`${sessionFile(name)} is not a session: start another`);
  return s;
}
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
    const info = existsSync(APP_FILE) ? parseAppInfo(JSON.parse(readFileSync(APP_FILE, 'utf8'))) : undefined;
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
export async function runInApp(name: string, s: Session): Promise<{ printed: string[]; state: AxState }> {
  const res = await fetch(`${await app()}/run`, { method: 'POST', body: JSON.stringify({ scene: s.scene, turns: turnsOf(s) }) });
  if (!res.ok) throw new Error(await res.text());
  const { printed, images, state } = parseRunResult(await res.json());
  return { printed: printed.map((text, i) => withImageFiles(text, images[i] ?? [], join(TMP, 'images', name, `call-${i + 1}`))), state };
}

/**
 * A call's result with each image the model is shown with it written to a file, which the tester looks at as the model
 * would: its line names the file in place of the data
 */
export function withImageFiles(text: string, images: string[], base: string): string {
  let k = 0;
  return text.replace(/\[image_url: data:[^\]]*\]/g, (line) => {
    const m = /^data:image\/(\w+);base64,(.*)$/.exec(images[k++] ?? '');
    if (!m?.[1] || m[2] === undefined) return line;
    const file = `${base}-${k}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, Buffer.from(m[2], 'base64'));
    return `[image: shown to the model here; the tester looks at it with its Read tool: ${file}]`;
  });
}
