import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { applyEvent, buildRequestMessages, continuable, runAssistant } from './runner';
import { deepestLatestLeaf, moveChildren, pathToLeaf, resolveLeaf } from './tree';
import type { MessageRecord } from '../db/schema';
import { venicePreset } from '../providers/presets/venice';
import type { Part, ProviderConfig, Transport } from '../providers/types';
import { exportBackup, importAll, validate } from '../db/export';
import { putConversation, putMessage, listMessages, listConversations, deleteConversation } from '../db/repo';
import { providerConfigOf } from '../keys/accounts';
import { setLang } from '../i18n';
import { toOpenAIMessages } from '../providers/openai-compatible';
import { toAnthropic } from '../providers/anthropic';
import { toGemini } from '../providers/gemini';
import { fieldsOf, listOf, stringOf } from '../parse';

/** The text of a text part; a part of another kind fails the test */
function textOf(p: Part | undefined): string {
  if (p?.type !== 'text') throw new Error(`not a text part: ${JSON.stringify(p)}`);
  return p.text;
}

function rec(id: string, parentId: string | null, role: 'user' | 'assistant', text: string, t: number, extra: Partial<MessageRecord> = {}): MessageRecord {
  return { id, conversationId: 'c', parentId, role, parts: [{ type: 'text', text }], createdAt: t, status: 'done', ...extra };
}

describe('tree', () => {
  const all = [rec('u1', null, 'user', 'a', 1), rec('a1', 'u1', 'assistant', 'b', 2), rec('a2', 'u1', 'assistant', 'b2', 3), rec('u2', 'a2', 'user', 'c', 4)];
  const byId = new Map(all.map((m) => [m.id, m]));
  it('path and leaves', () => {
    expect(pathToLeaf(byId, 'u2').map((m) => m.id)).toEqual(['u1', 'a2', 'u2']);
    expect(deepestLatestLeaf(all, 'u1')).toBe('u2');
    expect(deepestLatestLeaf(all, 'a1')).toBe('a1');
  });
  it('follows the child last shown under a node while it is still one, else the newest', () => {
    expect(deepestLatestLeaf(all, 'u1', new Map([['u1', 'a1']]))).toBe('a1');
    expect(deepestLatestLeaf(all, 'u1', new Map([['u1', 'gone']]))).toBe('u2');
  });
  it('repairs a leaf that points at a message that was never written', () => {
    expect(resolveLeaf(all, 'u2')).toBe('u2');
    // closed right after switching to a new reply that was never saved
    expect(resolveLeaf(all, 'missing-reply')).toBe('u2');
    expect(resolveLeaf(all, null)).toBe('u2');
    expect(resolveLeaf([], 'x')).toBeNull();
  });
  it('still opens a conversation whose messages point at each other in a loop (damaged data)', () => {
    const loop = [rec('x', 'y', 'user', 'a', 1), rec('y', 'x', 'assistant', 'b', 2)];
    expect(pathToLeaf(new Map(loop.map((m) => [m.id, m])), 'y').map((m) => m.id)).toEqual(['x', 'y']);
    expect(['x', 'y']).toContain(deepestLatestLeaf(loop, 'x'));
    expect(['x', 'y']).toContain(resolveLeaf(loop, 'gone'));
  });
});

describe('applyEvent', () => {
  it('builds parts per block and applies usage and done', () => {
    const m = rec('x', null, 'assistant', '', 0, { parts: [], status: 'streaming' });
    const b = {};
    applyEvent(m, { type: 'reasoning-start', index: 0 }, b);
    applyEvent(m, { type: 'reasoning-delta', index: 0, delta: 'r' }, b);
    applyEvent(m, { type: 'reasoning-end', index: 0 }, b);
    applyEvent(m, { type: 'text-start', index: 1 }, b);
    applyEvent(m, { type: 'text-delta', index: 1, delta: 'hi' }, b);
    applyEvent(m, { type: 'usage', usage: { inputTokens: 3 }, costUsd: 0.1 }, b);
    applyEvent(m, { type: 'done', reason: 'stop' }, b);
    expect(m.parts).toEqual([
      { type: 'reasoning', text: 'r', state: 'done' },
      { type: 'text', text: 'hi', state: 'streaming' }
    ]);
    expect(m.meta?.costUsd).toBe(0.1);
  });
});

describe('buildRequestMessages', () => {
  it('sends neither reasoning nor vendorState from past turns', () => {
    const h = [
      rec('u1', null, 'user', 'q', 1),
      { ...rec('a1', 'u1', 'assistant', 'ans', 2), parts: [{ type: 'reasoning' as const, text: 'think' }, { type: 'text' as const, text: 'ans' }], vendorState: { reasoning_content: 'think' }, meta: { providerId: 'p', model: 'other' } }
    ];
    const out = buildRequestMessages(h, 'sys').messages;
    expect(out[0]!.role).toBe('system');
    expect(out[2]!.parts).toEqual([{ type: 'text', text: 'ans' }]);
    expect(out[2]!.vendorState).toBeUndefined();
  });
});

describe('runAssistant', () => {
  const cfg: ProviderConfig = { ...providerConfigOf('venice')!, id: 'p' };
  const enc = new TextEncoder();
  it('applies the stream to the end and saves it', async () => {
    const t: Transport = {
      async fetch() {
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"や"}}]}\n\n'));
            c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"あ"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
            c.close();
          }
        });
        return new Response(body, { status: 200 });
      }
    };
    const draft = rec('a', 'u', 'assistant', '', 0, { parts: [], status: 'streaming' });
    let persisted = 0;
    const out = await runAssistant({
      provider: cfg,
      preset: venicePreset,
      auth: undefined,
      transport: t,
      model: 'm',
      history: [rec('u', null, 'user', 'hi', 0)],
      systemPrompt: '',
      draft,
      signal: new AbortController().signal,
      onUpdate() {},
      async persist() {
        persisted++;
      }
    });
    expect(out.parts).toEqual([{ type: 'text', text: 'やあ', state: 'done' }]);
    expect(out.status).toBe('done');
    expect(persisted).toBeGreaterThan(0);
  });
});

