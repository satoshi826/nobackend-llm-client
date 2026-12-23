import { describe, expect, it } from 'vitest';
import type { MessageRecord } from '../db/schema';
import { fake } from '../../test-fakes';
import { buildRequestMessages } from './request';
import { droppedToFit, estimateTokens, inputBudget, messageTokens } from './context';
import type { ChatMessage, Part } from '../providers/types';

const m = (id: string, role: ChatMessage['role'], parts: Part[]): ChatMessage => ({ id, role, parts });
const text = (t: string): Part => ({ type: 'text', text: t });

describe('inputBudget', () => {
  it('is unknown without a context length', () => {
    expect(inputBudget(undefined)).toBeNull();
    expect(inputBudget(0)).toBeNull();
    expect(inputBudget(-5)).toBeNull();
  });

  it('reserves room for the output (at most 30% of the context) and keeps a 10% margin', () => {
    expect(inputBudget(100_000)).toBe(Math.floor((100_000 - 8192) * 0.9));
    expect(inputBudget(100_000, 1000)).toBe(Math.floor(99_000 * 0.9));
    expect(inputBudget(10_000, 50_000)).toBe(Math.floor(7000 * 0.9));
  });
});

describe('messageTokens', () => {
  it('counts text, reasoning sent back, tool arguments and tool results, plus a fixed overhead', () => {
    const tool: Part = { type: 'tool', toolCallId: 't', name: 'x', argsText: 'abcd', state: 'output-available', modelOutput: { ok: true } };
    const thought: Part = { type: 'reasoning', text: 'abcdefgh', signature: { provider: 'anthropic', value: 'SIG' } };
    expect(messageTokens(m('a', 'assistant', [thought, text('abcdefgh'), tool]))).toBe(4 + 2 + 2 + 1 + estimateTokens(JSON.stringify({ ok: true })));
  });
});

describe('droppedToFit', () => {
  const sized = (msgs: ChatMessage[]) => msgs.map((x) => ({ role: x.role, tokens: messageTokens(x) }));
  it('drops assistant and tool turns that would lead the history, so it starts with a user message', () => {
    const long = 'x'.repeat(400);
    const msgs = [m('s', 'system', [text('sys')]), m('u1', 'user', [text(long)]), m('a1', 'assistant', [text(long)]), m('a2', 'assistant', [text('tool turn')]), m('u2', 'user', [text('last')])];
    expect(droppedToFit(sized(msgs), 120)).toBe(3);
  });

  it('keeps the last message even when it alone is over the budget', () => {
    expect(droppedToFit(sized([m('u1', 'user', [text('a')]), m('u2', 'user', [text('y'.repeat(4000))])]), 10)).toBe(1);
  });
  it('drops down to a share of the budget when a question does not fit, and nothing more until one does not fit again', () => {
    const turns = (n: number) => Array.from({ length: n }, () => [{ role: 'user' as const, tokens: 1 }, { role: 'assistant' as const, tokens: 9 }]).flat();
    const dropped = (n: number) => droppedToFit([{ role: 'system', tokens: 10 }, ...turns(n), { role: 'user', tokens: 1 }], 100);
    expect(dropped(8)).toBe(0);
    // The tenth question passes 100 (101): four turns go, so it fits in 70 (61)
    expect(dropped(9)).toBe(8);
    // Then each question fits, dropping no more, until one does not
    expect([10, 11, 12].map(dropped)).toEqual([8, 8, 8]);
    expect(dropped(13)).toBe(16);
  });
});

describe('the tools sent with the messages', () => {
  it('count against the budget: more of the oldest messages are dropped', () => {
    const text = (id: string, role: 'user' | 'assistant') => fake<MessageRecord>({ id, role, status: 'done', parts: [{ type: 'text', text: 'x'.repeat(400) }] });
    const history = [text('q1', 'user'), text('a1', 'assistant'), text('q2', 'user')];
    expect(buildRequestMessages(history, '', { budget: 400 }).dropped).toBe(0);
    expect(buildRequestMessages(history, '', { budget: 400, tools: 200 }).dropped).toBe(2);
  });
});
