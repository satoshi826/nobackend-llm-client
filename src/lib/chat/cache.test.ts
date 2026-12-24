// A provider's prompt cache serves only the start a request shares with an earlier one (docs/principles.md §5, "The
// start of what is sent stays the same between turns"). Conversations are played here as the app plays them (the
// features' tools, notes and system prompt, runAssistant, each provider's own adapter), the model's answers given in
// advance and caught at the transport, and each request is checked to start with the whole request before it: its
// tools, system prompt and messages, compared piece by piece after a stable JSON serialization (Anthropic's cache
// marks aside, whose placement is checked on its own)
import 'fake-indexeddb/auto';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../features';
import { runAssistant } from './runner';
import { planCompaction, summaryAsk } from './compact';
import { containing, matching } from '../../test-fakes';
import { createFile, getFile, makeFolder, newFile, setContent, storeBytes } from '../db/files';
import { resetCatalog } from '../db/catalog';
import { db, type Conversation, type MessageRecord } from '../db/schema';
import { providerConfigOf } from '../keys/accounts';
import { getPreset } from '../providers/registry';
import type { ModelInfo, ProviderConfig, Transport } from '../providers/types';
import { toDefinition } from '../tools/types';
import { setLang } from '../i18n';
import { fieldsOf, isRecord, listOf } from '../parse';
import { conversations } from '../../state/conversations';
import { models } from '../../state/models';
import { keyInfos } from '../../state/keys';
import { DEFAULT_SETTINGS, settings } from '../../state/settings';
import { loadFeatureSettings } from '../../state/feature-settings';
import { sendsReasoningBack } from '../../state/chat-options';
import { providerOptionsFor } from '../../state/request-helpers';
import { contributedBuiltinWebSearch, contributedDynamicTools, contributedTools, systemPromptFor, withNotes, type ToolProviderContext } from '../../state/tool-registry';
import { dueNotices, withNotices } from '../../state/notices';
import { instructionsFor } from '../../state/instructions';
import { fileSettings, refreshFiles } from '../../features/files/state';
import { loadSkills, saveSkill } from '../../features/skills/state';
import { makeImageTool } from '../../features/media/image/tool';
import type { ShellJob, ShellRun } from '../sandbox/shell';

// The shell runs here, in this thread, without the sandbox's page: no code runs, and nothing reaches the web
vi.mock('../sandbox/shell', async (original) => {
  const m = await original<typeof import('../sandbox/shell')>();
  const { runJob } = await import('../../../sandbox/shell-host');
  return {
    ...m,
    async runShell(job: ShellJob, o: { read(e: import('../sandbox/shell').ShellEntry): Promise<Uint8Array> }): Promise<ShellRun> {
      const tree = new m.Tree(job.tree);
      const ch = new MessageChannel();
      const served = m.serveReads(ch.port1, tree, o.read, {
        pyodide: () => Promise.reject(new Error('No Python here')),
        sqlite: () => Promise.reject(new Error('No SQLite here'))
      });
      const d = await runJob(job, ch.port2, { post() {}, onNews() {} });
      ch.port1.close();
      return { ...m.cleanResult(d, tree), read: [...served], limitMs: 10_000 };
    }
  };
});

// ---- The providers ----

type Kind = 'anthropic' | 'openai' | 'compatible' | 'gemini';
const KINDS: Kind[] = ['anthropic', 'openai', 'compatible', 'gemini'];

/** Each kind's connection and model: Venice stands for the OpenAI-compatible hosts, with a model that has no use for earlier reasoning */
const SETUP: Record<Kind, { provider: string; model: string }> = {
  anthropic: { provider: 'anthropic', model: 'claude-sonnet-5' },
  openai: { provider: 'openai', model: 'gpt-6-sol' },
  compatible: { provider: 'venice', model: 'qwen3-235b' },
  gemini: { provider: 'gemini', model: 'gemini-3-pro-preview' }
};

const modelInfo = (kind: Kind, o: Partial<ModelInfo> = {}): ModelInfo => ({
  providerId: SETUP[kind].provider,
  id: SETUP[kind].model,
  name: SETUP[kind].model,
  capabilities: { tools: true, vision: true },
  contextLength: 400_000,
  source: 'fetched',
  ...o
});

/** A step of a model's answer, as the test gives it: its thinking (redacted: Anthropic's, with no text), text and calls */
interface Step {
  think?: string;
  redacted?: boolean;
  text?: string;
  calls?: [name: string, args: unknown][];
}

