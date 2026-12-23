import { describe, expect, it } from 'vitest';
import { afterCompaction, buildRequestMessages, joinedText, registerMessageTransform, requestMessage, turnMessages } from './request';
import type { MessageRecord } from '../db/schema';
import type { Part } from '../providers/types';

function rec(id: string, role: MessageRecord['role'], parts: Part[], extra: Partial<MessageRecord> = {}): MessageRecord {
  return { id, conversationId: 'c', parentId: null, role, parts, createdAt: 0, status: 'done', ...extra };
}
const text = (t: string): Part => ({ type: 'text', text: t });
/** The text of a text part; a part of another kind fails the test */
function textOf(p: Part | undefined): string {
  if (p?.type !== 'text') throw new Error(`not a text part: ${JSON.stringify(p)}`);
  return p.text;
}
const compaction = (id: string, coversUntilId: string, summary: string) => rec(id, 'system', [text(summary)], { compaction: { summary, coversUntilId, count: 2 } });

describe('afterCompaction', () => {
  it('uses the last compaction on the path and keeps what comes after the range it covers', () => {
    const path = [rec('u1', 'user', [text('a')]), rec('a1', 'assistant', [text('b')]), compaction('k1', 'a1', 'first'), rec('u2', 'user', [text('c')]), rec('a2', 'assistant', [text('d')]), compaction('k2', 'a2', 'second'), rec('u3', 'user', [text('e')])];
    const { summary, rest } = afterCompaction(path);
    expect(summary).toBe('second');
    expect(rest.map((m) => m.id)).toEqual(['k2', 'u3']);
  });

  it('keeps everything when there is no compaction', () => {
    const path = [rec('u1', 'user', [text('a')])];
    expect(afterCompaction(path)).toEqual({ summary: null, rest: path });
  });
});

