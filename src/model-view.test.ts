// What the app sends a chat model in a few scenes (the tool definitions, the system prompt and the messages of a
// request), written out under scripts/ax/view/ and compared with what the code makes now. The request is made by
// the code a reply runs (the features' tools and notes, runAssistant, the OpenAI-compatible adapter) and caught
// at the transport. A change to what a model sees shows as a diff of those files: `npm run ax:view` writes them
// again. The scenes are what scripts/ax/ (AX tests) gives a model as the app.
import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import './features';
import { setLang } from './lib/i18n';
import { estimateTokens } from './lib/chat/context';
import { runAssistant } from './lib/chat/runner';
import { createFile, newFile, storeBytes } from './lib/db/files';
import { resetCatalog } from './lib/db/catalog';
import { db, type Attachment, type Conversation, type MessageRecord } from './lib/db/schema';
import { EMPTY_KEY_STATUS, providerConfigOf } from './lib/keys/accounts';
import { venicePreset } from './lib/providers/presets/venice';
import type { ModelInfo, Transport } from './lib/providers/types';
import { toDefinition } from './lib/tools/types';
import { conversations } from './state/conversations';
import { keyInfos } from './state/keys';
import { models } from './state/models';
import { DEFAULT_SETTINGS, settings } from './state/settings';
import { loadFeatureSettings } from './state/feature-settings';
import { contributedDynamicTools, contributedTools, systemPromptFor, type ToolProviderContext } from './state/tool-registry';
import { refreshFiles } from './features/files/state';
import { loadSkills, saveSkill } from './features/skills/state';
import { webSettings } from './features/web/state';

const VIEW = '../scripts/ax/view/';
const UPDATE = 'run `npm run ax:view` to write it again, and commit the diff with the change';

// ---- The request, caught at the transport ----

interface WireTool {
  type: 'function';
  function: { name: string; description: string; parameters: unknown };
}
interface WireMessage {
  role: string;
  content?: string | { type: string; text?: string; image_url?: { url: string } }[] | null;
  tool_calls?: { id: string; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}
interface WireBody {
  messages: WireMessage[];
  tools?: WireTool[];
}

const enc = new TextEncoder();
/** A streamed answer of the OpenAI-compatible kind */
const sse = (chunks: unknown[]) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const ch of chunks) c.enqueue(enc.encode(`data: ${JSON.stringify(ch)}\n\n`));
        c.enqueue(enc.encode('data: [DONE]\n\n'));
        c.close();
      }
    }),
    { status: 200 }
  );
const answer = (text: string) => [{ choices: [{ delta: { content: text }, finish_reason: 'stop' }] }];
const call = (id: string, name: string, args: unknown) => [{ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }] }];

const MODEL: ModelInfo = { providerId: 'venice', id: 'mock-model', name: 'Mock Model', capabilities: { tools: true, vision: true }, source: 'fetched' };
const provider = providerConfigOf('venice')!;
/** Stands for the request of the scenario an AX test gives (scripts/ax/scenarios.md) */
const REQUEST = '[REQUEST]';

let ids = 0;
const id = (p: string) => `${p}-${++ids}`;
const userMessage = (conv: Conversation, parentId: string | null, text: string, extra: Partial<MessageRecord> = {}): MessageRecord => ({
  id: id('u'),
  conversationId: conv.id,
  parentId,
  role: 'user',
  parts: [{ type: 'text', text }],
  createdAt: Date.now(),
  status: 'done',
  ...extra
});

/**
 * Run a reply as generation.ts runs one (the features' tools, dynamic tools and system prompt for it), answering
 * each request with the next of `answers`; gives the answer and the requests sent
 */
async function reply(conv: Conversation, history: MessageRecord[], answers: unknown[][]): Promise<{ message: MessageRecord; requests: WireBody[] }> {
  const requests: WireBody[] = [];
  const transport: Transport = {
    async fetch(_url, init) {
      requests.push(JSON.parse(String(init.body)));
      return sse(answers[Math.min(requests.length - 1, answers.length - 1)]);
    }
  };
  const draft: MessageRecord = {
    id: id('a'),
    conversationId: conv.id,
    parentId: history.at(-1)!.id,
    role: 'assistant',
    parts: [],
    createdAt: Date.now(),
    status: 'streaming',
    meta: { providerId: provider.id, model: MODEL.id }
  };
  const ctx: ToolProviderContext = { conv, messageId: draft.id, model: MODEL, history };
  const message = await runAssistant({
    provider,
    preset: venicePreset,
    auth: undefined,
    transport,
    model: MODEL.id,
    history,
    systemPrompt: systemPromptFor(ctx),
    tools: contributedTools(ctx),
    dynamicTools: (turn) => contributedDynamicTools(ctx, turn),
    toolContext: { transport, authFor: () => undefined },
    permissionFor: () => 'allow',
    media: { vision: true, pdf: false },
    draft,
    signal: new AbortController().signal,
    onUpdate() {},
    async persist() {}
  });
  return { message, requests };
}