const enc = new TextEncoder();
const sse = (events: unknown[], done = false) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const e of events) c.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`));
        if (done) c.enqueue(enc.encode('data: [DONE]\n\n'));
        c.close();
      }
    }),
    { status: 200 }
  );

let made = 0;
/** A step as each provider streams it; ids and signatures numbered across the test file */
function streamOf(kind: Kind, step: Step): Response {
  const n = ++made;
  const calls = (step.calls ?? []).map(([name, input], i) => ({ id: `call_${n}_${i}`, name, input, args: JSON.stringify(input) }));
  if (kind === 'anthropic') {
    const ev: unknown[] = [{ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } }];
    let i = 0;
    if (step.redacted) ev.push({ type: 'content_block_start', index: i, content_block: { type: 'redacted_thinking', data: `redacted-${n}` } }, { type: 'content_block_stop', index: i++ });
    if (step.think)
      ev.push(
        { type: 'content_block_start', index: i, content_block: { type: 'thinking', thinking: '', signature: '' } },
        { type: 'content_block_delta', index: i, delta: { type: 'thinking_delta', thinking: step.think } },
        { type: 'content_block_delta', index: i, delta: { type: 'signature_delta', signature: `sig-${n}` } },
        { type: 'content_block_stop', index: i++ }
      );
    if (step.text)
      ev.push(
        { type: 'content_block_start', index: i, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: i, delta: { type: 'text_delta', text: step.text } },
        { type: 'content_block_stop', index: i++ }
      );
    for (const c of calls)
      ev.push(
        { type: 'content_block_start', index: i, content_block: { type: 'tool_use', id: c.id, name: c.name, input: {} } },
        { type: 'content_block_delta', index: i, delta: { type: 'input_json_delta', partial_json: c.args } },
        { type: 'content_block_stop', index: i++ }
      );
    ev.push({ type: 'message_delta', delta: { stop_reason: calls.length ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 5 } }, { type: 'message_stop' });
    return sse(ev);
  }
  if (kind === 'openai') {
    const ev: unknown[] = [];
    let i = 0;
    if (step.think)
      ev.push(
        { type: 'response.output_item.added', output_index: i, item: { type: 'reasoning', id: `rs_${n}` } },
        { type: 'response.reasoning_summary_part.added', output_index: i },
        { type: 'response.reasoning_summary_text.delta', output_index: i, delta: step.think },
        { type: 'response.output_item.done', output_index: i++, item: { type: 'reasoning', id: `rs_${n}`, encrypted_content: `enc-${n}` } }
      );
    if (step.text)
      ev.push(
        { type: 'response.output_item.added', output_index: i, item: { type: 'message' } },
        { type: 'response.output_text.delta', output_index: i, delta: step.text },
        { type: 'response.output_item.done', output_index: i++, item: { type: 'message', content: [] } }
      );
    for (const c of calls)
      ev.push(
        { type: 'response.output_item.added', output_index: i, item: { type: 'function_call', call_id: c.id, name: c.name } },
        { type: 'response.function_call_arguments.delta', output_index: i, delta: c.args },
        { type: 'response.output_item.done', output_index: i++, item: { type: 'function_call', arguments: c.args } }
      );
    ev.push({ type: 'response.completed', response: { usage: { input_tokens: 10, output_tokens: 5 } } });
    return sse(ev);
  }
  if (kind === 'compatible') {
    const ev: unknown[] = [];
    if (step.think) ev.push({ choices: [{ delta: { reasoning_content: step.think } }] });
    if (step.text) ev.push({ choices: [{ delta: { content: step.text } }] });
    calls.forEach((c, i) => ev.push({ choices: [{ delta: { tool_calls: [{ index: i, id: c.id, function: { name: c.name, arguments: c.args } }] } }] }));
    ev.push({ choices: [{ delta: {}, finish_reason: calls.length ? 'tool_calls' : 'stop' }] }, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } });
    return sse(ev, true);
  }
  const parts: unknown[] = [];
  if (step.think) parts.push({ text: step.think, thought: true });
  if (step.text) parts.push({ text: step.text });
  calls.forEach((c, i) => parts.push({ functionCall: { name: c.name, args: c.input }, ...(i === 0 ? { thoughtSignature: `gsig-${n}` } : {}) }));
  return sse([{ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } }]);
}

// ---- A conversation, played as generation.ts plays it ----

/** A request as sent: the turn (from 1) and step (from 1) it belongs to, and its body */
interface Sent {
  turn: number;
  step: number;
  body: Record<string, unknown>;
}

let ids = 0;
const id = (p: string) => `${p}-${++ids}`;

class Chat {
  readonly provider: ProviderConfig;
  readonly kind: Kind;
  readonly conv: Conversation;
  history: MessageRecord[] = [];
  sent: Sent[] = [];
  model: ModelInfo;
  constructor(kind: Kind, conv: Conversation, model: Partial<ModelInfo> = {}) {
    this.kind = kind;
    this.conv = conv;
    const p = providerConfigOf(SETUP[kind].provider);
    if (!p) throw new Error(`No provider ${SETUP[kind].provider}`);
    this.provider = p;
    this.model = modelInfo(kind, model);
    models.value = [this.model];
  }

  /** What the next reply would send as its tools, system prompt and the rest, as generation.ts makes them */
  async context(history: MessageRecord[], messageId = '') {
    const ctx: ToolProviderContext = { conv: this.conv, messageId, model: this.model, history };
    const native = contributedBuiltinWebSearch(ctx);
    return {
      ctx,
      tools: contributedTools(ctx),
      systemPrompt: systemPromptFor(await instructionsFor(this.conv)),
      webSearch: native === 'off' ? undefined : native,
      providerOptions: providerOptionsFor(this.provider.id, 'chat', native)
    };
  }

  /**
   * A user's message and the model's answer, its steps given; o.ask: calls of these tools wait for the user's approval;
   * o.message: the message sent as it is (no notes), in place of the user's; o.followed: the user's next message waits
   */
  async turn(text: string, steps: Step[], o: { extra?: Partial<MessageRecord>; ask?: string[]; message?: MessageRecord; followed?: boolean } = {}): Promise<MessageRecord> {
    const turn = new Set(this.sent.map((s) => s.turn)).size + 1;
    const user: MessageRecord = { id: id('u'), conversationId: this.conv.id, parentId: this.history.at(-1)?.id ?? null, role: 'user', parts: [{ type: 'text', text }], createdAt: Date.now(), status: 'done', ...o.extra };
    const asking = o.message ?? (await withNotices(withNotes({ conv: this.conv, messageId: '', model: this.model, history: [...this.history, user] }), [...this.history, user]));
    const history = [...this.history, asking];
    const draft: MessageRecord = { id: id('a'), conversationId: this.conv.id, parentId: asking.id, role: 'assistant', parts: [], createdAt: Date.now(), status: 'streaming', meta: { providerId: this.provider.id, model: this.model.id } };
    const c = await this.context(history, draft.id);
    let step = 0;
    const transport: Transport = {
      fetch: async (_url, init) => {
        this.sent.push({ turn, step: ++step, body: fieldsOf(JSON.parse(String(init.body))) });
        const s = steps[Math.min(step - 1, steps.length - 1)];
        if (!s) throw new Error('No answer to give');
        return streamOf(this.kind, s);
      }
    };
    const message = await runAssistant({
      provider: this.provider,
      preset: getPreset(this.provider.id),
      auth: undefined,
      transport,
      model: this.model.id,
      history,
      systemPrompt: c.systemPrompt,
      providerOptions: c.providerOptions,
      webSearch: c.webSearch,
      media: { vision: !!this.model.capabilities.vision, pdf: !!getPreset(this.provider.id).pdfInput },
      contextLength: this.model.contextLength,
      maxOutputTokens: this.model.maxOutputTokens,
      resendReasoning: sendsReasoningBack(this.conv, this.provider.id, this.model.id),
      cacheKey: this.conv.id,
      tools: c.tools,
      dynamicTools: (t) => contributedDynamicTools(c.ctx, t),
      toolContext: { transport, authFor: () => undefined },
      permissionFor: (tool) => (o.ask?.includes(tool.name) ? 'ask' : 'allow'),
      requestApproval: async () => ({ approved: true }),
      draft,
      signal: new AbortController().signal,
      notices: (t) => dueNotices([...history, t]),
      followed: () => !!o.followed,
      onUpdate: () => {},
      async persist() {}
    });
    this.history = [...history, message];
    return message;
  }
}

// ---- What a request starts with ----

/** A value as JSON with its keys in order, without Anthropic's cache marks */
function stable(v: unknown): string {
  const strip = (x: unknown): unknown =>
    Array.isArray(x) ? x.map(strip) : isRecord(x) ? Object.fromEntries(Object.keys(x).sort().flatMap((k) => (k === 'cache_control' ? [] : [[k, strip(x[k])]]))) : x;
  return JSON.stringify(strip(v));
}

/** What a request sends, in the order a prompt cache reads it: its tools, its system prompt, then message by message, block by block */
function pieces(kind: Kind, body: Record<string, unknown>): string[] {
  // Gemini's function declarations one by one, as the others' tools
  const tools = listOf(body.tools)
    .flatMap((t) => (kind === 'gemini' && fieldsOf(t).functionDeclarations ? listOf(fieldsOf(t).functionDeclarations) : [t]))
    .map((t) => `tool ${stable(t)}`);
  if (kind === 'anthropic')
    return [
      ...tools,
      ...listOf(body.system).map((s) => `system ${stable(s)}`),
      ...listOf(body.messages).flatMap((m) => [`role ${String(fieldsOf(m).role)}`, ...listOf(fieldsOf(m).content).map(stable)])
    ];
  if (kind === 'openai') return [...tools, `system ${stable(body.instructions ?? '')}`, ...listOf(body.input).map(stable)];
  if (kind === 'compatible') return [...tools, ...listOf(body.messages).map((m) => (fieldsOf(m).role === 'system' ? `system ${stable(m)}` : stable(m)))];
  return [...tools, `system ${stable(body.systemInstruction ?? '')}`, ...listOf(body.contents).flatMap((c) => [`role ${String(fieldsOf(c).role)}`, ...listOf(fieldsOf(c).parts).map(stable)])];
}

/**
 * The requests (by turn and step) that do not start with the whole request before them, and where they part; without:
 * tools left out of the comparison (by a piece of their text), and text left out of the system prompt
 */
function moved(kind: Kind, sent: Sent[], without: { tools: string[]; system?: RegExp } = { tools: [] }): string[] {
  const out: string[] = [];
  const kept = (s: Sent) =>
    pieces(kind, s.body)
      .filter((p) => !p.startsWith('tool ') || !without.tools.some((w) => p.includes(w)))
      .map((p) => (without.system && p.startsWith('system ') ? p.replace(without.system, '') : p));
  for (let i = 1; i < sent.length; i++) {
    const [a, b] = [kept(sent[i - 1]!), kept(sent[i]!)];
    const at = a.findIndex((p, j) => p !== b[j]);
    if (at >= 0) out.push(`turn ${sent[i]!.turn} step ${sent[i]!.step}, piece ${at}: ${a[at]!.slice(0, 160)} → ${(b[at] ?? '(none)').slice(0, 160)}`);
  }
  return out;
}

const startsWithTheOneBefore = (chat: Chat) => expect(moved(chat.kind, chat.sent)).toEqual([]);

/**
 * Anthropic's cache as its docs tell it: a request writes the start up to each of its marks, and reads, from each of
 * its marks back at most 20 places (a run of tool_use blocks, or of tool_result blocks, is one place), the start an
 * earlier request wrote. The requests (by turn and step) that do not read all the request before them wrote at its end
 */
function unread(sent: Sent[]): string[] {
  const written = new Set<string>();
  const out: string[] = [];
  let before = '';
  for (const s of sent) {
    const blocks = [
      ...listOf(s.body.tools).map((t) => ({ t, type: 'tool' })),
      ...listOf(s.body.system).map((t) => ({ t, type: 'system' })),
      ...listOf(s.body.messages).flatMap((m) => listOf(fieldsOf(m).content).map((t) => ({ t, type: String(fieldsOf(t).type) })))
    ];
    const keys: string[] = [];
    let key = '';
    for (const b of blocks) keys.push((key += `${stable(b.t)}\n`));
    // The places: the last block of each run of tool_use or tool_result blocks, and every other block
    const places = blocks.flatMap((b, i) => (['tool_use', 'tool_result'].includes(b.type) && blocks[i + 1]?.type === b.type ? [] : [i]));
    const marks = blocks.flatMap((b, i) => (fieldsOf(b.t).cache_control ? [i] : []));
    let read = '';
    for (const mark of marks) {
      const at = places.findIndex((p) => p >= mark);
      for (let j = at; j >= Math.max(0, at - 19); j--) {
        const k = keys[places[j]!]!;
        if (written.has(k)) {
          if (k.length > read.length) read = k;
          break;
        }
      }
    }
    if (before && read.length < before.length) out.push(`turn ${s.turn} step ${s.step}`);
    for (const mark of marks) written.add(keys[mark]!);
    before = marks.length ? keys[marks.at(-1)!]! : '';
  }
  return out;
}

// ---- The stores, as the app has them ----

let conv: Conversation;

/** Fresh stores and default settings, and a conversation with its working folder notes/ (folder: false, none) */
async function setUp({ folder = true } = {}) {
  setLang('en');
  await Promise.all(db().tables.map((t) => t.clear()));
  resetCatalog();
  await loadFeatureSettings();
  await loadSkills();
  keyInfos.value = {};
  settings.value = DEFAULT_SETTINGS;
  conv = { id: id('c'), title: 'c', createdAt: Date.now(), updatedAt: Date.now(), currentLeafId: null, providerId: '', modelId: '', pinned: 0, tags: [], ...(folder ? { workDirId: await makeFolder('notes/') } : {}) };
  conversations.value = [conv];
  await refreshFiles();
}

/** A chat of this kind in the conversation, its model as the conversation's */
function chatOf(kind: Kind, model: Partial<ModelInfo> = {}) {
  conv = { ...conv, providerId: SETUP[kind].provider, modelId: SETUP[kind].model };
  conversations.value = [conv];
  return new Chat(kind, conv, model);
}

const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
/** An image uploaded in the conversation, outside its working folder */
const png = (name: string) => storeBytes({ id: id('f'), mime: 'image/png', origin: { kind: 'upload' }, folder: '', name, conversationId: conv.id }, new Blob([PNG], { type: 'image/png' }), false);
/** An attached image, as snapshotAttachments makes it */
const attached = (f: { id: string; path: string; bytes: number; current: { at: number } }) => ({ fileId: f.id, name: f.path, mime: 'image/png', bytes: f.bytes, version: f.current.at });

beforeAll(() => {
  // Images are sent as they are stored: nothing to scale down
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }));
});
beforeEach(() => setUp());

describe.each(KINDS)('every request %s is sent starts with the whole request before it', (kind) => {
  it('plain turns', async () => {
    const chat = chatOf(kind);
    await chat.turn('Hello.', [{ text: 'Hi.' }]);
    await chat.turn('How are you?', [{ text: 'Fine.' }]);
    await chat.turn('Bye.', [{ text: 'Bye.' }]);
    startsWithTheOneBefore(chat);
  });

  it('a tool loop with parallel calls', async () => {
    const chat = chatOf(kind);
    await chat.turn('Write two notes.', [{ text: 'Writing.', calls: [['write_file', { path: '/user/notes/a.md', content: 'A' }], ['write_file', { path: '/user/notes/b.md', content: 'B' }]] }, { calls: [['bash', { command: 'ls' }], ['bash', { command: 'cat a.md b.md' }]] }, { text: 'Done.' }]);
    await chat.turn('Thanks.', [{ text: 'You are welcome.' }]);
    startsWithTheOneBefore(chat);
  });

  it('reasoning sent within a turn is sent in later turns too', async () => {
    settings.value = { ...settings.value, resendReasoning: false };
    const chat = chatOf(kind);
    await chat.turn('List the folder.', [{ think: 'I should look.', calls: [['bash', { command: 'ls' }]] }, { think: 'Empty.', text: 'It is empty.' }]);
    await chat.turn('And now?', [{ think: 'Again.', calls: [['bash', { command: 'ls' }]] }, { text: 'Still empty.' }]);
    await chat.turn('Thanks.', [{ text: 'Sure.' }]);
    startsWithTheOneBefore(chat);
  });

  it('a tool turn with thinking, then a plain turn', async () => {
    const chat = chatOf(kind);
    await chat.turn('List the folder.', [{ think: 'I should look.', text: 'Looking.', calls: [['bash', { command: 'ls' }], ['bash', { command: 'pwd' }]] }, { text: 'It is empty.' }]);
    await chat.turn('Thanks.', [{ text: 'Sure.' }]);
    startsWithTheOneBefore(chat);
  });

  it('a task that ends between turns, and one that ends while an answer is written: each told once, where it was told', async () => {
    const chat = chatOf(kind);
    const card = (n: number): MessageRecord => ({ id: id('v'), conversationId: chat.conv.id, parentId: null, role: 'assistant', parts: [], createdAt: 1, status: 'done', video: { params: { providerId: 'venice', model: 'm', prompt: `film ${n}`, duration: 5 } }, task: { id: `t${n}`, kind: 'video', n } });
    const cards = [card(1), card(2)];
    chat.history = [{ id: id('u'), conversationId: chat.conv.id, parentId: null, role: 'user', parts: [{ type: 'text', text: 'Films.' }], createdAt: 1, status: 'done' }, ...cards];
    const end = (n: number) => {
      const c = { ...cards[n]!, task: { id: `t${n + 1}`, kind: 'video', n: n + 1, ended: { how: 'stopped' as const, at: n } } };
      chat.history = chat.history.map((m) => (m.id === c.id ? c : m));
      return c;
    };
    await chat.turn('Hello.', [{ text: 'Hi.' }]);
    end(0);
    await chat.turn('And now?', [{ text: 'One was stopped.' }]);
    // The second ends while the next answer's first call runs: its card is read as stored
    const { db } = await import('../db/schema');
    const second = end(1);
    chat.history = chat.history.map((m) => (m.id === second.id ? cards[1]! : m));
    const answering = chat.turn('List the files.', [{ calls: [['bash', { command: 'ls' }]] }, { text: 'Done.' }]);
    await db().messages.put(second);
    await answering;
    await chat.turn('Bye.', [{ text: 'Bye.' }]);
    startsWithTheOneBefore(chat);
    const last = JSON.stringify(chat.sent.at(-1)?.body);
    for (const n of [1, 2]) expect(last.split(`The user stopped video task ${n}`)).toHaveLength(2);
    await db().messages.delete(second.id);
  });

  it('an answer closed for the messages the user sent meanwhile', async () => {
    const chat = chatOf(kind);
    const closed = await chat.turn('Look around.', [{ think: 'I should look.', text: 'Looking.', calls: [['bash', { command: 'ls' }], ['bash', { command: 'pwd' }]] }, { text: 'Never asked for.' }], { followed: true });
    expect(chat.sent).toHaveLength(1);
    // Two messages waited: the first has no answer of its own
    chat.history.push({ id: id('u'), conversationId: conv.id, parentId: closed.id, role: 'user', parts: [{ type: 'text', text: 'Only the top folder.' }], createdAt: Date.now(), status: 'done' });
    await chat.turn('And be brief.', [{ calls: [['bash', { command: 'ls /user' }]] }, { text: 'Notes.' }]);
    startsWithTheOneBefore(chat);
    if (kind === 'anthropic') expect(unread(chat.sent)).toEqual([]);
    // After the results, that the answer is not finished, then the user's words as theirs, never in a result
    const after = pieces(kind, chat.sent[1]!.body);
    const isResult = (p: string) => /"(tool_result|function_call_output|functionResponse)"|"role":"tool"/.test(p);
    const at = (text: string) => after.findIndex((p) => p.includes(text));
    const order = [after.findLastIndex((p, i) => isResult(p) && i < at('And be brief.')), at('unfinished'), at('Only the top folder.'), at('And be brief.')];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBeGreaterThan(0);
    expect(after.filter((p) => isResult(p) && /unfinished|top folder|be brief/.test(p))).toEqual([]);
  });

  it('waiting on an approval', async () => {
    const chat = chatOf(kind);
    await chat.turn('Write a note.', [{ calls: [['write_file', { path: '/user/notes/a.md', content: 'A' }]] }, { text: 'Written.' }], { ask: ['write_file'] });
    await chat.turn('Thanks.', [{ text: 'Sure.' }]);
    startsWithTheOneBefore(chat);
  });

  it('the working folder made: the start moves once, where the tools that come with it join after the others', async () => {
    await setUp({ folder: false });
    const chat = chatOf(kind);
    await chat.turn('Hello.', [{ text: 'Hi.' }]);
    await chat.turn('Write a note.', [{ calls: [['write_file', { path: '/user/notes/a.md', content: 'A' }]] }, { text: 'Written.' }]);
    await chat.turn('Read it back.', [{ calls: [['read_file', { path: 'a.md' }]] }, { text: 'It says A.' }]);
    // Once: at the step after the call that made it, where read_file is first
    expect(moved(kind, chat.sent)).toEqual([matching(/^turn 2 step 2, piece \d+: .* → tool .*Read a file\./)]);
    // With them load_tools, which lists preview_3d until it is loaded
    expect(moved(kind, chat.sent, { tools: ['"name":"read_file"', '"name":"edit_file"', '"name":"preview_page"', '"name":"load_tools"'] })).toEqual([]);
  });

  it('preview_3d loaded: the start moves once, where its definition joins after the others', async () => {
    const chat = chatOf(kind);
    await chat.turn('Hello.', [{ text: 'Hi.' }]);
    await chat.turn('Check the model.', [{ calls: [['load_tools', { names: ['preview_3d'] }]] }, { text: 'Loaded.' }]);
    await chat.turn('Thanks.', [{ text: 'Sure.' }]);
    // Once: at the step after the load, where preview_3d is first; load_tools' own text stays as it was
    expect(moved(kind, chat.sent)).toEqual([matching(/^turn 2 step 2, piece \d+: .* → tool .*See a 3D model/)]);
    expect(moved(kind, chat.sent, { tools: ['"name":"preview_3d"'] })).toEqual([]);
  });

  it('preview_3d turned off between turns: only its line in load_tools leaves', async () => {
    const chat = chatOf(kind);
    await chat.turn('Hello.', [{ text: 'Hi.' }]);
    await fileSettings.save({ preview3d: false });
    await chat.turn('One.', [{ text: '1' }]);
    const loadTools = (i: number) => pieces(kind, chat.sent[i]!.body).find((p) => p.includes('"name":"load_tools"')) ?? '';
    expect([loadTools(0).includes('- preview_3d:'), loadTools(1).includes('- preview_3d:'), loadTools(1).includes('- ask_user:')]).toEqual([true, false, true]);
    expect(moved(kind, chat.sent, { tools: ['"name":"load_tools"'] })).toEqual([]);
  });

  it('a skill loaded in a turn, with no working folder', async () => {
    await setUp({ folder: false });
    await saveSkill({ name: 'csv-report', description: 'Turn a CSV file into a report.', body: '# CSV report\n\nTotal each column.', modelInvocable: true });
    const chat = chatOf(kind);
    await chat.turn('Make a report.', [{ calls: [['load_skill', { name: 'csv-report' }]] }, { calls: [['bash', { command: 'ls /skills/csv-report' }]] }, { text: 'Loaded.' }]);
    await chat.turn('Thanks.', [{ text: 'Sure.' }]);
    startsWithTheOneBefore(chat);
  });

  it('settings changed between turns: deleting without asking, the languages, the sandbox’s network', async () => {
    await createFile(newFile({ id: id('f'), path: 'notes/a.md', origin: { kind: 'made' }, text: 'A', by: 'model', conversationId: conv.id }), 'A');
    const chat = chatOf(kind);
    await chat.turn('Hello.', [{ text: 'Hi.' }]);
    const change = (s: Partial<typeof settings.value>) => (settings.value = { ...settings.value, ...s });
    change({ toolPermissions: { ...settings.value.toolPermissions, delete_files: 'allow' } });
    await chat.turn('One.', [{ text: '1' }]);
    change({ runPython: false });
    await chat.turn('Two.', [{ text: '2' }]);
    change({ sandboxNetwork: 'none' });
    await chat.turn('Three.', [{ text: '3' }]);
    startsWithTheOneBefore(chat);
  });

  it('models’ use of the web turned off between turns: only the web’s tools leave', async () => {
    const chat = chatOf(kind);
    await chat.turn('Hello.', [{ text: 'Hi.' }]);
    settings.value = { ...settings.value, modelWeb: false };
    await chat.turn('One.', [{ text: '1' }]);
    // The web's tools, the provider's search, and what Anthropic's system prompt says of its search
    const web = { tools: ['"name":"web_search"', '"type":"web_search', '"name":"fetch_url"', '"name":"fetch_file"', '{"google_search":'], system: /\\n\\nWeb search comes with [^"]*/ };
    expect(moved(kind, chat.sent, web)).toEqual([]);
  });

  it('an attached file, then moved into the working folder', async () => {
    const list = await createFile(newFile({ id: id('f'), path: 'list.txt', origin: { kind: 'upload' }, text: 'milk', by: 'user', conversationId: conv.id }), 'milk');
    const chat = chatOf(kind);
    await chat.turn('My list.', [{ text: 'Milk.' }], { extra: { attachments: [{ fileId: list.id, name: 'list.txt', mime: 'text/plain', text: 'milk', totalChars: 4 }] } });
    await chat.turn('Keep it with the notes.', [{ calls: [['bash', { command: 'mv /attachments/list.txt list.txt' }]] }, { text: 'Moved.' }]);
    await chat.turn('Thanks.', [{ text: 'Sure.' }]);
    expect(chat.history.at(-3)?.parts.find((p) => p.type === 'tool')).toMatchObject({ state: 'output-available' });
    startsWithTheOneBefore(chat);
  });

  it('an attached image, then changed', async () => {
    const photo = await png('cat.png');
    const chat = chatOf(kind);
    await chat.turn('My cat.', [{ text: 'A lovely cat.' }], { extra: { attachments: [attached(photo)] } });
    await new Promise((r) => setTimeout(r, 5));
    await setContent(photo.id, new Blob([PNG, new Uint8Array([0])], { type: 'image/png' }), 'image/png', 'user');
    await chat.turn('I cropped it.', [{ text: 'Nice.' }]);
    startsWithTheOneBefore(chat);
  });

  it('an image shown by read_file, then drawn over, then deleted', async () => {
    const shown = await storeBytes({ id: id('f'), mime: 'image/png', origin: { kind: 'made' }, folder: 'notes/', name: 'cat.png', conversationId: conv.id }, new Blob([PNG], { type: 'image/png' }), false);
    await refreshFiles();
    const chat = chatOf(kind);
    await chat.turn('Look at the cat.', [{ calls: [['read_file', { path: 'cat.png' }]] }, { text: 'A lovely cat.' }]);
    expect(JSON.stringify(chat.sent.at(-1)?.body)).toContain(btoa(String.fromCharCode(...PNG)));
    await new Promise((r) => setTimeout(r, 5));
    await setContent(shown.id, new Blob([PNG, new Uint8Array([0])], { type: 'image/png' }), 'image/png', 'user');
    await chat.turn('I drew over it.', [{ text: 'Nice.' }]);
    await chat.turn('Delete it.', [{ calls: [['bash', { command: 'rm cat.png' }]] }, { text: 'Deleted.' }]);
    expect(await getFile(shown.id)).toBeUndefined();
    startsWithTheOneBefore(chat);
  });

  it('pictures shown by read_file in calls made together, each written over or deleted by the next call', async () => {
    const written = (n: number) => btoa(String.fromCharCode(...PNG, n));
    const look = (n: number): [string, object][] => [['bash', { command: `rm -f cat.png; echo ${written(n)} | base64 -d > cat.png` }], ['read_file', { path: 'cat.png' }]];
    const over = (n: number): [string, object][] => [['bash', { command: `echo ${written(n)} | base64 -d > dog.png` }], ['read_file', { path: 'dog.png' }]];
    const chat = chatOf(kind);
    await chat.turn('Draw.', [{ calls: [...[1, 2].flatMap(look), ['bash', { command: 'rm cat.png' }], ...[3, 4, 5, 6, 7].flatMap(over)] }, { text: 'Drawn.' }]);
    const last = JSON.stringify(chat.sent.at(-1)?.body);
    // Once in the line that wrote it, once shown
    expect([1, 2, 3, 4, 5, 6, 7].map((n) => last.split(written(n)).length - 1)).toEqual([2, 2, 2, 2, 2, 2, 2]);
    expect(last).not.toContain('no longer');
    await chat.turn('Thanks.', [{ text: 'Sure.' }]);
    startsWithTheOneBefore(chat);
  });

  it('past the budget with auto-compact off: the start moves at most once in three turns', async () => {
    settings.value = { ...settings.value, autoCompact: false };
    const chat = chatOf(kind, { contextLength: 8000, maxOutputTokens: 1000 });
    // Each answer about a twelfth of the budget: past it, every turn would drop the oldest
    const long = (n: number) => `${n} ${'word '.repeat(400)}`;
    for (let n = 0; n < 24; n++) await chat.turn(`Tell me more, ${n}.`, [{ text: long(n) }]);
    expect(moved(kind, chat.sent).length).toBeGreaterThan(0);
    expect(moved(kind, chat.sent).length).toBeLessThanOrEqual(8);
  });

  it('across a compaction: the tools and the system prompt stay, and the requests after it start with the one before', async () => {
    const chat = chatOf(kind);
    for (let n = 0; n < 4; n++) await chat.turn(`Question ${n}.`, [{ text: `Answer ${n}.` }]);
    const plan = planCompaction(chat.history);
    if (!plan) throw new Error('Nothing to compact');
    const node: MessageRecord = {
      id: id('s'),
      conversationId: conv.id,
      parentId: plan.parentId,
      role: 'system',
      parts: [{ type: 'text', text: 'The summary.' }],
      createdAt: Date.now(),
      status: 'done',
      compaction: { summary: 'The summary.', coversUntilId: plan.coversUntilId, count: plan.toSummarize.length, model: chat.model.id, auto: false }
    };
    const last = chat.history.findLastIndex((m) => m.role === 'user');
    chat.history = [...chat.history.slice(0, last), node, ...chat.history.slice(last)];
    const before = chat.sent.length;
    await chat.turn('Go on.', [{ text: 'Going on.' }]);
    await chat.turn('And on.', [{ text: 'On.' }]);
    const leading = (s: Sent) => pieces(kind, s.body).filter((p) => p.startsWith('tool ') || p.startsWith('system '));
    expect(leading(chat.sent[before]!)).toEqual(leading(chat.sent[before - 1]!));
    expect(moved(kind, chat.sent.slice(before))).toEqual([]);
  });

  it('an attachment to a model with no tools', async () => {
    const photo = await png('cat.png');
    const chat = chatOf(kind, { capabilities: { vision: true } });
    await chat.turn('Hello.', [{ text: 'Hi.' }]);
    await chat.turn('My cat.', [{ text: 'A lovely cat.' }], { extra: { attachments: [attached(photo)] } });
    startsWithTheOneBefore(chat);
  });

  it('the compaction request starts with the chat’s last request, when the chat’s model writes the summary', async () => {
    const chat = chatOf(kind);
    for (let n = 0; n < 4; n++) await chat.turn(`Question ${n}.`, [{ text: `Answer ${n}.` }]);
    const plan = planCompaction(chat.history);
    if (!plan) throw new Error('Nothing to compact');
    // As state/compaction.ts asks the chat's own model (ownSummary)
    const ask = summaryAsk(plan, chat.history);
    expect(ask.parts).toEqual([{ type: 'text', text: containing('up to the user\'s message that begins "Question 2." (not included') }]);
    await chat.turn('', [{ text: 'The summary.' }], { message: ask });
    startsWithTheOneBefore(chat);
  });

  it('a message with many images: the next request reads what the one before wrote', async () => {
    const photos = await Promise.all(Array.from({ length: 24 }, (_, i) => png(`p${i}.png`)));
    const chat = chatOf(kind);
    await chat.turn('Hello.', [{ text: 'Hi.' }]);
    await chat.turn('My photos.', [{ text: 'Lovely.' }], { extra: { attachments: photos.map(attached) } });
    startsWithTheOneBefore(chat);
    if (kind === 'anthropic') expect(unread(chat.sent)).toEqual([]);
  });
});

describe('Anthropic’s cache marks', () => {
  it('keep the tools and the system prompt for an hour, so a wait for an approval or a pause does not lose them', async () => {
    const chat = chatOf('anthropic');
    await chat.turn('Write a note.', [{ calls: [['write_file', { path: '/user/notes/a.md', content: 'A' }]] }, { text: 'Written.' }], { ask: ['write_file'] });
    for (const s of chat.sent) expect(fieldsOf(listOf(s.body.system)[0]).cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
  });

  it('let every request read what the one before wrote', async () => {
    const chat = chatOf('anthropic');
    await chat.turn('Write notes.', [{ calls: Array.from({ length: 12 }, (_, i): [string, unknown] => ['write_file', { path: `/user/notes/${i}.md`, content: `${i}` }]) }, { text: 'Written.' }]);
    await chat.turn('Thanks.', [{ text: 'Sure.' }]);
    expect(unread(chat.sent)).toEqual([]);
  });

  it('send a redacted thinking block back as it came, in later turns too', async () => {
    const chat = chatOf('anthropic');
    await chat.turn('List the folder.', [{ redacted: true, calls: [['bash', { command: 'ls' }]] }, { text: 'Empty.' }]);
    const blocks = listOf(fieldsOf(listOf(chat.sent[1]!.body.messages)[1]).content);
    expect(fieldsOf(blocks[0])).toEqual({ type: 'redacted_thinking', data: matching(/^redacted-/) });
    await chat.turn('Thanks.', [{ text: 'Sure.' }]);
    startsWithTheOneBefore(chat);
  });
});

describe('generate_image', () => {
  it('is defined the same before and after the image models load, and whatever the image model', () => {
    const run = async () => {
      throw new Error('Not run');
    };
    const tags = { name: 'WAI', promptStyle: 'tags', promptLimit: 500, qualityTags: 'masterpiece', references: { max: 4, role: 'content' } } as const;
    expect(toDefinition(makeImageTool(run, () => tags))).toEqual(toDefinition(makeImageTool(run)));
    expect(toDefinition(makeImageTool(run, () => ({ name: 'Flux', promptStyle: 'natural' })))).toEqual(toDefinition(makeImageTool(run)));
  });
});
