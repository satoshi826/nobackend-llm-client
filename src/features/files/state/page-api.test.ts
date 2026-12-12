import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callTurns, standInApi } from './page-api';
import { standInReply, type CompletionChunk } from '../../../lib/chat/completions';
import { fieldsOf, listOf } from '../../../lib/parse';
import { keyInfos } from '../../../state/keys';
import { models } from '../../../state/models';
import { DEFAULT_SETTINGS, settings } from '../../../state/settings';
import { EMPTY_KEY_STATUS } from '../../../lib/keys/accounts';
import type { ModelInfo } from '../../../lib/providers/types';

const model = (providerId: string, id: string, extra: Partial<ModelInfo> = {}): ModelInfo => ({ providerId, id, name: id, capabilities: {}, source: 'fetched', ...extra });

beforeEach(() => {
  keyInfos.value = { venice: { ...EMPTY_KEY_STATUS, present: true }, openai: { ...EMPTY_KEY_STATUS, present: true } };
  settings.value = { ...DEFAULT_SETTINGS, enabledProviders: ['venice', 'openai'], lastProviderId: 'venice', lastModelId: 'chat' };
  models.value = [
    model('venice', 'chat', { capabilities: { tools: true, jsonSchema: false }, contextLength: 32_768 }),
    model('openai', 'gpt-6-sol', { capabilities: { tools: true, reasoning: true } }),
    model('openai', 'gpt-4.1')
  ];
});

const served = { path: 'index.html', files: { 'data/a.json': '{"a":1}', 'img/x.png': new Blob(['png']) } };
const stand = (replies: unknown[] = []) => standInApi(served, '<p>page</p>', replies.map((r) => standInReply(r)!));
const create = async (s: ReturnType<typeof stand>, params: unknown, onChunk: (c: CompletionChunk) => void = () => {}) =>
  s.api.completions!.create(s.api.completions!.parse(params), new AbortController().signal, onChunk);
const hi = [{ role: 'user', content: 'hi' }];

describe('nbl.models()', () => {
  it('gives what the app knows a model can do, and nothing it does not, with the model of a new chat marked default', async () => {
    expect(await stand().api.models!()).toEqual([
      { id: 'venice/chat', name: 'chat', context_length: 32_768, capabilities: { tools: true, json_schema: false }, default: true },
      { id: 'openai/gpt-6-sol', name: 'gpt-6-sol', capabilities: { tools: true, reasoning: true } },
      { id: 'openai/gpt-4.1', name: 'gpt-4.1', capabilities: {} }
    ]);
  });
});

