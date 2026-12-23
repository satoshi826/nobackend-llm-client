// Grades an ax:call session against its scenario (scripts/ax/README.md).
//
//   npm run ax:check -- --session <name> [--scenario <id>] [--record <model>]
//
// Runs the session again in the app, judges what it left with the scenario's check, and prints pass or fail with each
// criterion, the calls against the shortest, each refusal and whether the next call recovered, and the tokens sent.
// With --record, adds the run to scripts/ax/results/<date>-<commit>.md (one row per scenario and model, the tester's
// notes under it), next to the last results file's rows for the same scenario and model.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { loadSession, ROOT, runInApp, type Session } from './call/app.ts';
import { runOf, SCENARIOS } from './scenarios.ts';

const RESULTS = join(ROOT, 'scripts/ax/results');

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}
const a = process.argv.slice(2);
const value = (flag: string) => {
  const i = a.indexOf(flag);
  return i >= 0 ? (a[i + 1] ?? fail(`${flag} needs a value.`)) : undefined;
};
const name = value('--session') ?? fail('Give --session <name>.');
const session: Session = loadSession(name) ?? fail(`No session ${name}.`);
const id = value('--scenario') ?? session.scenario ?? fail('Give --scenario <id>: the session was not started from one.');
const scenario = SCENARIOS.find((s) => s.id === id) ?? fail(`No scenario ${id}.`);
const model = value('--record');

const { printed, state } = await runInApp(name, session);
const run = runOf(state);
const criteria = Object.entries(scenario.check(run));
const pass = criteria.every(([, met]) => met);
const notes = session.turns.flatMap((t) => t.steps).map((s) => s.note);

/** Each refused call, and what came next: the next call worked, failed too, or the model answered */
const firstLine = (content: string) => (content.split('\n')[0] ?? '').slice(0, 140);
const refusals = run.calls.flatMap((c, i) => {
  if (!c.result?.isError) return [];
  const next = run.calls[i + 1];
  const same = next && next.name === c.name && JSON.stringify(next.arguments) === JSON.stringify(c.arguments);
  const recovered = next ? !same && !next.result?.isError : true;
  const then = next ? `call ${i + 2} ${next.name} ${same ? 'repeated it' : next.result?.isError ? 'was refused too' : 'worked'}` : 'it answered the user';
  return [{ line: `call ${i + 1} ${c.name}: ${firstLine(c.result.content)} → ${then}`, recovered }];
});
const drift = session.printed.flatMap((p, i) => (p === printed[i] ? [] : [i + 1]));
/** The commands a bash line named that the shell has not, or did not take (its words for each), by name */
const missing = run.calls.flatMap((c) =>
  c.name !== 'bash' || !c.result
    ? []
    : [...c.result.content.matchAll(/^(?:\S+: line \d+: )?(?:([^:\s]+): (?:not in this shell|command not found)|(?:([^:\s]+): )?not supported in this shell: ([^\n]+))/gm)].map((m) => m[1] ?? (m[2] ? `${m[2]} (${m[3]})` : m[3]))
);

const report = [
  `${scenario.id} ${scenario.title} (session ${name}): ${pass ? 'PASS' : 'FAIL'}`,
  ...criteria.map(([c, met]) => `  ${met ? 'ok  ' : 'FAIL'} ${c}`),
  `Calls: ${run.calls.length} (shortest ${scenario.shortest})`,
  `Refusals: ${refusals.length ? `${refusals.length}, ${refusals.filter((r) => r.recovered).length} recovered` : 'none'}`,
  ...refusals.map((r) => `  ${r.line}`),
  `Tokens sent (estimated): ${state.tokens.sent} in ${state.tokens.requests} requests`,
  ...(drift.length ? [`Calls ${drift.join(', ')} gave another result now than the tester read.`] : []),
  ...(missing.length ? [`Not in the shell: ${missing.join(', ')}`] : []),
  `Answer: ${run.answer ? run.answer.replace(/\s+/g, ' ').slice(0, 400) : '(none)'}`
];
console.log(report.join('\n'));

