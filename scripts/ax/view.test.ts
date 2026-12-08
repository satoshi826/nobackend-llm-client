// What the app sends a chat model in each AX scene (scripts/ax/scenes.ts): the tool definitions, the system prompt and
// the messages of a request, written out under scripts/ax/view/ and compared with what the code makes now. A change
// to what a model sees shows as a diff of those files: `npm run ax:view` writes them again.
import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import '../../src/features';
import { setFileToolsVariant } from '../../src/features/files';
import { estimateTokens } from '../../src/lib/chat/context';
import type { Conversation, MessageRecord } from '../../src/lib/db/schema';
import { toDefinition } from '../../src/lib/tools/types';
import { contributedTools } from '../../src/state/tool-registry';
import { answer, MODEL, reply, SCENES, SESSION_TURNS, setUpScene, type Scene, type SessionRequest, type WireBody, type WireMessage, type WireTool } from './scenes';
import { prefixTable, runEditingSession } from './session';

// What a build without a relay sends (the README's deployment), whatever VITE_FETCH_RELAY_URL the machine has: with one
// the file tools tell of fetching again through the fetch page
vi.mock('../../src/lib/fetcher/config', async (original) => ({ ...(await original<typeof import('../../src/lib/fetcher/config')>()), SANDBOX_REFETCH: false }));

const VIEW = './view/';
const UPDATE = 'run `npm run ax:view` to write it again, and commit the diff with the change';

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
    'Written by `scripts/ax/view.test.ts` from the code; `npm run ax:view` writes it again. Tokens are estimated as the app estimates them (`estimateTokens`: about 4 characters of ASCII per token).',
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

/** A scene's request, from a store and settings of its own */
async function sceneView(scene: Scene): Promise<SceneView> {
  const { conv, history } = await setUpScene(scene);
  return view(scene.name, scene.about, (await reply(conv, history, [answer('ok')], { contextLength: scene.contextLength })).requests[0], deferredOf(conv, history));
}

/** The editing session (session.ts): each request's tokens, and how many of them start as the request before it did */
function sessionView(requests: SessionRequest[]): string {
  const rows = prefixTable(requests);
  const sum = (rs: typeof rows) => rs.reduce((a, r) => ({ tokens: a.tokens + r.tokens, repeated: a.repeated + r.repeated }), { tokens: 0, repeated: 0 });
  const row = (a: string, b: string, r: { tokens: number; repeated: number }) => `| ${a} | ${b} | ${r.tokens} | ${r.repeated} | ${r.tokens - r.repeated} |`;
  return `${[
    '# Session: editing the sales report',
    `The turns of the scene [long-session](long-session.md), run as the app runs them: the model reads, writes and edits files, runs the folder's script, searches with grep, deletes a file with rm, and writes a README; before the third turn the user adds a skill. The user's messages, in order:\n\n${SESSION_TURNS.map((t, i) => `${i + 1}. ${t.request}`).join('\n')}`,
    'Written by `scripts/ax/view.test.ts` from the code; `npm run ax:view` writes it again. Each request is the tools, the system prompt and the messages, in the order a prompt cache reads them; "Same as before" counts the tokens from its start up to the first piece (the tools, the system prompt, a message) that differs from the request before it: what a provider\u2019s prompt cache can serve. Tokens are estimated as the app estimates them, over the JSON sent.',
    `| Turn | Step | Tokens | Same as before | New |\n| --- | --- | --- | --- | --- |\n${rows.map((r) => row(String(r.turn), String(r.step), r)).join('\n')}\n${row('All', '', sum(rows))}\n${row('Turn starts', '(2 on)', sum(rows.filter((r) => r.step === 1 && r.turn > 1)))}`
  ].join('\n\n')}\n`;
}

const views = new Map<string, SceneView>();
/** The same scenes with the classic file tools (list_files, search_files, move_file and delete_file) in place of bash */
const classicViews = new Map<string, SceneView>();
let session = '';

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 10, 30, 10, 0, 0) });
  // Images an attachment shows are measured by the browser; this one is small and goes as it is
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }));
  for (const s of SCENES) views.set(s.name, await sceneView(s));
  session = sessionView(await runEditingSession());
  setFileToolsVariant('classic');
  try {
    for (const s of SCENES) classicViews.set(s.name, await sceneView(s));
  } finally {
    setFileToolsVariant('bash');
  }
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('what a chat model is sent', () => {
  for (const { name } of SCENES) it(`in the scene ${name}, as scripts/ax/view/${name}.md has it`, () => expect(views.get(name)!.markdown).toMatchFileSnapshot(`${VIEW}${name}.md`, UPDATE));

  it('in a long editing session, as scripts/ax/view/session.md has it', () => expect(session).toMatchFileSnapshot(`${VIEW}session.md`, UPDATE));

  for (const { name } of SCENES)
    it(`in the scene ${name} with the classic file tools, as scripts/ax/view/classic/${name}.md has it`, () =>
      expect(classicViews.get(name)!.markdown).toMatchFileSnapshot(`${VIEW}classic/${name}.md`, UPDATE));

  it('with the classic file tools, in sum, as scripts/ax/view/classic/index.md has it', async () => {
    const rows = [...classicViews.values()].map((s) => {
      const shell = views.get(s.name)!.tokens;
      const all = (t: SceneView['tokens']) => t.tools + t.system + t.messages;
      return `| [${s.name}](${s.name}.md) | ${s.tokens.tools} | ${s.tokens.tools - shell.tools} | ${all(s.tokens)} | ${all(s.tokens) - all(shell)} |`;
    });
    const index = [
      '# What a chat model is sent with the classic file tools',
      'The scenes of [../index.md](../index.md) with list_files, search_files, move_file and delete_file in place of `bash` (`VITE_FILE_TOOLS=classic`; `ax:call --variant classic`), against the shell. Written by `scripts/ax/view.test.ts`; tokens estimated as there.',
      `| Scene | Tools | Against bash | Total | Against bash |\n| --- | --- | --- | --- | --- |\n${rows.join('\n')}`
    ].join('\n\n');
    await expect(`${index}\n`).toMatchFileSnapshot(`${VIEW}classic/index.md`, UPDATE);
  });

  it('in sum, as scripts/ax/view/index.md has it', async () => {
    const rows = [...views.values()].map((s) => `| [${s.name}](${s.name}.md) | ${s.tokens.tools} | ${s.tokens.system} | ${s.tokens.messages} | ${s.tokens.tools + s.tokens.system + s.tokens.messages} |`);
    const index = [
      '# What a chat model is sent',
      'Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).',
      `| Scene | Tools | System prompt | Messages | Total |\n| --- | --- | --- | --- | --- |\n${rows.join('\n')}`,
      'Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).'
    ].join('\n\n');
    await expect(`${index}\n`).toMatchFileSnapshot(`${VIEW}index.md`, UPDATE);
  });
});