describe('the stand-in nbl of a tried page', () => {
  it('reads and lists the files the preview serves, and keeps what the page writes for the preview only', async () => {
    const s = stand();
    const files = s.api.files!;
    expect(await files.list()).toEqual(['data/a.json', 'img/x.png', 'index.html']);
    expect(await files.read('/data/a.json')).toBe('{"a":1}');
    expect(await files.read('index.html')).toBe('<p>page</p>');
    expect(await files.read('nothing.txt')).toBeNull();
    await files.write('save.json', '{}');
    expect(await files.read('save.json')).toBe('{}');
    expect(await files.list()).toContain('save.json');
    // The same refusals as a shown page's
    await expect(files.write('img/x.png', 'x')).rejects.toThrow(/not text/);
    await expect(files.write('AGENTS.md', 'x')).rejects.toThrow(/AGENTS\.md/);
    await expect(files.read('../secret.txt')).rejects.toThrow(/Not a path/);
    expect(s.calls).toEqual(['files.write save.json (2 characters, kept for this preview only)']);
  });

  it('answers create with the replies in order, as a provider would, and calls no model', async () => {
    const s = stand(['Hello there.', { error: { code: 'bad_request', status: 400, param: 'temperature', providerMessage: 'Unsupported parameter: temperature' } }]);
    expect(await create(s, { messages: hi })).toMatchObject({ object: 'chat.completion', model: 'venice/chat', choices: [{ message: { content: 'Hello there.' }, finish_reason: 'stop' }] });
    const err = await create(s, { model: 'venice/chat', messages: hi, temperature: 0.5 }).catch((e: unknown) => e);
    expect(fieldsOf(err).fields).toEqual({ status: 400, code: 'bad_request', param: 'temperature', providerMessage: 'Unsupported parameter: temperature' });
    // None left: an Error the page can show
    await expect(create(s, { messages: hi, stream: true })).rejects.toThrow('preview_page: no unused reply in nbl_replies is for "text" or for any call (2 given).');
    expect(s.calls).toEqual([
      'chat.completions.create 1 (1 message): answered with nbl_replies[0]',
      'chat.completions.create 2 (venice/chat, 1 message, temperature 0.5): threw nbl_replies[1] (bad_request)',
      'chat.completions.create 3 (1 message, stream): no unused reply in nbl_replies is for "text" or for any call (2 given), so it threw'
    ]);
    expect(s.unused()).toBeUndefined();
  });

  it('gives a call the first reply for what it asks, else the first for any call, and says which replies no call took', async () => {
    const summary = { type: 'json_schema', json_schema: { name: 'summary', schema: { type: 'object' } } };
    const s = stand([{ for: 'summary', content: '{"short":"S"}' }, '{"any":1}', { for: 'text', content: 'Plain.' }, { for: 'json_object', content: '{"a":1}' }, { for: 'tags', content: '[]' }]);
    const content = async (params: object) => fieldsOf(fieldsOf(listOf(fieldsOf(await create(s, { messages: hi, ...params })).choices)[0]).message).content;
    // A call the page did not plan for (a fallback asking the model in plain text) does not take the summary's reply
    expect(await content({})).toBe('Plain.');
    expect(await content({ response_format: summary })).toBe('{"short":"S"}');
    expect(await content({ response_format: { type: 'json_object' } })).toBe('{"a":1}');
    expect(await content({ response_format: summary })).toBe('{"any":1}');
    await expect(create(s, { messages: hi, response_format: summary })).rejects.toThrow('preview_page: no unused reply in nbl_replies is for "summary" or for any call (5 given).');
    expect(s.calls.slice(1)).toEqual([
      'chat.completions.create 2 (1 message, response_format json_schema "summary"): answered with nbl_replies[0]',
      'chat.completions.create 3 (1 message, response_format json_object): answered with nbl_replies[3]',
      'chat.completions.create 4 (1 message, response_format json_schema "summary"): answered with nbl_replies[1]',
      'chat.completions.create 5 (1 message, response_format json_schema "summary"): no unused reply in nbl_replies is for "summary" or for any call (5 given), so it threw'
    ]);
    expect(s.unused()).toBe('No call took nbl_replies[4] (for "tags").');
    expect(stand(['a', { for: 'x', content: 'b' }]).unused()).toBe('The page made no nbl.chat.completions.create call, so nbl_replies went unused.');
  });

  it('streams a reply in chunks', async () => {
    const chunks: CompletionChunk[] = [];
    expect(await create(stand(['One two.']), { messages: hi, stream: true, stream_options: { include_usage: true } }, (c) => chunks.push(c))).toBeUndefined();
    expect(chunks.map((c) => c.choices[0]?.delta.content ?? '').join('')).toBe('One two.');
    expect(chunks.at(-1)!.usage).toEqual({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 });
  });

  it('refuses up front, as a shown page’s create does, what the app knows a model does not take, and a model not listed', async () => {
    const s = stand(['unused']);
    await expect(create(s, { model: 'openai/gpt-6-sol', messages: hi, temperature: 0.2 })).rejects.toThrow(
      new TypeError('nbl.chat.completions.create: openai/gpt-6-sol takes no temperature: leave it out.')
    );
    await expect(create(s, { model: 'openai/nothing', messages: hi })).rejects.toThrow(TypeError);
    await expect(create(s, { messages: hi, top_p: 1 })).rejects.toThrow('nbl.chat.completions.create: top_p is not supported.');
    expect(s.calls).toEqual([
      'chat.completions.create 1 (openai/gpt-6-sol, 1 message, temperature 0.2): nbl.chat.completions.create: openai/gpt-6-sol takes no temperature: leave it out.',
      expect.stringMatching(/^chat\.completions\.create 2 \(openai\/nothing, 1 message\): nbl\.chat\.completions\.create: model "openai\/nothing" is not one of nbl\.models\(\)/),
      'chat.completions.create 3: nbl.chat.completions.create: top_p is not supported.'
    ]);
    // A model that does not reason takes it
    expect(await create(s, { model: 'openai/gpt-4.1', messages: hi, temperature: 0.2 })).toMatchObject({ choices: [{ message: { content: 'unused' } }] });
  });
});

describe("a shown page's model calls, at most 20 a minute", () => {
  it('wait for their turn past that, in order, and one that would wait more than the bound is not sent', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const turns = callTurns(2, 60_000);
      const signal = new AbortController().signal;
      const sent: string[] = [];
      const take = (name: string) => turns.take(signal).then(() => void sent.push(name));
      await take('a');
      await vi.advanceTimersByTimeAsync(10_000);
      await take('b');
      // Two in the minute: the third waits until the first is a minute old, the fourth until the second is
      const c = take('c');
      const d = take('d');
      await vi.advanceTimersByTimeAsync(49_000);
      expect(sent).toEqual(['a', 'b']);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(sent).toEqual(['a', 'b', 'c']);
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.all([c, d]);
      expect(sent).toEqual(['a', 'b', 'c', 'd']);
      // Stopped while it waits: an AbortError, and its turn goes back
      const stop = new AbortController();
      const e = turns.take(stop.signal).catch((err: unknown) => err);
      stop.abort();
      expect(await e).toMatchObject({ name: 'AbortError' });
      // Each call waits for the one two before it to be a minute old: past a wait of a minute, refused at once, saying why
      const f = take('f');
      const g = take('g');
      await expect(take('h')).rejects.toThrow(
        'nbl.chat.completions.create: a page may ask the model 2 times a minute at most, and this call would wait 110 s for its turn (more than 60 s), so it was not sent.'
      );
      await vi.advanceTimersByTimeAsync(60_000);
      await Promise.all([f, g]);
      expect(sent).toEqual(['a', 'b', 'c', 'd', 'f', 'g']);
    } finally {
      vi.useRealTimers();
    }
  });
});