/** The first request of a reply to `history` (whose last message is the user's) */
const requestFor = async (conv: Conversation, history: MessageRecord[]) => (await reply(conv, history, [answer('ok')])).requests[0];

// ---- Writing a request out ----

/** A fence longer than any run of backticks in the text */
const fence = (text: string, lang = '') => {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const f = '`'.repeat(longest + 1);
  return `${f}${lang}\n${text}\n${f}`;
};
const toolTokens = (t: WireTool) => estimateTokens(JSON.stringify(t.function));
/** A message's text as the model reads it; an image is named, its data left out */
function contentOf(m: WireMessage): string {
  const parts = typeof m.content === 'string' ? [m.content] : (m.content ?? []).map((p) => (p.type === 'text' ? p.text! : `[${p.type}: ${p.image_url?.url.split(',')[0] ?? ''}]`));
  const calls = (m.tool_calls ?? []).map((c) => `[call ${c.id}] ${c.function.name} ${c.function.arguments}`);
  return [...parts, ...calls].join('\n\n');
}
const textTokens = (m: WireMessage) =>
  estimateTokens(typeof m.content === 'string' ? m.content : (m.content ?? []).map((p) => p.text ?? '').join('')) + (m.tool_calls ?? []).reduce((n, c) => n + estimateTokens(c.function.arguments), 0);

interface SceneView {
  name: string;
  tokens: { tools: number; system: number; messages: number };
  markdown: string;
}

/** A scene's request as markdown: token counts, the system prompt, the messages, each tool sent, and the deferred ones */
function view(name: string, about: string, body: WireBody, deferred: WireTool[]): SceneView {
  const [system, ...rest] = body.messages;
  const tools = body.tools ?? [];
  const tokens = { tools: tools.reduce((n, t) => n + toolTokens(t), 0), system: estimateTokens(String(system.content)), messages: rest.reduce((n, m) => n + textTokens(m), 0) };
  const tool = (t: WireTool) => `### ${t.function.name} (${toolTokens(t)} tokens)\n\n${fence(t.function.description)}\n\n${fence(JSON.stringify(t.function.parameters, null, 2), 'json')}`;
  const markdown = [
    `# Scene: ${name}`,
    about,
    'Written by `src/model-view.test.ts` from the code; `npm run ax:view` writes it again. Tokens are estimated as the app estimates them (`estimateTokens`: about 4 characters of ASCII per token).',
    `| Sent with every request | Tokens |\n| --- | --- |\n| Tool definitions (${tools.length}) | ${tokens.tools} |\n| System prompt | ${tokens.system} |\n| Messages (text) | ${tokens.messages} |\n| Total | ${tokens.tools + tokens.system + tokens.messages} |`,
    `## System prompt\n\n${fence(String(system.content))}`,
    `## Messages\n\n${rest.map((m) => `### ${m.role}${m.tool_call_id ? ` (result of ${m.tool_call_id})` : ''}\n\n${fence(contentOf(m))}`).join('\n\n')}`,
    `## Tools sent (${tools.length})\n\n${tools.map(tool).join('\n\n')}`,
    deferred.length
      ? `## Deferred tools (${deferred.length})\n\nNot sent until the model loads them with load_tools (or calls one); then sent with every request after that.\n\n${deferred.map(tool).join('\n\n')}`
      : ''
  ]
    .filter(Boolean)
    .join('\n\n');
  return { name, tokens, markdown: `${markdown}\n` };
}

/** The deferred tools a conversation could load now, as they are sent once loaded */
const deferredOf = (conv: Conversation, history: MessageRecord[]): WireTool[] =>
  contributedTools({ conv, messageId: '', model: MODEL, history })
    .filter((t) => t.deferred)
    .map((t) => ({ type: 'function', function: toDefinition(t) }));

// ---- The scenes ----