describe('repo + export', () => {
  it('temporary chats are not written to IndexedDB nor included in exports', async () => {
    const base = { title: 't', createdAt: 1, updatedAt: 1, currentLeafId: null, providerId: 'venice', modelId: 'm', pinned: 0 as const, tags: [] };
    await putConversation({ id: 'perm', ...base });
    await putConversation({ id: 'temp', ...base, temporary: true });
    await putMessage({ ...rec('m1', null, 'user', 'x', 1), conversationId: 'temp' });
    await putMessage({ ...rec('m2', null, 'user', 'y', 1), conversationId: 'perm' });
    expect((await listConversations()).map((c) => c.id).sort()).toEqual(['perm', 'temp']);
    expect((await listMessages('temp')).length).toBe(1);
    const ex: unknown = JSON.parse(await (await exportBackup()).text());
    expect(listOf(fieldsOf(ex).conversations).map((c) => fieldsOf(c).id)).toEqual(['perm']);
    await deleteConversation('perm');
    const r = await importAll(ex);
    expect(r.conversations).toBe(1);
    expect(r.messages).toBe(1);
  });
  it('rejects invalid files and drops dangerous parts', () => {
    expect(() => validate({ format: 'x' })).toThrow();
    const v = validate({
      format: 'nobackend-llm-client/export',
      version: 1,
      conversations: [{ id: 'c', title: 't', createdAt: 1, updatedAt: 1 }],
      messages: [{ id: 'm', conversationId: 'c', role: 'user', parts: [{ type: 'text', text: 'ok' }, { type: 'file', fileId: 'x' }] }],
      prompts: []
    });
    expect(v.messages[0]!.parts).toEqual([{ type: 'text', text: 'ok', state: 'done' }]);
  });
});

import { droppedToFit, estimateTokens, inputBudget, messageTokens } from './context';
describe('context length management', () => {
  const msg = (role: 'system' | 'user' | 'assistant', text: string, id = Math.random().toString()) => ({ id, role, parts: [{ type: 'text' as const, text }] });
  it('estimates about 1 token per Japanese char and about 1 token per 4 ASCII chars', () => {
    expect(estimateTokens('あいう')).toBe(3);
    expect(estimateTokens('abcdefgh')).toBe(2);
  });
  it('drops nothing when within the limit', () => {
    expect(droppedToFit([{ role: 'user', tokens: messageTokens(msg('user', 'こんにちは')) }], 1000)).toBe(0);
  });
  it('drops the oldest first, keeps system and the last message, and starts with a user message', () => {
    const long = 'あ'.repeat(400);
    const all = [msg('system', 'S'), msg('user', long, 'u1'), msg('assistant', long, 'a1'), msg('user', long, 'u2'), msg('assistant', long, 'a2'), msg('user', 'Q', 'u3')];
    const dropped = droppedToFit(all.map((x) => ({ role: x.role, tokens: messageTokens(x) })), 900);
    // u1 and a1 go; the rest starts with u2 and ends with u3
    expect(dropped).toBe(2);
  });
  it('drops nothing when the context length is unknown', () => {
    expect(inputBudget(undefined)).toBeNull();
    expect(inputBudget(100000, 8192)).toBeLessThan(100000);
  });
});

import { searchMessages } from '../db/repo';
describe('full-text search', () => {
  it('returns conversations whose text matches, with surrounding context', async () => {
    const base = { title: '無関係なタイトル', createdAt: 1, updatedAt: 1, currentLeafId: null, providerId: 'venice', modelId: 'm', pinned: 0 as const, tags: [] };
    await putConversation({ id: 'search-c', ...base });
    await putMessage({ ...rec('sm1', null, 'user', 'Rust の所有権について教えてください', 5), conversationId: 'search-c' });
    const hits = await searchMessages('所有権');
    const h = hits.find((x) => x.conversationId === 'search-c');
    expect(h?.snippet).toContain('所有権');
    expect(await searchMessages('存在しない語句xyz')).toEqual([]);
  });
});

