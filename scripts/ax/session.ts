// A long file-editing conversation, turn by turn, run as the app runs it (scenes.ts reply): what each request sends,
// and how much of it starts as the request before it did (what a provider's prompt cache can serve). view.test.ts
// writes it out (view/session.md). Between turns the user adds a skill, and the model loads a deferred tool, as happens
// in use. run_javascript and search_files, which need a browser's sandbox, give fixed results
import { estimateTokens } from '../../src/lib/chat/context';
import type { MessageRecord } from '../../src/lib/db/schema';
import type { Tool } from '../../src/lib/tools/types';
import { saveSkill } from '../../src/features/skills/state';
import { refreshFiles } from '../../src/features/files/state';
import { answer, call, conversation, REPORT_SKILL, reply, salesFolder, setUpScene, userMessage, type Scene, type WireBody } from './scenes';

/** The chart page the model writes in the first turn and reads again later (about 3,000 characters) */
const CHART_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Sales by region</title>
<style>
body { font-family: system-ui, sans-serif; margin: 2rem; color: #222; }
h1 { font-size: 1.4rem; margin-bottom: 1rem; }
.chart { display: flex; align-items: flex-end; gap: 1rem; height: 240px; border-bottom: 1px solid #999; padding: 0 1rem; }
.bar { width: 64px; background: #e07a5f; position: relative; transition: height 0.3s; }
.bar span { position: absolute; top: -1.4rem; left: 0; right: 0; text-align: center; font-size: 0.8rem; }
.labels { display: flex; gap: 1rem; padding: 0.4rem 1rem; }
.labels div { width: 64px; text-align: center; font-size: 0.85rem; color: #555; }
table { margin-top: 2rem; border-collapse: collapse; }
td, th { border: 1px solid #ccc; padding: 0.3rem 0.8rem; text-align: right; }
th:first-child, td:first-child { text-align: left; }
</style>
</head>
<body>
<h1>Sales by region</h1>
<div class="chart" id="chart"></div>
<div class="labels" id="labels"></div>
<table id="table"><thead><tr><th>Region</th><th>Amount</th><th>Share</th></tr></thead><tbody></tbody></table>
<script>
async function load() {
  const res = await fetch('data/sales.csv');
  const text = await res.text();
  const rows = text.trim().split('\\n').slice(1).map((line) => line.split(','));
  const totals = {};
  for (const [, region, amount] of rows) totals[region] = (totals[region] || 0) + Number(amount);
  return totals;
}
function draw(totals) {
  const chart = document.getElementById('chart');
  const labels = document.getElementById('labels');
  const body = document.querySelector('#table tbody');
  const max = Math.max(...Object.values(totals));
  const sum = Object.values(totals).reduce((a, b) => a + b, 0);
  for (const [region, amount] of Object.entries(totals).sort((a, b) => b[1] - a[1])) {
    const bar = document.createElement('div');
    bar.className = 'bar';
    bar.style.height = Math.round((amount / max) * 220) + 'px';
    const value = document.createElement('span');
    value.textContent = amount.toLocaleString();
    bar.append(value);
    chart.append(bar);
    const label = document.createElement('div');
    label.textContent = region;
    labels.append(label);
    const tr = document.createElement('tr');
    tr.innerHTML = '<td>' + region + '</td><td>' + amount.toLocaleString() + '</td><td>' + Math.round((amount / sum) * 100) + '%</td>';
    body.append(tr);
  }
}
load().then(draw).catch((e) => {
  document.getElementById('chart').textContent = 'Could not load the data: ' + e.message;
});
</script>
</body>
</html>
`;

const README = `# Sales report

- index.html: the report's front page, linking to the notes, the regions page and the data.
- chart.html: a bar chart and a table of the sales by region, read from data/sales.csv.
- data/sales.csv: the sales, one row per week and region.
- scripts/summarize.js: totals the amount column, for one region or all (node scripts/summarize.js data/sales.csv north).
`;

/** A turn: the user's message, the model's calls in order, its answer; before: what the user does before sending it */
interface SessionTurn {
  request: string;
  calls: [name: string, args: unknown][];
  answer: string;
  before?: () => Promise<unknown>;
}

export const SESSION_TURNS: SessionTurn[] = [
  {
    request: 'Make a page that charts the sales by region.',
    calls: [
      ['read_file', { path: 'data/sales.csv' }],
      ['read_file', { path: 'index.html' }],
      ['write_file', { path: 'chart.html', content: CHART_HTML }]
    ],
    answer: 'I made chart.html: a bar chart of the sales by region, largest first, with a table of the amounts and shares under it.'
  },
  {
    request: 'Make the bars blue.',
    calls: [
      ['read_file', { path: 'chart.html' }],
      ['edit_file', { path: 'chart.html', old_string: 'background: #e07a5f;', new_string: 'background: #3d5a80;' }]
    ],
    answer: 'The bars are blue now (#3d5a80).'
  },
  {
    request: 'Which region sold the most, and how much did north sell?',
    before: () => saveSkill(REPORT_SKILL),
    calls: [
      ['run_javascript', { path: 'scripts/summarize.js', args: ['data/sales.csv', 'north'] }],
      ['search_files', { pattern: 'north' }]
    ],
    answer: 'North sold the most: 1,630 in two weeks (1,200 and 430). East sold 990 and south 850.'
  },
  {
    request: 'Delete notes.md, it is out of date.',
    calls: [
      ['load_tools', { names: ['delete_file'] }],
      ['delete_file', { path: 'notes.md' }]
    ],
    answer: 'I deleted notes.md.'
  },
  {
    request: 'Add a README that says what each file is.',
    calls: [
      ['list_files', {}],
      ['read_file', { path: 'scripts/summarize.js' }],
      ['write_file', { path: 'README.md', content: README }]
    ],
    answer: 'I wrote README.md, with a line for each file.'
  },
  {
    request: 'Does the chart page still read the data from data/sales.csv?',
    calls: [['read_file', { path: 'chart.html' }]],
    answer: 'Yes: load() fetches data/sales.csv and totals its amount column by region.'
  },
  {
    request: 'Add a link to the chart on the front page.',
    calls: [
      ['read_file', { path: 'index.html' }],
      ['edit_file', { path: 'index.html', old_string: '<a href="data/sales.csv">Data</a>', new_string: '<a href="data/sales.csv">Data</a> <a href="chart.html">Chart</a>' }]
    ],
    answer: 'The front page links to the chart now.'
  },
  {
    request: 'Thanks, that is all.',
    calls: [],
    answer: 'Glad to help.'
  }
];

/** Results of the tools that need a browser's sandbox */
const FIXED: Record<string, string> = {
  run_javascript: '1630',
  search_files: 'data/sales.csv:2: 2026-11-02,north,1200\ndata/sales.csv:4: 2026-11-16,north,430'
};
const standIn = (t: Tool): Tool => (t.name in FIXED ? { ...t, plan: undefined, execute: async () => ({ content: FIXED[t.name] }) } : t);

export const SESSION_SCENE: Scene = {
  name: 'session',
  about: '',
  conv: conversation('c-session', { workDir: 'sales-report/' }),
  async setup(conv) {
    await salesFolder(conv);
    return [];
  }
};

/** A request of the session: its turn (from 1), its step in the turn (from 1), and what it sent */
export interface SessionRequest {
  turn: number;
  step: number;
  body: WireBody;
}

/** Run the session from an empty store: every request, and the conversation at the end */
export async function runEditingSession(o: { contextLength?: number } = {}): Promise<{ requests: SessionRequest[]; history: MessageRecord[] }> {
  const { conv } = await setUpScene(SESSION_SCENE);
  let history: MessageRecord[] = [];
  const requests: SessionRequest[] = [];
  let n = 0;
  for (const [i, turn] of SESSION_TURNS.entries()) {
    await turn.before?.();
    // The list of files the app keeps follows every change, as it does on screen
    await refreshFiles();
    history = [...history, userMessage(conv, history.at(-1)?.id ?? null, turn.request)];
    const answers = [...turn.calls.map(([name, args]) => call(`call_${++n}`, name, args)), answer(turn.answer)];
    const { message } = await reply(conv, history, answers, {
      tool: standIn,
      contextLength: o.contextLength,
      onRequest: (body, step) => requests.push({ turn: i + 1, step: step + 1, body })
    });
    history = [...history, { ...message, status: 'done' }];
  }
  return { requests, history };
}

/** Tokens of what a request sends, in the order a prompt cache reads it: the tools, the system prompt, each message */
function pieces(b: WireBody): string[] {
  const [system, ...rest] = b.messages;
  return [JSON.stringify(b.tools ?? []), JSON.stringify(system), ...rest.map((m) => JSON.stringify(m))];
}

/**
 * Each request's tokens, and how many of them start as the request before it did (whole pieces: the tools, the system
 * prompt, then message by message), which a provider's prompt cache serves when that request was cached
 */
export function prefixTable(requests: SessionRequest[]): { turn: number; step: number; tokens: number; repeated: number }[] {
  let before: string[] = [];
  return requests.map(({ turn, step, body }) => {
    const now = pieces(body);
    let repeated = 0;
    for (let i = 0; i < now.length && now[i] === before[i]; i++) repeated += estimateTokens(now[i]);
    before = now;
    return { turn, step, tokens: now.reduce((k, p) => k + estimateTokens(p), 0), repeated };
  });
}
