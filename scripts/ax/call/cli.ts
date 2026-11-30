// An AX tester's calls, run by the app with no browser window, key or network (scripts/ax/README.md, stage 1.5).
//
//   npm run ax:call -- --session <name> --scene <scene> [--request "<text>"] [--decline <tools>] [--no-save <tools>]
//       starts a session: its scene, the user's request in place of [REQUEST], and the tools whose approval card or
//       fetch the user declines, or of whose files (run_javascript) the user saves none (comma-separated)
//   npm run ax:call -- --session <name> '{"name": "<tool>", "arguments": {…}}'
//       the session's next call; with --decline or --no-save, the user turns this one down. In place of the JSON, -
//       reads it from stdin (a heredoc needs no quoting of the code inside it)
//
// A call prints what the model gets back (and what the app asked the user, and any change in the tools sent from then
// on). A session is kept in tmp/ax/sessions/<name>.json; each call sets the scene up again and makes every call of the
// session in one reply, in a headless Chromium on the dev server (harness.html), so files, pages and scripts run as in
// the app. When an earlier call now gives another result than it gave, that is printed too.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const ROOT = resolve(import.meta.dirname, '../../..');
const SESSIONS = join(ROOT, 'tmp/ax/sessions');
const SCENES = ['no-folder', 'working-folder', 'skill-loaded', 'attachment', 'all-tools'];

interface Step {
  name: string;
  arguments: unknown;
  decline?: boolean;
  noSave?: boolean;
}
interface Session {
  scene: string;
  request?: string;
  /** The tools whose approval card or fetch the user declines */
  decline: string[];
  /** The tools of whose written files the user saves none */
  noSave: string[];
  steps: Step[];
  /** What each call printed when it was made */
  printed: string[];
}

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

function args() {
  const a = process.argv.slice(2);
  const value = (flag: string) => {
    const i = a.indexOf(flag);
    if (i < 0) return undefined;
    const v = a[i + 1];
    if (v === undefined || v.startsWith('--')) fail(`${flag} needs a value.`);
    a.splice(i, 2);
    return v;
  };
  /** A flag, with the tools it names when a list follows */
  const flag = (f: string): false | true | string[] => {
    const i = a.indexOf(f);
    if (i < 0) return false;
    const next = a[i + 1];
    const list = next !== undefined && next !== '-' && !next.startsWith('--') && !next.trimStart().startsWith('{') ? next.split(',').filter(Boolean) : undefined;
    a.splice(i, list ? 2 : 1);
    return list ?? true;
  };
  const session = value('--session');
  if (!session || !/^[\w-]+$/.test(session)) fail('Give --session <name> (letters, digits, - and _).');
  const o = { session, scene: value('--scene'), request: value('--request'), decline: flag('--decline'), noSave: flag('--no-save') };
  if (a.length > 1) fail('Give one call, as JSON in one argument: {"name": "<tool>", "arguments": {…}}.');
  if (!a.length) return { ...o, call: undefined };
  let call: { name?: unknown; arguments?: unknown };
  try {
    call = JSON.parse(a[0] === '-' ? readFileSync(0, 'utf8') : a[0]);
  } catch {
    fail('The call is not JSON: give {"name": "<tool>", "arguments": {…}}.');
  }
  if (typeof call?.name !== 'string' || !call.name) fail('The call has no "name": give {"name": "<tool>", "arguments": {…}}.');
  return { ...o, call: { name: call.name, arguments: call.arguments ?? {} } };
}

/** Run the steps in the scene in a headless browser on the dev server; each call's result as the tester reads it */
async function run(s: Session, steps: Step[]): Promise<string[]> {
  const server = await createServer({ root: ROOT, logLevel: 'error', server: { port: 0, host: '127.0.0.1' }, optimizeDeps: { entries: ['scripts/ax/call/harness.html'] } });
  await server.listen();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const url = `${server.resolvedUrls!.local[0]}scripts/ax/call/harness.html`;
    // The dev server may reload the page once, when it first prepares the dependencies
    for (let tries = 0; ; tries++) {
      await page.goto(url);
      try {
        await page.waitForFunction(() => !!window.axRun, null, { timeout: 30_000 });
        return await page.evaluate(([scene, st, request]) => window.axRun!(scene, st, request), [s.scene, steps, s.request] as const);
      } catch (e) {
        if (tries >= 2) throw new Error(`${String(e)}${errors.length ? `\n${errors.join('\n')}` : ''}`);
      }
    }
  } finally {
    await browser.close();
    await server.close();
  }
}

const o = args();
const file = join(SESSIONS, `${o.session}.json`);
const had: Session | undefined = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
if (had && ((o.scene && o.scene !== had.scene) || (o.request !== undefined && o.request !== had.request)))
  fail(`The session ${o.session} has its scene and request already (${had.scene}): leave --scene and --request out, or start another session.`);
if (!had && !o.scene) fail(`No session ${o.session} yet: start it with --scene (${SCENES.join(', ')}).`);
if (o.scene && !SCENES.includes(o.scene)) fail(`No scene ${o.scene}: ${SCENES.join(', ')}.`);
const list = (f: false | true | string[]) => (Array.isArray(f) ? f : []);
const s: Session = had ?? { scene: o.scene!, ...(o.request !== undefined ? { request: o.request } : {}), decline: list(o.decline), noSave: list(o.noSave), steps: [], printed: [] };
mkdirSync(SESSIONS, { recursive: true });
if (!o.call) {
  if (had) fail('Give the call, as JSON: {"name": "<tool>", "arguments": {…}}.');
  writeFileSync(file, JSON.stringify(s, null, 2));
  console.log(`Session ${o.session} is ready in the scene ${s.scene}.`);
} else {
  // A flag on a call holds for it (a list: when the call is of one of them); the session's lists hold for every call
  const holds = (f: false | true | string[], session: string[]) => f === true || (Array.isArray(f) ? f : session).includes(o.call!.name);
  const step: Step = { ...o.call, ...(holds(o.decline, s.decline) ? { decline: true } : {}), ...(holds(o.noSave, s.noSave) ? { noSave: true } : {}) };
  const steps = [...s.steps, step];
  const printed = await run(s, steps);
  // An earlier call that gives another result now (a script that prints the time, say) is shown again
  const drifted = s.printed.flatMap((p, i) => (p === printed[i] ? [] : [`[ax:call] Call ${i + 1} gave another result this time than it gave before:\n${printed[i]}`]));
  console.log([...drifted, printed.at(-1)].join('\n\n'));
  writeFileSync(file, JSON.stringify({ ...s, steps, printed }, null, 2));
}