import { buildTranscript, planCompaction } from './compact';
describe('compaction', () => {
  const path = () => {
    const out: MessageRecord[] = [];
    let parent: string | null = null;
    for (let i = 0; i < 10; i++) {
      const role = i % 2 === 0 ? 'user' : 'assistant';
      const m = rec(`m${i}`, parent, role, `発言${i}`, i);
      out.push(m);
      parent = m.id;
    }
    return out;
  };
  it('keeps the last 4 messages and picks a range so the kept part starts with a user message', () => {
    const plan = planCompaction(path())!;
    expect(plan.toSummarize.map((m) => m.id)).toEqual(['m0', 'm1', 'm2', 'm3', 'm4', 'm5']);
    expect(plan.coversUntilId).toBe('m5');
    expect(plan.previousSummary).toBeNull();
  });
  it('does not compact short conversations', () => {
    expect(planCompaction(path().slice(0, 4))).toBeNull();
  });
  it('replaces the summarized range with the summary when sending and does not send the compaction node itself', () => {
    const p = path();
    const node: MessageRecord = { ...rec('c1', 'm9', 'assistant', 'S', 20), role: 'system', compaction: { summary: '要約本文', coversUntilId: 'm5', count: 6 } };
    const after = rec('m10', 'c1', 'user', '続き', 21);
    const out = buildRequestMessages([...p, node, after], 'あなたは助手です').messages;
    // The system prompt as it was; the summary first with the first message sent
    expect(out[0]!.role).toBe('system');
    expect(textOf(out[0]!.parts[0])).toBe('あなたは助手です');
    expect(textOf(out[1]!.parts[0])).toContain('要約本文');
    expect(out.slice(1).map((m) => m.id)).toEqual(['m6', 'm7', 'm8', 'm9', 'm10']);
  });
  it('goes above the last question, so a regenerated answer and an edited question keep the summary', () => {
    // m0..m8, then m9 failed (too long: no text)
    const p = path();
    p[9] = { ...p[9]!, parts: [], status: 'error', error: { kind: 'context-length', message: 'too long' } };
    const other = rec('m8b', 'm7', 'user', '別の版', 9.5);
    const all = [...p, other];
    const plan = planCompaction(p)!;
    expect(plan.parentId).toBe('m7');
    const node: MessageRecord = { ...rec('c1', plan.parentId, 'assistant', 'S', 20), role: 'system', compaction: { summary: '要約本文', coversUntilId: plan.coversUntilId, count: plan.toSummarize.length } };
    const moved = moveChildren(all, plan.parentId, node.id);
    // Every version of the last question goes under the summary, which is not one of their versions
    expect(moved.map((m) => [m.id, m.parentId])).toEqual([
      ['m8', 'c1'],
      ['m8b', 'c1']
    ]);
    const tree = [...all.filter((m) => !moved.some((x) => x.id === m.id)), node, ...moved];
    const regenerated = rec('m9b', 'm8', 'assistant', '答え', 21);
    const edited = rec('m8c', 'c1', 'user', '直した質問', 22);
    const byId = new Map([...tree, regenerated, edited].map((m) => [m.id, m]));
    for (const leaf of ['m9', 'm9b', 'm8b', 'm8c']) expect(pathToLeaf(byId, leaf).map((m) => m.id)).toContain('c1');
    const sent = buildRequestMessages(pathToLeaf(byId, 'm8'), '').messages;
    expect(textOf(sent[0]!.parts[0])).toContain('要約本文');
    expect(sent.map((m) => m.id)).toEqual(['m4', 'm5', 'm6', 'm7', 'm8']);
  });
  it('goes above the last question after an answer that did not fail too', () => {
    const plan = planCompaction([...path(), rec('m10', 'm9', 'user', 'q', 10), rec('m11', 'm10', 'assistant', 'a', 11)])!;
    expect(plan.parentId).toBe('m9');
  });
  it('a second compaction re-summarizes including the previous summary', () => {
    const p = path();
    const node: MessageRecord = { ...rec('c1', 'm9', 'assistant', 'S', 20), role: 'system', compaction: { summary: '前回の要約', coversUntilId: 'm5', count: 6 } };
    const more = [rec('m10', 'c1', 'user', 'a', 21), rec('m11', 'm10', 'assistant', 'b', 22), rec('m12', 'm11', 'user', 'c', 23), rec('m13', 'm12', 'assistant', 'd', 24)];
    const plan = planCompaction([...p, node, ...more])!;
    expect(plan.previousSummary).toBe('前回の要約');
    expect(plan.toSummarize[0]!.id).toBe('m6');
    expect(buildTranscript(plan)).toContain('前回の要約');
  });
});

describe('resending reasoning', () => {
  const h = [
    rec('u1', null, 'user', 'q', 1),
    { ...rec('a1', 'u1', 'assistant', '', 2), parts: [{ type: 'reasoning' as const, text: 'think' }, { type: 'text' as const, text: 'ans' }], meta: { providerId: 'p', model: 'm' } }
  ];
  const reasoningOf = (o: Parameters<typeof buildRequestMessages>[2]) => buildRequestMessages(h, '', o).messages[1]!.parts.filter((p) => p.type === 'reasoning');
  it('does not send by default (off)', () => {
    expect(reasoningOf({ providerId: 'p', model: 'm' })).toEqual([]);
  });
  it('when on, sends for the same model but not for a different one', () => {
    expect(reasoningOf({ resendReasoning: true, providerId: 'p', model: 'm' })).toEqual([{ type: 'reasoning', text: 'think' }]);
    expect(reasoningOf({ resendReasoning: true, providerId: 'p', model: 'other' })).toEqual([]);
  });
});

