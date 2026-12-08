// An AX tester's calls, run by the app with no browser window, key or network (scripts/ax/README.md).
//
//   npm run ax:call -- --session <name> --scenario <id> [--variant classic]
//       starts a session of a scenario (scripts/ax/scenarios.ts): its scene, requests, and what the user turns down;
//       with --variant classic, the app offers list_files, search_files, move_file, delete_file and append_file in place of the
//       shell (the tester reads the scene in scripts/ax/view/classic/)
//   npm run ax:call -- --session <name> --scene <scene> [--request "<text>"] [--decline <tools>] [--no-save <tools>]
//       starts a session with no scenario: a scene, the user's request in place of [REQUEST], and the tools whose
//       approval card or fetch the user declines, or of whose files (run_javascript) the user saves none (comma-separated)
//   npm run ax:call -- --session <name> '{"note": "…", "name": "<tool>", "arguments": {…}}'
//       the session's next call, with the tester's note on what it rests on; with --decline or --no-save, the user
//       turns this one down. In place of the JSON, - reads it from stdin (a heredoc needs no quoting of the code in it)
//   npm run ax:call -- --session <name> --answer "<text>"   (or --answer - for stdin)
//       the tester's answer to the user, which ends the turn: the user's next message is printed, if the scenario has one
//
// A call prints what the model gets back (and what the app asked the user, and any change in the tools sent from then
// on). A session is kept in tmp/ax/sessions/<name>.json; each call sets the scene up again and makes every call of the
// session, turn by turn, in the app (app.ts), so files, pages and scripts run as in the app. When an earlier call now
// gives another result than it gave, that is printed too.
import { readFileSync } from 'node:fs';
import { loadSession, runInApp, saveSession, type Session, type SessionStep } from './app.ts';
import { SCENARIOS } from '../scenarios.ts';

const SCENES = ['no-folder', 'working-folder', 'skill-loaded', 'attachment', 'images', 'images-text-only', 'made-image', 'weekly-notes', 'all-tools', 'network-off'];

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
  const answer = value('--answer');
  const variant = value('--variant');
  if (variant !== undefined && variant !== 'classic') fail('--variant takes classic.');
  const o = { session, scenario: value('--scenario'), variant: variant as 'classic' | undefined, scene: value('--scene'), request: value('--request'), decline: flag('--decline'), noSave: flag('--no-save') };
  const stdin = (v: string) => (v === '-' ? readFileSync(0, 'utf8') : v);
  if (answer !== undefined) return { ...o, answer: stdin(answer).trim(), call: undefined };
  if (a.length > 1) fail('Give one call, as JSON in one argument: {"note": "…", "name": "<tool>", "arguments": {…}}.');
  if (!a.length) return { ...o, answer: undefined, call: undefined };
  let call: { name?: unknown; arguments?: unknown; note?: unknown };
  try {
    call = JSON.parse(stdin(a[0]));
  } catch {
    fail('The call is not JSON: give {"note": "…", "name": "<tool>", "arguments": {…}}.');
  }
  if (typeof call?.name !== 'string' || !call.name) fail('The call has no "name": give {"note": "…", "name": "<tool>", "arguments": {…}}.');
  return { ...o, answer: undefined, call: { name: call.name, arguments: call.arguments ?? {}, ...(typeof call.note === 'string' ? { note: call.note } : {}) } };
}

const o = args();
const list = (f: false | true | string[]) => (Array.isArray(f) ? f : []);
const had = loadSession(o.session);

if (!had) {
  if (o.call || o.answer !== undefined) fail(`No session ${o.session} yet: start it with --scenario or --scene.`);
  let s: Session;
  if (o.scenario) {
    const sc = SCENARIOS.find((x) => x.id === o.scenario) ?? fail(`No scenario ${o.scenario}: ${SCENARIOS.map((x) => x.id).join(', ')}.`);
    s = { scene: sc.scene, scenario: sc.id, requests: sc.requests, decline: sc.decline ?? [], noSave: sc.noSave ?? [], turns: [{ steps: [] }], printed: [], ...(o.variant ? { variant: o.variant } : {}) };
  } else {
    if (!o.scene || !SCENES.includes(o.scene)) fail(`Start the session with --scenario <id>, or --scene (${SCENES.join(', ')}).`);
    s = { scene: o.scene, requests: o.request !== undefined ? [o.request] : [], decline: list(o.decline), noSave: list(o.noSave), turns: [{ steps: [] }], printed: [], ...(o.variant ? { variant: o.variant } : {}) };
  }
  saveSession(o.session, s);
  console.log(`Session ${o.session} is ready in the scene ${s.scene}${s.scenario ? ` (scenario ${s.scenario})` : ''}${s.variant ? `, with ${s.variant}` : ''}.`);
} else if (o.scenario || o.scene || o.request !== undefined || o.variant) {
  fail(`The session ${o.session} has started already (${had.scenario ?? had.scene}): leave --scenario, --scene and --request out, or start another session.`);
} else {
  const turn = had.turns.at(-1)!;
  if (turn.answer !== undefined) fail('The conversation has ended: the user said nothing more.');
  if (o.answer !== undefined) {
    turn.answer = o.answer;
    const next = had.requests[had.turns.length];
    if (next !== undefined) had.turns.push({ steps: [] });
    saveSession(o.session, had);
    console.log(next !== undefined ? `[app] The user's next message:\n${next}` : '[app] The conversation ends here.');
  } else if (!o.call) {
    fail('Give the call, as JSON: {"note": "…", "name": "<tool>", "arguments": {…}}; or --answer.');
  } else {
    // A flag on a call holds for it (a list: when the call is of one of them); the session's lists hold for every call
    const holds = (f: false | true | string[], session: string[]) => f === true || (Array.isArray(f) ? f : session).includes(o.call!.name);
    const step: SessionStep = { ...o.call, ...(holds(o.decline, had.decline) ? { decline: true } : {}), ...(holds(o.noSave, had.noSave) ? { noSave: true } : {}) };
    turn.steps.push(step);
    const { printed } = await runInApp(had);
    // An earlier call that gives another result now (a script that prints the time, say) is shown again
    const drifted = had.printed.flatMap((p, i) => (p === printed[i] ? [] : [`[ax:call] Call ${i + 1} gave another result this time than it gave before:\n${printed[i]}`]));
    console.log([...drifted, printed.at(-1)].join('\n\n'));
    saveSession(o.session, { ...had, printed });
  }
}