describe('buildRequestMessages with a summary', () => {
  it('sends the summary first with the first message, the system prompt staying as it was, and drops what it covers', () => {
    const path = [rec('u1', 'user', [text('old')]), rec('a1', 'assistant', [text('old answer')]), compaction('k', 'a1', 'SUMMARY'), rec('u2', 'user', [text('new')])];
    const out = buildRequestMessages(path, '  Be brief.  ').messages;
    expect(out.map((m) => m.id)).toEqual(['system', 'u2']);
    expect(textOf(out[0]!.parts[0])).toBe('Be brief.');
    expect(textOf(out[1]!.parts[0])).toMatch(/^<app-context>\n## Summary of the conversation so far\n[^]*SUMMARY\n<\/app-context>/);
  });

  it('sends the summary on its own before an answer that comes first, and no system message without a system prompt', () => {
    const path = [rec('u1', 'user', [text('a')]), compaction('k', 'u1', 'S'), rec('a1', 'assistant', [text('b')]), rec('u2', 'user', [text('c')])];
    const out = buildRequestMessages(path, '   ').messages;
    expect(out.map((m) => [m.id, m.role])).toEqual([['summary', 'user'], ['a1', 'assistant'], ['u2', 'user']]);
    expect(textOf(out[0]!.parts[0])).toContain('S');
    expect(buildRequestMessages([rec('u1', 'user', [text('a')])], ' ').messages.map((m) => m.role)).toEqual(['user']);
  });
});

describe('requestMessage', () => {
  it('sends only text and tool parts', () => {
    const tool: Part = { type: 'tool', toolCallId: 't', name: 'x', argsText: '{}', state: 'output-available', modelOutput: 'ok' };
    const m = rec('a', 'assistant', [{ type: 'reasoning', text: 'r' }, text('hi'), tool, { type: 'source', url: 'https://x.example' }, { type: 'file', fileId: 'b', name: 'i.png', mimeType: 'image/png' }]);
    expect(requestMessage(m)?.parts).toEqual([text('hi'), tool]);
  });

  it('sends a call of a tool the app no longer has (run_javascript) as it was, with its result', () => {
    const old: Part = { type: 'tool', toolCallId: 'r1', name: 'run_javascript', argsText: '{"code":"console.log(1 + 1)"}', input: { code: 'console.log(1 + 1)' }, state: 'output-available', modelOutput: '2' };
    const path = [rec('u', 'user', [text('add')]), rec('a', 'assistant', [{ type: 'step-start' }, old, { type: 'step-start' }, text('2')])];
    const sent = buildRequestMessages(path, '').messages;
    expect(sent.flatMap((m) => m.parts).filter((p) => p.type === 'tool')).toEqual([old]);
  });

  it('sends nothing for compaction nodes, reasoning-only answers and failed answers without text', () => {
    expect(requestMessage(compaction('k', 'x', 's'))).toBeNull();
    expect(requestMessage(rec('a', 'assistant', [{ type: 'reasoning', text: 'r' }]))).toBeNull();
    expect(requestMessage(rec('a', 'assistant', [text('')], { status: 'error' }))).toBeNull();
    expect(requestMessage(rec('a', 'assistant', [text('partial')], { status: 'error' }))?.parts).toEqual([text('partial')]);
  });

  it('sends unsigned reasoning back only when asked and only for the same provider and model', () => {
    const thought: Part = { type: 'reasoning', text: 'r' };
    const m = rec('a', 'assistant', [thought, text('x')], { meta: { providerId: 'p', model: 'm' } });
    expect(requestMessage(m, { resendReasoning: true, providerId: 'p', model: 'm' })?.parts).toEqual([thought, text('x')]);
    expect(requestMessage(m, { resendReasoning: true, providerId: 'q', model: 'm' })?.parts).toEqual([text('x')]);
    expect(requestMessage(m, { resendReasoning: false, providerId: 'p', model: 'm' })?.parts).toEqual([text('x')]);
    expect(requestMessage(m, { resendReasoning: true })?.parts).toEqual([text('x')]);
  });

  it('tells after an answer that ended early why it ended there, and nothing after one that finished', () => {
    const note = (extra: Partial<MessageRecord>) => requestMessage(rec('a', 'assistant', [text('half')], extra))?.parts.at(-1);
    expect(note({ meta: { finishReason: 'length' } })).toEqual(text('\n\n[This answer was cut off here: it reached the output length limit.]'));
    expect(note({ meta: { finishReason: 'limit' } })).toEqual(text('\n\n[This answer stopped here: it reached the limit of tool steps for one answer.]'));
    expect(note({ meta: { finishReason: 'followed' } })).toEqual(text('\n\n[This answer stopped here, unfinished: the user sent their next message while it was being written.]'));
    expect(note({ status: 'aborted' })).toEqual(text('\n\n[The user stopped this answer here.]'));
    expect(note({ status: 'aborted', meta: { finishReason: 'closed' } })).toEqual(text('\n\n[This answer was cut off here: the app was closed or reloaded.]'));
    expect(requestMessage(rec('a', 'assistant', [text('whole')], { meta: { finishReason: 'stop' } }))?.parts).toEqual([text('whole')]);
    // An answer that wrote nothing it sends is still no message
    expect(requestMessage(rec('a', 'assistant', [{ type: 'reasoning', text: 'r' }], { meta: { finishReason: 'length' } }))).toBeNull();
  });

  it('sends signed reasoning back with resendReasoning, whatever model the answer came from, a tool step\'s always, and keeps the steps apart', () => {
    const thought: Part = { type: 'reasoning', text: 'r', signature: { provider: 'anthropic', value: 'S' } };
    const tool: Part = { type: 'tool', toolCallId: 't', name: 'x', argsText: '{}', state: 'output-available', modelOutput: 'o' };
    const m = rec('a', 'assistant', [thought, tool, { type: 'step-start' }, { type: 'reasoning', text: 'unsigned' }, text('done')], { meta: { providerId: 'p', model: 'm' } });
    expect(requestMessage(m, { resendReasoning: true, providerId: 'q', model: 'other' })?.parts).toEqual([thought, tool, { type: 'step-start' }, text('done')]);
    // A tool step's was sent back while the answer was written: it stays, as it was sent; the last step's goes
    expect(requestMessage(m, { resendReasoning: false })?.parts).toEqual([thought, tool, { type: 'step-start' }, text('done')]);
    expect(requestMessage(m, { resendReasoning: false, providerId: 'p', model: 'm' })?.parts).toEqual([thought, tool, { type: 'step-start' }, text('done')]);
    // Reasoning alone is no message
    expect(requestMessage(rec('b', 'assistant', [thought, { type: 'step-start' }]), { resendReasoning: true })).toBeNull();
  });

  it('runs registered transforms once each, in registration order, and drops a message they empty', () => {
    const calls: string[] = [];
    const first = (m: MessageRecord, parts: Part[]) => {
      calls.push('first');
      return m.id === 'drop' ? [] : [text(`[${joinedText(parts)}]`)];
    };
    const second = (_m: MessageRecord, parts: Part[]) => {
      calls.push('second');
      return parts.map((p) => (p.type === 'text' ? { ...p, text: p.text + '!' } : p));
    };
    registerMessageTransform(first);
    registerMessageTransform(second);
    registerMessageTransform(first);
    expect(requestMessage(rec('u', 'user', [text('a'), text('b')]))?.parts).toEqual([text('[ab]!')]);
    expect(calls).toEqual(['first', 'second']);
    expect(requestMessage(rec('drop', 'user', [text('a')]))).toBeNull();
  });
});

describe('turnMessages', () => {
  it('turns each step with a tool call into an assistant message, carrying that step’s reasoning in its place and raw content', () => {
    const tool = (id: string): Part => ({ type: 'tool', toolCallId: id, name: 'x', argsText: '{}', state: 'output-available', modelOutput: 'r' });
    const raw: Part = { type: 'provider-content', provider: 'anthropic', content: [{ type: 'text' }] };
    const signedThought: Part = { type: 'reasoning', text: 'sealed', signature: { provider: 'anthropic', value: 'S' } };
    const msg = rec('a', 'assistant', [
      { type: 'step-start' },
      { type: 'reasoning', text: 'think ' },
      { type: 'reasoning', text: 'more' },
      signedThought,
      text('looking'),
      tool('t1'),
      { type: 'step-start' },
      raw,
      tool('t2'),
      { type: 'step-start' },
      text('final answer')
    ]);
    const out = turnMessages(msg);
    expect(out).toEqual([
      { id: 'a-s0', role: 'assistant', parts: [{ type: 'reasoning', text: 'think ' }, { type: 'reasoning', text: 'more' }, signedThought, text('looking'), tool('t1')], vendorState: undefined },
      { id: 'a-s1', role: 'assistant', parts: [tool('t2')], vendorState: { providerContent: raw } }
    ]);
  });

  it('returns nothing for a turn without tool calls', () => {
    expect(turnMessages(rec('a', 'assistant', [{ type: 'step-start' }, text('hi')]))).toEqual([]);
  });
});