import type { Tool } from '../tools/types';
import { args, string } from '../tools/args';
describe('tool execution loop', () => {
  const cfg: ProviderConfig = { ...providerConfigOf('venice')!, id: 'p' };
  const enc = new TextEncoder();
  const sseBody = (chunks: unknown[]) =>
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
  const toolCall = (q: string) => [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c-' + q, function: { name: 'echo', arguments: JSON.stringify({ q }) } }] }, finish_reason: 'tool_calls' }] }];
  const answer = (t: string) => [{ choices: [{ delta: { content: t }, finish_reason: 'stop' }] }];
  const echoArgs = args('echo', { q: string() });
  const echo: Tool<{ q: string }> = {
    name: 'echo',
    label: 'echo',
    description: 'echo',
    parameters: echoArgs.schema,
    risk: 'read',
    summarize: (i) => i.q,
    prepare: echoArgs.parse,
    execute: async (i) => ({ content: `結果:${i.q}`, sources: [{ url: 'https://example.com/' + i.q, title: i.q }] })
  };
  /** What the tests read of a request body: each tool's name and description, each message's role, content and called tools */
  interface Sent {
    tools: { name: string; description: string }[];
    messages: { role: string; content: unknown; calls: string[] }[];
  }
  const functionOf = (v: unknown) => fieldsOf(fieldsOf(v).function);
  const parseSent = (raw: unknown): Sent => {
    const b = fieldsOf(raw);
    return {
      tools: listOf(b.tools).map((t) => ({ name: stringOf(functionOf(t).name) ?? '', description: stringOf(functionOf(t).description) ?? '' })),
      messages: listOf(b.messages).map((m) => {
        const f = fieldsOf(m);
        return { role: stringOf(f.role) ?? '', content: f.content, calls: listOf(f.tool_calls).map((c) => stringOf(functionOf(c).name) ?? '') };
      })
    };
  };
  const toolResults = (body: Sent) => body.messages.filter((m) => m.role === 'tool').map((m) => m.content);
  const sentNames = (body: Sent) => body.tools.map((t) => t.name);
  const run = async (responses: unknown[][], opts: Partial<Parameters<typeof runAssistant>[0]> = {}) => {
    const raw: unknown[] = [];
    let n = 0;
    const t: Transport = {
      async fetch(_u, init) {
        raw.push(JSON.parse(String(init.body)));
        return sseBody(responses[Math.min(n++, responses.length - 1)]!);
      }
    };
    const draft = rec('a', 'u', 'assistant', '', 0, { parts: [], status: 'streaming' });
    const out = await runAssistant({
      provider: cfg,
      preset: venicePreset,
      auth: undefined,
      transport: t,
      model: 'm',
      history: [rec('u', null, 'user', '調べて', 0)],
      systemPrompt: '',
      draft,
      signal: new AbortController().signal,
      onUpdate() {},
      async persist() {},
      tools: [echo],
      toolContext: { transport: t, authFor: () => undefined },
      permissionFor: () => 'allow',
      ...opts
    });
    return { out, bodies: raw.map(parseSent), raw };
  };

  it('tool call → execute → final answer with the result (2 steps)', async () => {
    const { out, bodies } = await run([toolCall('猫'), answer('猫は可愛い[1]')]);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]!.tools[0]!.name).toBe('echo');
    // The second request contains the assistant's tool_calls and the tool result
    expect(bodies[1]!.messages.some((m) => m.role === 'assistant' && m.calls[0] === 'echo')).toBe(true);
    expect(toolResults(bodies[1]!)[0]).toBe('結果:猫');
    expect(out.status).toBe('done');
    expect(out.parts.some((p) => p.type === 'source' && p.url === 'https://example.com/猫')).toBe(true);
    expect(out.parts.filter((p) => p.type === 'text').map((p) => p.text).join('')).toBe('猫は可愛い[1]');
  });

  it('is still being written while a call plans, and a stop reaches the plan', async () => {
    const ctrl = new AbortController();
    const shown: string[] = [];
    const planner: Tool = {
      ...echo,
      asksAfterPlan: () => false,
      plan: async (_i, ctx) => {
        ctrl.abort();
        return ctx?.signal.aborted;
      }
    };
    const { out } = await run([toolCall('a')], { tools: [planner], signal: ctrl.signal, onUpdate: (m) => shown.push(m.status) });
    expect(new Set(shown.slice(0, -1))).toEqual(new Set(['streaming']));
    expect(out.status).toBe('aborted');
    expect(out.parts.find((p) => p.type === 'tool')).toMatchObject({ state: 'input-available' });
  });

  it('dynamicTools: adds tools from the next step based on the result of the previous step', async () => {
    const extra: Tool = { ...echo, name: 'extra', label: 'extra' };
    const { bodies } = await run([toolCall('a'), answer('ok')], {
      dynamicTools: (turn) => (turn.parts.some((p) => p.type === 'tool' && p.state === 'output-available') ? [extra] : [])
    });
    expect(sentNames(bodies[0]!)).toEqual(['echo']);
    expect(sentNames(bodies[1]!)).toEqual(['echo', 'extra']);
  });

  describe('deferred tools', () => {
    const ran: string[] = [];
    const mover: Tool<{ q: string }> = { ...echo, name: 'mover', label: 'mover', deferred: 'Moves things.', execute: async (i) => (ran.push(i.q), { content: 'moved' }) };
    const callOf = (name: string, args: unknown) => [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c-' + name, function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }] }];

    it('sends one only once loaded, from the next step on and in later answers', async () => {
      ran.length = 0;
      const { out, bodies } = await run([callOf('load_tools', { names: ['mover'] }), callOf('mover', { q: 'a' }), answer('ok')], { tools: [echo, mover] });
      expect(bodies.map(sentNames)).toEqual([
        ['echo', 'load_tools'],
        ['echo', 'load_tools', 'mover'],
        ['echo', 'load_tools', 'mover']
      ]);
      expect(bodies[0]!.tools[1]!.description).toContain('- mover: Moves things.');
      expect(toolResults(bodies[1]!)[0]).toBe('Loaded for the rest of the conversation, to call from your next step on:\n- mover: Moves things.');
      expect(ran).toEqual(['a']);
      // The next answer of the conversation (or a reload) reads it from the messages
      const later = await run([answer('ok')], { tools: [echo, mover], history: [rec('u', null, 'user', 'q', 0), out, rec('u2', 'a', 'user', 'again', 2)] });
      expect(sentNames(later.bodies[0]!)).toEqual(['echo', 'load_tools', 'mover']);
    });

    it('runs one called without loading when its arguments fit, and loads it by that call', async () => {
      ran.length = 0;
      const { bodies } = await run([callOf('mover', { q: 'b' }), answer('ok')], { tools: [echo, mover] });
      expect(ran).toEqual(['b']);
      expect(toolResults(bodies[1]!)[0]).toBe('moved');
      expect(sentNames(bodies[1]!)).toEqual(['echo', 'load_tools', 'mover']);
    });

    it('refuses a name that is not a deferred tool it may use, listing those', async () => {
      const { bodies } = await run([callOf('load_tools', { names: ['delete_all'] }), answer('ok')], { tools: [echo, mover] });
      expect(toolResults(bodies[1]!)[0]).toBe('The tool failed: Parameter "names[0]" must be one of: "mover".');
      expect(sentNames(bodies[1]!)).toEqual(['echo', 'load_tools']);
    });
  });

  it('returns output-denied to the model and continues when approval is denied', async () => {
    const asked: unknown[] = [];
    const { out, bodies } = await run([toolCall('犬'), answer('検索できませんでした')], {
      permissionFor: (_tool, input) => (asked.push(input), 'ask'),
      requestApproval: async () => ({ approved: false, reason: '不要' })
    });
    const tool = out.parts.find((p) => p.type === 'tool');
    expect(tool?.state).toBe('output-denied');
    expect(asked).toEqual([{ q: '犬' }]);
    expect(toolResults(bodies[1]!)[0]).toBe('The user denied running this tool. 不要');
  });

  it("tells the model the tool's note on a denied call, before the user's reason", async () => {
    const noted: Tool<{ q: string }> = { ...echo, deniedNote: () => 'Nothing was installed.' };
    const { bodies } = await run([toolCall('犬'), answer('ok')], { tools: [noted], permissionFor: () => 'ask', requestApproval: async () => ({ approved: false, reason: '不要' }) });
    expect(toolResults(bodies[1]!)[0]).toBe('The user denied running this tool. Nothing was installed. 不要');
  });

  it("asks with what the tool's plan says the call will do, and refuses without asking a call its plan says can only fail", async () => {
    const planned: Tool<{ q: string }> = {
      ...echo,
      plan: async (i) => {
        if (i.q === '壊す') throw new Error('It would break the file.');
        return { change: i.q };
      }
    };
    const plans: unknown[] = [];
    const { out, bodies } = await run([toolCall('犬'), toolCall('壊す'), answer('ok')], {
      tools: [planned],
      permissionFor: () => 'ask',
      requestApproval: async (req) => (plans.push(req.plan), { approved: true })
    });
    expect(plans).toEqual([{ change: '犬' }]);
    const tools = out.parts.filter((p) => p.type === 'tool');
    expect(tools.map((p) => p.state)).toEqual(['output-available', 'output-error']);
    expect(toolResults(bodies[2]!).at(-1)).toBe('The tool failed: It would break the file.');
  });

  it('gives the model tool errors and denials in English whatever the UI language, and the card the UI language', async () => {
    const blocked: Tool = { ...echo, name: 'blocked', label: 'blocked' };
    const calls = [{ choices: [{ delta: { tool_calls: [['nope', '{}'], ['blocked', '{"q":""}'], ['web_search', '{"query":""}'], ['echo', '{"q":']].map(([name, args], index) => ({ index, id: 'c' + index, function: { name, arguments: args } })) }, finish_reason: 'tool_calls' }] }];
    const inLang = async (lang: 'ja' | 'en') => {
      setLang(lang);
      try {
        return await run([calls, answer('ok')], { tools: [echo, blocked, webSearchTool], permissionFor: (tool) => (tool.name === 'blocked' ? 'deny' : 'allow') });
      } finally {
        setLang('ja');
      }
    };
    const ja = await inLang('ja');
    const en = await inLang('en');
    expect(ja.raw[1]).toEqual(en.raw[1]);
    expect(toolResults(en.bodies[1]!)).toEqual([
      'The tool failed: The tool "nope" is not available.',
      'The user denied running this tool. This tool is blocked in settings.',
      expect.stringMatching(/^The tool failed: The search query \(query\) is empty\./),
      expect.stringMatching(/^The tool failed: Could not parse the arguments: /)
    ]);
    const cards = ja.out.parts.filter((p) => p.type === 'tool');
    expect(cards.map((p) => p.error ?? p.approval?.reason)).toEqual([
      'ツール「nope」は使えません。',
      '設定でこのツールは禁止されています。',
      expect.stringContaining('検索'),
      expect.stringMatching(/^引数を解析できませんでした: /)
    ]);
  });

  it('runs no call whose arguments do not fit the tool\'s parameters, and tells the model what was wrong', async () => {
    const ran: string[] = [];
    const counted: Tool<{ q: string }> = { ...echo, execute: async (i) => (ran.push(i.q), { content: 'ok' }) };
    const args = ['{"q":"a","name":"x"}', '{}', '{"q":1}', '{"q":"b"}'];
    const calls = [{ choices: [{ delta: { tool_calls: args.map((a, index) => ({ index, id: 'c' + index, function: { name: 'echo', arguments: a } })) }, finish_reason: 'tool_calls' }] }];
    const { bodies } = await run([calls, answer('ok')], { tools: [counted] });
    expect(ran).toEqual(['b']);
    expect(toolResults(bodies[1]!)).toEqual([
      'The tool failed: Unknown parameter "name". echo takes: q (required).',
      'The tool failed: Missing required parameter "q".',
      'The tool failed: Parameter "q" must be a string.',
      'ok'
    ]);
  });

  it('gives the model the stored text of a failure stored without its English one', () => {
    const msgs = buildRequestMessages(
      [
        rec('u', null, 'user', 'q', 0),
        rec('a', 'u', 'assistant', '', 1, { parts: [{ type: 'tool', toolCallId: 'c', name: 'echo', argsText: '{}', state: 'output-error', error: '失敗' }] })
      ],
      ''
    ).messages;
    expect(toOpenAIMessages(msgs).find((m) => m.role === 'tool')?.content).toBe('The tool failed: 失敗');
  });

  it('gives every call of a stopped answer a result in a later turn: it did not run, or did not finish', () => {
    const call = (id: string, state: 'input-available' | 'approval-requested'): Part => ({ type: 'tool', toolCallId: id, name: 'echo', argsText: '{}', input: {}, state });
    const msgs = buildRequestMessages(
      [
        rec('u', null, 'user', 'q', 0),
        rec('a', 'u', 'assistant', '', 1, { status: 'aborted', parts: [call('c1', 'input-available'), call('c2', 'approval-requested')] }),
        rec('u2', 'a', 'user', 'go on', 2)
      ],
      ''
    ).messages;
    const said = ['The answer was stopped before this call finished, so whether it ran is unknown.', 'The tool did not run: the answer was stopped before it did.'];
    // Each provider refuses a call without a result, so every call gets one
    expect(toOpenAIMessages(msgs).filter((m) => m.role === 'tool').map((m) => m.content)).toEqual(said);
    expect(toAnthropic(msgs).messages[2]!.content.map(fieldsOf).filter((b) => b.type === 'tool_result').map((b) => [b.tool_use_id, b.content, b.is_error])).toEqual([['c1', said[0], true], ['c2', said[1], true]]);
    const responses = toGemini(msgs).contents[2]!.parts.flatMap((p) => {
      const r = fieldsOf(p).functionResponse;
      return r ? [fieldsOf(r).response] : [];
    });
    expect(responses).toEqual([{ error: said[0] }, { error: said[1] }]);
  });

  it('tells the model a call the user stopped was stopped by the user, whatever the tool threw then', async () => {
    const ctrl = new AbortController();
    const waits: Tool<{ q: string }> = {
      ...echo,
      execute: (_i, ctx) =>
        new Promise((_r, reject) => {
          ctx.signal.addEventListener('abort', () => reject(new Error('The fetch was cut off.')));
          ctrl.abort();
        })
    };
    const { out } = await run([toolCall('a')], { tools: [waits], signal: ctrl.signal });
    const call = out.parts.find((p) => p.type === 'tool');
    expect(out.status).toBe('aborted');
    expect([call?.state, call?.modelError]).toEqual(['output-error', 'Stopped by the user.']);
  });

  describe('calls of one step that may run at the same time', () => {
    const callsOf = (...calls: [string, unknown][]) => [
      { choices: [{ delta: { tool_calls: calls.map(([name, args], index) => ({ index, id: `c${index}`, function: { name, arguments: JSON.stringify(args) } })) }, finish_reason: 'tool_calls' }] }
    ];
    /** A tool that takes ms of the clock, logging when each call starts and ends */
    const slow = (name: string, log: string[], extra: Partial<Tool<{ q: string }>> = {}): Tool<{ q: string }> => ({
      ...echo,
      name,
      label: name,
      parallel: true,
      execute: (i, ctx) =>
        new Promise((resolve, reject) => {
          log.push(`start ${i.q}`);
          const timer = setTimeout(() => (log.push(`end ${i.q}`), resolve({ content: `read ${i.q}` })), Number(i.q.split(':')[1] ?? 1000));
          ctx.signal.addEventListener('abort', () => (clearTimeout(timer), reject(new Error('cut off'))));
        }),
      ...extra
    });
    afterEach(() => vi.useRealTimers());

    it('takes as long as the slowest of three reads, not their sum, and gives the results in the order called', async () => {
      vi.useFakeTimers();
      const log: string[] = [];
      const read = slow('read', log);
      const done = run([callsOf(['read', { q: 'a:300' }], ['read', { q: 'b:100' }], ['read', { q: 'c:200' }]), answer('ok')], { tools: [read] });
      await vi.advanceTimersByTimeAsync(300);
      const { out, bodies } = await done;
      expect(log).toEqual(['start a:300', 'start b:100', 'start c:200', 'end b:100', 'end c:200', 'end a:300']);
      expect(toolResults(bodies[1]!)).toEqual(['read a:300', 'read b:100', 'read c:200']);
      const tools = out.parts.filter((p) => p.type === 'tool');
      expect(tools.map((p) => p.endedAt! - p.startedAt!)).toEqual([300, 100, 200]);
      expect(Math.max(...tools.map((p) => p.endedAt!)) - Math.min(...tools.map((p) => p.startedAt!))).toBe(300);
    });

    it('runs any other call after the ones before it end, and the ones after it once it ends', async () => {
      vi.useFakeTimers();
      const log: string[] = [];
      const read = slow('read', log);
      const save = slow('save', log, { parallel: undefined, risk: 'write' });
      const asked: string[] = [];
      const done = run([callsOf(['read', { q: 'a:100' }], ['read', { q: 'b:100' }], ['save', { q: 's:100' }], ['read', { q: 'c:100' }], ['read', { q: 'd:100' }]), answer('ok')], {
        tools: [read, save],
        permissionFor: (tool) => (tool.name === 'save' ? 'ask' : 'allow'),
        requestApproval: async (req) => (asked.push(`${String(fieldsOf(req.input).q)} after ${log.length} events`), { approved: true })
      });
      await vi.advanceTimersByTimeAsync(300);
      const { bodies } = await done;
      expect(asked).toEqual(['s:100 after 4 events']);
      expect(log).toEqual(['start a:100', 'start b:100', 'end a:100', 'end b:100', 'start s:100', 'end s:100', 'start c:100', 'start d:100', 'end c:100', 'end d:100']);
      expect(toolResults(bodies[1]!)).toEqual(['read a:100', 'read b:100', 'read s:100', 'read c:100', 'read d:100']);
    });

    it('asks about one call at a time when the settings ask for a tool that may run at the same time', async () => {
      vi.useFakeTimers();
      const log: string[] = [];
      let open = 0;
      let most = 0;
      const done = run([callsOf(['read', { q: 'a:100' }], ['read', { q: 'b:100' }]), answer('ok')], {
        tools: [slow('read', log)],
        permissionFor: () => 'ask',
        requestApproval: async () => {
          most = Math.max(most, ++open);
          await new Promise((r) => setTimeout(r, 50));
          open--;
          return { approved: true };
        }
      });
      await vi.advanceTimersByTimeAsync(300);
      await done;
      expect(most).toBe(1);
      expect(log).toEqual(['start a:100', 'end a:100', 'start b:100', 'end b:100']);
    });

    it('stops every call that runs when the user stops, each with a result saying so', async () => {
      vi.useFakeTimers();
      const ctrl = new AbortController();
      const done = run([callsOf(['read', { q: 'a:1000' }], ['read', { q: 'b:1000' }], ['read', { q: 'c:1000' }])], { tools: [slow('read', [])], signal: ctrl.signal });
      await vi.advanceTimersByTimeAsync(100);
      ctrl.abort();
      const { out, bodies } = await done;
      expect(bodies).toHaveLength(1);
      expect(out.status).toBe('aborted');
      expect(out.parts.filter((p) => p.type === 'tool').map((p) => [p.state, p.modelError])).toEqual(Array(3).fill(['output-error', 'Stopped by the user.']));
    });

    it('still stops on the third same call, made in one step', async () => {
      const { out, bodies } = await run([callsOf(['read', { q: 'x:0' }], ['read', { q: 'x:0' }], ['read', { q: 'x:0' }])], { tools: [slow('read', [])] });
      expect(bodies).toHaveLength(1);
      expect(out.parts.filter((p) => p.type === 'tool').map((p) => p.state)).toEqual(['output-available', 'output-available', 'output-error']);
    });
  });

  it('stops when the same call repeats', async () => {
    const { out, bodies } = await run([toolCall('同じ')]);
    expect(bodies.length).toBeLessThanOrEqual(3);
    const tools = out.parts.filter((p) => p.type === 'tool');
    expect(tools.at(-1)?.error).toContain('繰り返され');
  });

  it('stops when the model keeps making a call refused for its arguments', async () => {
    const bad = (args: string) => [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c-bad', function: { name: 'echo', arguments: args } }] }, finish_reason: 'tool_calls' }] }];
    for (const args of ['{"q":1}', '{"q":']) {
      const { out, bodies } = await run([bad(args)]);
      expect(bodies).toHaveLength(3);
      const tools = out.parts.filter((p) => p.type === 'tool');
      expect(tools.at(-2)?.modelError).not.toContain('repeated');
      expect(tools.at(-1)?.error).toContain('繰り返され');
    }
  });

  it("gives the model back its call with the user's edit, which is what ran", async () => {
    const { raw, bodies } = await run([toolCall('犬'), answer('ok')], {
      permissionFor: () => 'ask',
      requestApproval: async () => ({ approved: true, edit: { key: 'q', value: '猫' } })
    });
    const called = listOf(fieldsOf(raw[1]).messages).flatMap((m) => listOf(fieldsOf(m).tool_calls).map((c) => functionOf(c).arguments));
    expect(called).toEqual(['{"q":"猫"}']);
    expect(toolResults(bodies[1]!)).toEqual(['結果:猫']);
  });

  it('counts the same call again after a change, since reading or trying it again is then progress', async () => {
    const save: Tool<{ q: string }> = { ...echo, name: 'save', label: 'save', risk: 'write' };
    const saveCall = [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c-s', function: { name: 'save', arguments: '{"q":"x"}' } }] }, finish_reason: 'tool_calls' }] }];
    // check, save, check, save, check: the third check is not a repeat
    const { out } = await run([toolCall('同じ'), saveCall, toolCall('同じ'), saveCall, toolCall('同じ'), answer('ok')], { tools: [echo, save] });
    const tools = out.parts.filter((p) => p.type === 'tool');
    expect(tools).toHaveLength(5);
    expect(tools.every((p) => p.state === 'output-available')).toBe(true);
  });

  it('measures how long the output took to arrive, from its first piece to its last, without the wait before it', async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const pieces = [{ delta: { role: 'assistant' } }, { delta: { reasoning_content: 'a' } }, { delta: { content: 'b' } }, { delta: {}, finish_reason: 'stop' }];
    const t: Transport = {
      fetch: async () =>
        new Response(
          new ReadableStream({
            async start(c) {
              const say = (x: unknown) => c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(x)}\n\n`));
              for (const p of pieces) {
                say({ choices: [p] });
                await new Promise((r) => setTimeout(r, 40));
              }
              say({ choices: [], usage: { prompt_tokens: 1, completion_tokens: 2 } });
              c.close();
            }
          })
        )
    };
    const done = run([], { transport: t, tools: [] });
    await vi.advanceTimersByTimeAsync(4 * 40);
    // One wait of the four
    expect((await done).out.meta?.usage?.outputMs).toBe(40);
  });

  it('stops at the step limit, and goes on from there on the same message with the usage adding up', async () => {
    const used = (chunks: unknown[]) => [...chunks, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 }, cost: { usd: 0.01 } }];
    const first = await run([used(toolCall('a')), used(toolCall('b'))], { maxSteps: 2 });
    expect(first.bodies).toHaveLength(2);
    expect(first.out.status).toBe('done');
    expect(first.out.meta).toMatchObject({ finishReason: 'limit', usage: { inputTokens: 20, outputTokens: 4 }, costUsd: 0.02 });
    const before = structuredClone(first.out.parts);

    const next = await run([used(toolCall('c')), used(answer('できた'))], { maxSteps: 2, draft: structuredClone(first.out) });
    // The first request sends the steps so far once each, with their results, and asks for the next
    expect(toolResults(next.bodies[0]!)).toEqual(['結果:a', '結果:b']);
    expect(toolResults(next.bodies[1]!)).toEqual(['結果:a', '結果:b', '結果:c']);
    expect(next.out.parts.slice(0, before.length)).toEqual(before);
    expect(next.out.parts.filter((p) => p.type === 'step-start')).toHaveLength(3);
    expect(next.out.parts.filter((p) => p.type === 'tool').map((p) => fieldsOf(p.input).q)).toEqual(['a', 'b', 'c']);
    expect(next.out.parts.at(-1)).toMatchObject({ type: 'text', text: 'できた' });
    expect(next.out.meta?.finishReason).toBe('stop');
    expect(next.out.meta).toMatchObject({ usage: { inputTokens: 40, outputTokens: 8 } });
    expect(next.out.meta?.costUsd).toBeCloseTo(0.04);
  });

  it('ends after a step’s results when the user’s next message waits, and can go on from there', async () => {
    const waits = [false, true];
    const first = await run([toolCall('a'), toolCall('b'), answer('no')], { followed: () => !!waits.shift(), maxSteps: 2, notices: async () => ({}) });
    // At the last step too: the message goes on, not the limit
    expect(first.bodies).toHaveLength(2);
    expect(first.out).toMatchObject({ status: 'done', meta: { finishReason: 'followed' } });
    expect(first.out.parts.flatMap((p) => (p.type === 'tool' ? [p.state] : []))).toEqual(['output-available', 'output-available']);
    // The message taken back: the answer goes on as one stopped at the limit does
    const next = await run([answer('できた')], { draft: continuable(first.out) ?? undefined });
    expect(toolResults(next.bodies[0]!)).toEqual(['結果:a', '結果:b']);
    // An answer that ends with no call has nothing to close
    expect((await run([answer('end')], { followed: () => true })).out.meta?.finishReason).toBe('stop');
  });

  describe('an answer cut off while the app was in the background', () => {
    /** A stream that sends chunks, then breaks as a dropped connection does */
    const breaks = (sent: unknown[]) => {
      const chunks = [...sent];
      return new Response(
        new ReadableStream<Uint8Array>({
          // Broken once what was sent is read: an error drops what is still queued
          pull(c) {
            const ch = chunks.shift();
            if (ch) c.enqueue(enc.encode(`data: ${JSON.stringify(ch)}\n\n`));
            else c.error(new TypeError('network error'));
          }
        }),
        { status: 200 }
      );
    };
    /** Each response in turn: chunks streamed whole, or 'breaks' after them, or an HTTP status */
    const replies = (...rs: (unknown[] | { breaks: unknown[] } | number)[]): Transport => {
      let n = 0;
      return {
        async fetch() {
          const r = rs[Math.min(n++, rs.length - 1)]!;
          if (typeof r === 'number') return new Response(JSON.stringify({ error: 'boom' }), { status: r });
          return Array.isArray(r) ? sseBody(r) : breaks(r.breaks);
        }
      };
    };
    const half = { breaks: [{ choices: [{ delta: { content: '書きか' } }] }, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c-cut', function: { name: 'echo', arguments: '{"q":' } }] } }] }] };

    it('ends with the note to go on, not an error, when its stream broke after the app was hidden', async () => {
      const { out } = await run([], { transport: replies(toolCall('a'), half), wasHidden: () => true });
      expect(out.status).toBe('error');
      expect(out.meta?.finishReason).toBe('background');
      expect(out.parts.map((p) => p.type)).toEqual(['tool', 'source', 'step-start', 'text', 'tool']);
      // The call it was writing never ran, and says so (not that its arguments did not parse)
      expect(out.parts.at(-1)).toMatchObject({ state: 'output-error', modelError: 'Not run: the app was paused in the background before this call was complete.' });
    });

    it('is an error as before when the app stayed in front, the provider answered with an error, or the user stopped it', async () => {
      const inFront = await run([], { transport: replies(toolCall('a'), half), wasHidden: () => false });
      expect([inFront.out.status, inFront.out.error?.kind]).toEqual(['error', 'network-or-cors']);
      expect(inFront.out.meta?.finishReason).not.toBe('background');
      const refused = await run([], { transport: replies(toolCall('a'), 500), wasHidden: () => true });
      expect([refused.out.status, refused.out.error?.kind]).toEqual(['error', 'server']);
      expect(refused.out.meta?.finishReason).not.toBe('background');
      const ctrl = new AbortController();
      const stopped = await run([], {
        transport: { fetch: async () => (ctrl.abort(), breaks([])) },
        signal: ctrl.signal,
        wasHidden: () => true
      });
      expect(stopped.out.status).toBe('aborted');
      expect(stopped.out.meta?.finishReason).not.toBe('background');
    });

    it('goes on from its last finished step: the step it was writing is dropped and asked for again', async () => {
      const cut = (await run([], { transport: replies(toolCall('a'), half), wasHidden: () => true })).out;
      const draft = continuable(cut);
      expect(draft?.error).toBeUndefined();
      expect(draft?.parts.map((p) => p.type)).toEqual(['tool', 'source']);
      const next = await run([answer('書き終えた')], { draft: draft! });
      // Asked again from the finished step's result, with nothing of the step that was cut off
      const sent = next.bodies[0]!.messages;
      expect(sent.at(-1)).toEqual({ role: 'tool', content: '結果:a', calls: [] });
      expect(JSON.stringify(sent)).not.toContain('書きか');
      expect(next.out.status).toBe('done');
      expect(next.out.meta?.finishReason).toBe('stop');
      expect(next.out.parts.map((p) => p.type)).toEqual(['tool', 'source', 'step-start', 'text']);
      expect(next.out.parts.at(-1)).toMatchObject({ text: '書き終えた' });
      // Cut off in its first step, it is asked for again from the start
      const first = (await run([], { transport: replies(half), wasHidden: () => true })).out;
      expect(continuable(first)?.parts).toEqual([]);
    });

    it('goes on only from the step limit or the background', () => {
      const done = rec('a', 'u', 'assistant', 'x', 0, { meta: { finishReason: 'stop' } });
      expect(continuable(done)).toBeNull();
      const limit = rec('a', 'u', 'assistant', 'x', 0, { meta: { finishReason: 'limit' } });
      expect(continuable(limit)).toEqual(limit);
    });

    it('left as it is, is sent later with its finished steps, a result for each call it was writing, and where it was cut', async () => {
      const cut = (await run([], { transport: replies(toolCall('a'), half), wasHidden: () => true })).out;
      const later = toOpenAIMessages(buildRequestMessages([rec('u', null, 'user', 'q', 0), cut, rec('u2', 'a', 'user', 'go on', 2)], '').messages);
      expect(later.filter((m) => m.role === 'tool').map((m) => m.content)).toEqual(['結果:a', 'The tool failed: Not run: the app was paused in the background before this call was complete.']);
      expect(JSON.stringify(later)).toContain('This answer was cut off here: the app was paused in the background.');
    });
  });
});

import { makeFetchUrlTool, webSearchTool } from '../../features/web/tools';
describe('web tool argument validation', () => {
  it('rejects an empty query and clamps the count to 1–10', () => {
    expect(() => webSearchTool.prepare({ query: ' ' })).toThrow();
    expect(webSearchTool.prepare({ query: 'a', max_results: 99 }).max_results).toBe(10);
  });
  it('reads only plain https URLs, and only with a prompt', () => {
    const fetchUrl = makeFetchUrlTool(async () => ({ content: '' }));
    expect(() => fetchUrl.prepare({ url: 'file:///etc/passwd', prompt: 'x' })).toThrow();
    expect(() => fetchUrl.prepare({ url: 'http://example.com/', prompt: 'x' })).toThrow();
    expect(() => fetchUrl.prepare({ url: 'https://u:p@example.com/', prompt: 'x' })).toThrow();
    expect(() => fetchUrl.prepare({ url: 'https://example.com/a', prompt: ' ' })).toThrow();
    expect(fetchUrl.prepare({ url: 'https://example.com/a', prompt: 'the price' })).toEqual({ url: 'https://example.com/a', prompt: 'the price' });
    expect(fetchUrl.confirmsItself).toBe(true);
  });
});