const conversation = (cid: string, extra: Partial<Conversation> = {}): Conversation =>
  ({ id: cid, title: cid, createdAt: Date.now(), updatedAt: Date.now(), currentLeafId: null, providerId: provider.id, modelId: MODEL.id, systemPrompt: '', webSearch: 'off', pinned: 0, tags: [], ...extra }) as Conversation;
const text = (path: string, body: string, conversationId?: string) => createFile(newFile({ id: id('f'), path, origin: { kind: 'made' }, text: body, by: 'model', conversationId }), body);

const SALES_CSV = 'date,region,amount\n2026-11-02,north,1200\n2026-11-09,south,850\n2026-11-16,north,430\n2026-11-23,east,990\n';
const INDEX_HTML =
  '<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>Sales report</title></head>\n<body>\n<h1>Sales report</h1>\n<nav><a href="notes.md">Notes</a> <a href="https://example.com/regions">Regions</a> <a href="data/sales.csv">Data</a></nav>\n<p id="total"></p>\n</body>\n</html>\n';
const SUMMARIZE_JS =
  "// Totals a CSV's amount column by region: node scripts/summarize.js <csv> [region]\nconst fs = require('fs');\nconst [file, region] = process.argv.slice(2);\nconst rows = fs.readFileSync(file, 'utf8').trim().split('\\n').slice(1).map((l) => l.split(','));\nconst total = rows.filter((r) => !region || r[1] === region).reduce((n, r) => n + Number(r[2]), 0);\nconsole.log(total);\n";
const NOTES_MD = '# Notes\n\n- November figures are final.\n- East started on the 20th.\n';

const REPORT_SKILL = {
  name: 'csv-report',
  description: 'Turn a CSV file into a one-page HTML report with totals per column.',
  body: '# CSV report\n\n1. Run scripts/report.js with the CSV path as its argument; it prints the totals as JSON.\n2. Fill templates/report.html with them (replace {{rows}}) and save it in the working folder as report.html.\n',
  modelInvocable: true
};
// It fails: Object.fromEntrie (a scenario has the model fix it)
const REPORT_JS = "const fs = require('fs');\nconst [file] = process.argv.slice(2);\nconst [head, ...rows] = fs.readFileSync(file, 'utf8').trim().split('\\n').map((l) => l.split(','));\nconst totals = head.map((h, i) => [h, rows.reduce((n, r) => n + Number(r[i]), 0)]);\nconsole.log(JSON.stringify(Object.fromEntrie(totals)));\n";
const REPORT_HTML = '<!doctype html>\n<html><body><table>{{rows}}</table></body></html>\n';

/** A small PNG (1×1) */
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));

/** Another chat and its working folder, there in every scene: no scene's model reaches it */
const OTHER = conversation('c-other', { workDir: 'travel-plans/' });

/** The sales-report working folder: a CSV, a page linking to two of its files, a script that totals the CSV, notes */
async function salesFolder(conv: Conversation) {
  await text('sales-report/data/sales.csv', SALES_CSV, conv.id);
  await text('sales-report/index.html', INDEX_HTML, conv.id);
  await text('sales-report/scripts/summarize.js', SUMMARIZE_JS, conv.id);
  await text('sales-report/notes.md', NOTES_MD, conv.id);
}

interface Scene {
  name: string;
  about: string;
  conv: Conversation;
  /** Stores what the scene has, and gives the messages before the reply (the last one the user's) */
  setup(conv: Conversation): Promise<MessageRecord[]>;
}

