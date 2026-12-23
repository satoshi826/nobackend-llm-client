// A conversation from the message sent to the answer, in Node, with no page: the app's logic, each feature's (logic.ts)
// included, runs without a screen. Whatever of it reaches for the document, the window or the address fails here. Only
// two things stand in for others: the provider, and the sandbox page (its shell's own code runs in this thread).
import 'fake-indexeddb/auto';
import { effect } from '@preact/signals';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { atPath } from '../lib/db/catalog';
import { readText } from '../lib/db/files';
import * as repo from '../lib/db/repo';
import type { Conversation, MessageRecord } from '../lib/db/schema';
import { fieldsOf } from '../lib/parse';
import { pendingApprovals, resolveApproval } from './approvals';
import { conversations, loadConversations } from './conversations';
import { loadFeatureSettings } from './feature-settings';
import { sendMessage } from './generation';
import { loadFeatureData, loadLaterData } from './lifecycle';
import { loadModels } from './models';
import { whenIdle } from './runs';
import { DEFAULT_SETTINGS, loadSettings } from './settings';
import { toast } from './toast';

vi.mock('../lib/sandbox/client', async (original) => {
  const { runJob } = await import('../../sandbox/shell-host');
  return {
    ...(await original<typeof import('../lib/sandbox/client')>()),
    sandboxJob: async ({ job }: { job: Parameters<typeof runJob>[0] }, { transfer: [port] }: { transfer: [MessagePort] }, answer: (d: object) => unknown) =>
      answer(await runJob(job, port, { post() {}, onNews() {} }))
  };
});

/** What the model does next, one entry a request: calls of a tool, or its last words */
let turns: (string | { name: string; args: object })[] = [];
const sse = (delta: object, reason: string) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: reason }] })}\n\ndata: [DONE]\n\n`;

beforeAll(async () => {
  // A server on this machine: the one connection that needs no key, so no vault
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url.endsWith('/v1/models')) return Response.json({ data: [{ id: 'm' }] });
    const turn = init?.method === 'POST' ? turns.shift() : undefined;
    if (turn === undefined) return new Response('{"error":{"message":"no such thing here"}}', { status: 404 });
    const body = typeof turn === 'string' ? sse({ content: turn }, 'stop') : sse({ tool_calls: [{ index: 0, id: `call-${turns.length}`, function: { name: turn.name, arguments: JSON.stringify(turn.args) } }] }, 'tool_calls');
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  });
  await Promise.all(Object.values(import.meta.glob('../features/*/logic.ts')).map((load) => load()));
  await repo.setSetting('settings', { ...DEFAULT_SETTINGS, enabledProviders: ['local'] });
  // The stored data, read as state/screen/app.ts reads it at the start
  await loadSettings();
  await Promise.all([loadFeatureSettings(), loadModels()]);
  await loadConversations();
  await loadFeatureData();
  await loadLaterData();
});
beforeEach(() => void (toast.value = null));

/** Sends a message in a chat of its own, answers what asks with `approve`, and gives the answer once it has ended */
async function answered(text: string, approve: (line: unknown) => boolean = () => true): Promise<MessageRecord | undefined> {
  const chat: Conversation = { id: repo.newId(), title: '', createdAt: 1, updatedAt: 1, currentLeafId: null, providerId: 'local', modelId: 'm', pinned: 0, tags: [] };
  const stop = effect(() => {
    for (const [id, { plan }] of Object.entries(pendingApprovals.value)) void resolveApproval(id, { approved: approve(fieldsOf(plan).command) });
  });
  expect(await sendMessage(chat, { text, attachments: [] })).toBe(true);
  await whenIdle(chat.id);
  stop();
  return repo.getMessage(conversations.value.find((c) => c.id === chat.id)?.currentLeafId ?? '');
}

it('a message is answered to its end: files written, the shell run, one deletion approved and one refused', async () => {
  turns = [
    { name: 'write_file', args: { path: '/user/trip/notes.md', content: 'one\ntwo\n' } },
    { name: 'bash', args: { command: 'cp notes.md copy.md; wc -l < copy.md' } },
    { name: 'bash', args: { command: 'rm copy.md' } },
    { name: 'bash', args: { command: 'rm notes.md' } },
    'Done.'
  ];
  const asked: unknown[] = [];
  const answer = await answered('Plan a trip', (line) => {
    asked.push(line);
    return line === 'rm copy.md';
  });
  expect(answer).toMatchObject({ status: 'done' });
  expect(answer?.parts.flatMap((p) => (p.type === 'tool' ? `${p.name}: ${p.state}` : p.type === 'text' ? p.text : []))).toEqual(['write_file: output-available', 'bash: output-available', 'bash: output-available', 'bash: output-denied', 'Done.']);
  expect(answer?.parts.flatMap((p) => (p.type === 'tool' ? (p.modelOutput ?? '') : []))[1]).toContain('2\n');
  expect(asked).toEqual(['rm copy.md', 'rm notes.md']);
  const notes = atPath('trip/notes.md');
  expect(notes && (await readText(notes.id))).toBe('one\ntwo\n');
  expect(atPath('trip/copy.md')).toBeUndefined();
  expect(toast.value).toBeNull();
});

it('an answer that failed says so in a toast', async () => {
  expect(await answered('Plan a trip')).toMatchObject({ status: 'error' });
  expect(toast.value?.kind).toBe('error');
});