if (model) record(model);

/** Adds the run to today's results file for this commit, made with the last file's name when new */
function record(model: string) {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
  const commit = git('rev-parse', '--short', 'HEAD');
  const day = new Date().toLocaleDateString('sv');
  const file = `${day}-${commit}.md`;
  mkdirSync(RESULTS, { recursive: true });
  // A name tells the day only: the last is the one that came into the history last, or was written since
  const added = new Map(git('log', '--reverse', '--diff-filter=A', '--no-renames', '--format=%ct', '--name-only', '--', RESULTS).split(/\n(?=\d+\n)/).flatMap((c) => {
    const [time, ...files] = c.split('\n').filter(Boolean);
    return files.map((f) => [basename(f), Number(time) * 1000] as const);
  }));
  const timeOf = (f: string) => added.get(f) ?? statSync(join(RESULTS, f)).mtimeMs;
  const last = readdirSync(RESULTS)
    .filter((f) => /^\d{4}-\d{2}-\d{2}-\w+\.md$/.test(f) && f !== file)
    .sort((x, y) => timeOf(x) - timeOf(y) || (x < y ? -1 : 1))
    .at(-1);
  const path = join(RESULTS, file);
  const dirty = git('status', '--porcelain', '--', '.', ':(exclude)scripts/ax/results') !== '';
  const doc = existsSync(path)
    ? readFileSync(path, 'utf8')
    : [
        `# AX run: ${day}, commit ${commit}${dirty ? ' with uncommitted changes' : ''}`,
        `Rows are added by \`npm run ax:check -- --record <model>\`. Last run: ${last ? `[${last}](${last}); what models were sent since: \`git diff ${last.slice(11, -3)} -- scripts/ax/view\`` : 'none'}.`,
        '| Scenario | Model | Session | Pass | Calls / shortest | Refusals (recovered) | Tokens sent | Last run |\n| --- | --- | --- | --- | --- | --- | --- | --- |',
        '## Notes\n'
      ].join('\n\n');
  const lastRows = last ? rows(readFileSync(join(RESULTS, last), 'utf8')).filter((r) => r[0] === scenario.id && r[1] === model) : [];
  const lastRun = lastRows.length ? `${lastRows.filter((r) => r[3] === 'pass').length}/${lastRows.length} pass, calls ${lastRows.map((r) => r[4]?.split(' ')[0]).join(', ')}` : '–';
  const row = `| ${scenario.id} | ${model} | ${name} | ${pass ? 'pass' : 'fail'} | ${run.calls.length} / ${scenario.shortest} | ${refusals.length} (${refusals.filter((r) => r.recovered).length}) | ${state.tokens.sent} | ${lastRun} |`;
  const lines = doc.split('\n');
  lines.splice(lines.findLastIndex((l) => l.startsWith('|')) + 1, 0, row);
  const cell = (s: string) => s.replace(/\s+/g, ' ').trim();
  const section = [
    `### ${scenario.id} × ${model} (${name}): ${pass ? 'pass' : 'fail'}`,
    '',
    ...criteria.filter(([, met]) => !met).map(([c]) => `- Not met: ${c}`),
    ...run.calls.map((c, i) => `- ${i + 1}. ${c.name}${c.result?.isError ? ' (refused)' : ''}${notes[i] ? `: ${cell(notes[i])}` : ''}`),
    ...(missing.length ? [`- Not in the shell: ${missing.join(', ')}`] : []),
    `- Answer: ${run.answer ? cell(run.answer).slice(0, 300) : '(none)'}`,
    ''
  ];
  writeFileSync(path, `${lines.join('\n').trimEnd()}\n\n${section.join('\n')}`);
  console.log(`Recorded in scripts/ax/results/${file}.`);
}

/** A results file's table rows, as cells */
function rows(doc: string): string[][] {
  return doc
    .split('\n')
    .filter((l) => l.startsWith('| ') && !l.startsWith('| Scenario') && !l.startsWith('| ---'))
    .map((l) => l.slice(2, -2).split(' | '));
}