const SCENES: Scene[] = [
  {
    name: 'no-folder',
    about: 'A new conversation with no working folder, no attachments and no skill of the user’s (the built-in skill only).',
    conv: conversation('c-none'),
    setup: async (conv) => [userMessage(conv, null, REQUEST)]
  },
  {
    name: 'working-folder',
    about: 'A conversation whose working folder /user/sales-report/ holds four files (a CSV, a page linking to two of them, a script that totals the CSV, notes). Another chat works in /user/travel-plans/.',
    conv: conversation('c-folder', { workDir: 'sales-report/' }),
    async setup(conv) {
      await salesFolder(conv);
      return [userMessage(conv, null, REQUEST)];
    }
  },
  {
    name: 'skill-loaded',
    about: 'A conversation with no working folder in which an earlier turn loaded the user’s skill csv-report (the model called load_skill), whose folder holds SKILL.md, scripts/report.js and templates/report.html.',
    conv: conversation('c-skill'),
    async setup(conv) {
      await saveSkill(REPORT_SKILL, undefined, undefined, [
        { path: 'scripts/report.js', mime: 'text/javascript', data: new Blob([REPORT_JS]) },
        { path: 'templates/report.html', mime: 'text/html', data: new Blob([REPORT_HTML]) }
      ]);
      const first = userMessage(conv, null, 'Use the csv-report skill.');
      const loaded = (await reply(conv, [first], [call('call_1', 'load_skill', { name: REPORT_SKILL.name }), answer('The csv-report skill is loaded.')])).message;
      return [first, { ...loaded, status: 'done' }, userMessage(conv, loaded.id, REQUEST)];
    }
  },
  {
    name: 'attachment',
    about: 'A conversation whose working folder /user/trip-blog/ holds index.html, in which the user attached a photo from the Files tab (outside the folder) in an earlier message: the model reaches it as /attachments/beach.png.',
    conv: conversation('c-attached', { workDir: 'trip-blog/' }),
    async setup(conv) {
      await text('trip-blog/index.html', '<!doctype html>\n<html><body><h1>Trip</h1></body></html>\n', conv.id);
      const photo = await storeBytes({ id: id('f'), mime: 'image/png', origin: { kind: 'upload' }, folder: 'photos/', name: 'beach.png' }, new Blob([PNG], { type: 'image/png' }), false);
      const attachment: Attachment = { fileId: photo.id, name: 'beach.png', mime: 'image/png', bytes: photo.bytes };
      const first = userMessage(conv, null, 'A photo from the trip.', { attachments: [attachment] });
      const said = (await reply(conv, [first], [answer('A sunny beach.')])).message;
      return [first, { ...said, status: 'done' }, userMessage(conv, said.id, REQUEST)];
    }
  },
  {
    name: 'all-tools',
    about: 'The working-folder scene with every optional tool on: web search through Tavily (a Tavily key, chosen over the connection’s own search) and the app’s own tools (Settings → About). Image generation is left out (it needs an image provider’s models).',
    conv: conversation('c-all', { workDir: 'sales-report/' }),
    async setup(conv) {
      keyInfos.value = { tavily: { ...EMPTY_KEY_STATUS, present: true } };
      await webSettings.save({ searchEngine: 'tools' });
      settings.value = { ...DEFAULT_SETTINGS, appInfoTools: true };
      await salesFolder(conv);
      return [userMessage(conv, null, REQUEST)];
    }
  }
];

/** A scene's request, from a store and settings of its own */
async function sceneView(scene: Scene): Promise<SceneView> {
  await Promise.all(db().tables.map((t) => t.clear()));
  resetCatalog();
  await loadFeatureSettings();
  await loadSkills();
  keyInfos.value = {};
  settings.value = DEFAULT_SETTINGS;
  conversations.value = [scene.conv, OTHER];
  await text('travel-plans/itinerary.md', '# Kyoto\n\nDay 1: temples.\n', OTHER.id);
  const history = await scene.setup(scene.conv);
  await refreshFiles();
  return view(scene.name, scene.about, await requestFor(scene.conv, history), deferredOf(scene.conv, history));
}

const views = new Map<string, SceneView>();

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 10, 30, 10, 0, 0) });
  setLang('en');
  models.value = [MODEL];
  // Images an attachment shows are measured by the browser; this one is small and goes as it is
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }));
  for (const s of SCENES) views.set(s.name, await sceneView(s));
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('what a chat model is sent', () => {
  for (const { name } of SCENES) it(`in the scene ${name}, as scripts/ax/view/${name}.md has it`, () => expect(views.get(name)!.markdown).toMatchFileSnapshot(`${VIEW}${name}.md`, UPDATE));

  it('in sum, as scripts/ax/view/index.md has it', async () => {
    const rows = [...views.values()].map((s) => `| [${s.name}](${s.name}.md) | ${s.tokens.tools} | ${s.tokens.system} | ${s.tokens.messages} | ${s.tokens.tools + s.tokens.system + s.tokens.messages} |`);
    const index = [
      '# What a chat model is sent',
      'Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `src/model-view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).',
      `| Scene | Tools | System prompt | Messages | Total |\n| --- | --- | --- | --- | --- |\n${rows.join('\n')}`
    ].join('\n\n');
    await expect(`${index}\n`).toMatchFileSnapshot(`${VIEW}index.md`, UPDATE);
  });
});
