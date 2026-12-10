import { describe, expect, it } from 'vitest';
import { pruneThreshold, pruneUntil, registerRepeatable } from './prune';
import { buildRequestMessages } from './request';
import type { MessageRecord } from '../db/schema';
import type { ChatMessage, Part } from '../providers/types';

registerRepeatable('read_file');

function rec(id: string, role: MessageRecord['role'], parts: Part[]): MessageRecord {
  return { id, conversationId: 'c', parentId: null, role, parts, createdAt: 0, status: 'done' };
}
const text = (t: string): Part => ({ type: 'text', text: t });
const call = (id: string, name: string, output: string, extra: Partial<Extract<Part, { type: 'tool' }>> = {}): Part => ({
  type: 'tool',
  toolCallId: id,
  name,
  argsText: '{}',
  input: {},
  state: 'output-available',
  modelOutput: output,
  ...extra
});
/** A turn: the question, and an answer that read a file of `size` characters and wrote one */
const turn = (n: number, size: number): MessageRecord[] => [
  rec(`u${n}`, 'user', [text(`question ${n}`)]),
  rec(`a${n}`, 'assistant', [call(`r${n}`, 'read_file', 'x'.repeat(size)), call(`w${n}`, 'write_file', 'y'.repeat(size)), { type: 'step-start' }, text(`answer ${n}`)])
];
const turns = (n: number, size: number) => Array.from({ length: n }, (_, i) => turn(i + 1, size)).flat();
/** The outputs of each call sent, by its id */
const outputs = (messages: ChatMessage[]) => Object.fromEntries(messages.flatMap((m) => m.parts.flatMap((p) => (p.type === 'tool' ? [[p.toolCallId, String(p.modelOutput)]] : []))));
const left = (o: string) => o.startsWith('[Left out');

describe('leaving old tool results out', () => {
  // A budget whose threshold is 2,000 tokens; each turn sends about 1,000 (two results of 2,000 characters)
  const budget = 4000;

  it('leaves nothing out while the messages stay under the threshold', () => {
    const sent = outputs(buildRequestMessages(turns(2, 2000), '', { budget }).messages);
    expect(Object.values(sent).some(left)).toBe(false);
  });

  it('once past it, leaves out every repeatable result of all turns but the last two, at once, and keeps the rest', () => {
    const history = [...turns(3, 2000), rec('u4', 'user', [text('question 4')])];
    const sent = outputs(buildRequestMessages(history, '', { budget }).messages);
    expect(['r1', 'r2'].map((id) => left(sent[id]!))).toEqual([true, true]);
    // The answer to the question before the last is kept whole, and what changed files is never left out
    expect(left(sent.r3!)).toBe(false);
    expect(['w1', 'w2', 'w3'].some((id) => left(sent[id]!))).toBe(false);
    expect(sent.r1).toBe('[Left out to keep the conversation short: this result (2000 characters). Call read_file again if you need it; what it reads may have changed since.]');
    // The stored messages keep the results
    expect(history[1]!.parts[0]).toMatchObject({ modelOutput: 'x'.repeat(2000) });
  });

  it('builds every later request with what it left out the same, until the threshold is passed again', () => {
    const at = (n: number) => buildRequestMessages([...turns(n - 1, 2000), rec(`u${n}`, 'user', [text(`question ${n}`)])], '', { budget }).messages;
    const prunedAt = (n: number) =>
      Object.entries(outputs(at(n)))
        .filter(([, o]) => left(o))
        .map(([id]) => id);
    // Pruned at turn 4 (turns 1 and 2), then the same until the messages pass the threshold again
    expect(prunedAt(3)).toEqual([]);
    expect(prunedAt(4)).toEqual(['r1', 'r2']);
    expect(prunedAt(5)).toEqual(['r1', 'r2']);
    expect(at(5).slice(0, at(4).length)).toEqual(at(4));
    expect(prunedAt(6)).toEqual(['r1', 'r2', 'r3', 'r4']);
  });

  it('waits until it saves a quarter of the threshold', () => {
    const tokens = (role: ChatMessage['role'], n: number, saving = 0) => ({ role, tokens: n, saving });
    // Past the threshold (1,000) at the third question, but only 100 to save: kept until there is more to save
    const small = [tokens('user', 10), tokens('assistant', 600, 100), tokens('user', 10), tokens('assistant', 500), tokens('user', 10)];
    expect(pruneUntil(small, 1000)).toBe(0);
    expect(pruneUntil([...small, tokens('assistant', 500, 300), tokens('user', 10), tokens('assistant', 10), tokens('user', 10)], 1000)).toBe(6);
  });

  it('leaves out an image a result showed, and no failed call', () => {
    const image = { type: 'media' as const, fileId: 'f', name: 'a.png', mimeType: 'image/png' };
    const history = [
      rec('u1', 'user', [text('q')]),
      rec('a1', 'assistant', [call('r1', 'read_file', 'short', { modelMedia: [image] }), call('r2', 'read_file', 'x'.repeat(9000), { state: 'output-error', error: 'no' })]),
      ...turns(8, 3000),
      rec('u9', 'user', [text('q')])
    ];
    const [first] = buildRequestMessages(history, '', { budget: 20_000 }).messages.filter((m) => m.role === 'assistant');
    expect(first!.parts[0]).toMatchObject({ modelMedia: undefined });
    expect(first!.parts[0]).toHaveProperty('modelOutput', expect.stringContaining('5 characters and an image'));
    expect(first!.parts[1]).toMatchObject({ state: 'output-error' });
  });

  it('starts at half the input budget, at most 100,000 tokens, with no budget known too', () => {
    expect(pruneThreshold(10_000)).toBe(5000);
    expect(pruneThreshold(800_000)).toBe(100_000);
    expect(pruneThreshold(null)).toBe(100_000);
  });
});
