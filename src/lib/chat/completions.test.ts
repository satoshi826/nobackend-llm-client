import { assert, describe, expect, it } from 'vitest';
import { failedCall, NotJsonError, PageError, parseCompletionRequest, runCompletion, standInEvents, standInReply, toChatMessages, type CompletionChunk } from './completions';
import type { ChatRequest, ProviderEvent } from '../providers/types';
import { buildChatBody, toOpenAIMessages } from '../providers/openai-compatible';
import { buildAnthropicBody } from '../providers/anthropic';
import { buildGeminiBody } from '../providers/gemini';
import { venicePreset } from '../providers/presets/venice';

const user = { role: 'user', content: 'hi' };
const refused = (params: unknown) => expect(() => parseCompletionRequest(params)).toThrow(TypeError);

describe('what a page sends to nbl.chat.completions.create', () => {
  it('takes the supported parameters', () => {
    const tools = [{ type: 'function', function: { name: 'give_item', description: 'Give an item', parameters: { type: 'object', properties: { item: { type: 'string' } } } } }];
    const r = parseCompletionRequest({
      model: 'venice/m',
      messages: [user],
      temperature: 0.7,
      max_tokens: 100,
      tools,
      tool_choice: { type: 'function', function: { name: 'give_item' } },
      response_format: { type: 'json_schema', json_schema: { name: 'reply', schema: { type: 'object' }, strict: true } },
      stream: true,
      stream_options: { include_usage: true },
      // A key set to undefined counts as not given
      seed: undefined
    });
    expect(r.model).toBe('venice/m');
    expect(r.params).toEqual({ temperature: 0.7, maxTokens: 100 });
    expect(r.tools).toEqual([{ name: 'give_item', description: 'Give an item', parameters: tools[0]!.function.parameters }]);
    expect(r.toolChoice).toEqual({ name: 'give_item' });
    expect(r.responseFormat).toEqual({ type: 'json-schema', name: 'reply', schema: { type: 'object' }, strict: true });
    expect(r).toMatchObject({ stream: true, streamUsage: true });
    expect(parseCompletionRequest({ messages: [user], max_completion_tokens: 5, response_format: { type: 'json_object' } })).toMatchObject({ params: { maxTokens: 5 }, responseFormat: { type: 'json' }, stream: false });
    expect(parseCompletionRequest({ messages: [user], response_format: { type: 'text' } }).responseFormat).toBeUndefined();
  });

  it('refuses what it does not support with a TypeError that names it', () => {
    expect(() => parseCompletionRequest({ messages: [user], top_p: 0.9 })).toThrow(/top_p is not supported/);
    expect(() => parseCompletionRequest({ messages: [user], tools: [{ type: 'function', function: { name: 'f', strict: true } }] })).toThrow(/tools\[0\]\.function\.strict is not supported/);
    expect(() => parseCompletionRequest({ messages: [{ role: 'user', content: 'a', name: 'bob' }] })).toThrow(/messages\[0\]\.name is not supported/);
    expect(() => parseCompletionRequest({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:' } }] }] })).toThrow(/messages\[0\]\.content\[0\] is an image/);
    refused('not an object');
    refused({ messages: [] });
    refused({ messages: [user], temperature: 3 });
    refused({ messages: [user], max_tokens: 0 });
    refused({ messages: [user], max_tokens: 5, max_completion_tokens: 5 });
    refused({ messages: [user], stream: 'yes' });
    refused({ messages: [user], stream_options: { include_usage: true } });
    refused({ messages: [user], tool_choice: 'auto' });
    refused({ messages: [user], tools: [{ type: 'function', function: { name: 'f' } }], tool_choice: { type: 'function', function: { name: 'g' } } });
    refused({ messages: [user], tools: [{ type: 'function', function: { name: 'has space' } }] });
    refused({ messages: [user], response_format: { type: 'json_schema', json_schema: { name: 'x' } } });
    refused({ messages: [user], model: 3 });
    refused({ messages: [{ role: 'function', content: 'x' }] });
  });

  it('turns messages into the app\'s, a tool call with the tool message that answers it', () => {
    const call = { id: 'call_1', type: 'function', function: { name: 'give_item', arguments: '{"item":"apple"}' } };
    const messages = toChatMessages([
      { role: 'system', content: 'You are a witch.' },
      { role: 'developer', content: [{ type: 'text', text: 'Stay in character.' }] },
      user,
      { role: 'assistant', content: null, tool_calls: [call] },
      { role: 'tool', tool_call_id: 'call_1', content: 'given' },
      { role: 'assistant', content: 'Here you are.' }
    ]);
    expect(messages.map((m) => m.role)).toEqual(['system', 'system', 'user', 'assistant', 'assistant']);
    expect(messages[3]!.parts).toEqual([{ type: 'tool', toolCallId: 'call_1', name: 'give_item', argsText: '{"item":"apple"}', input: { item: 'apple' }, state: 'output-available', modelOutput: 'given' }]);
    // And back out as Chat Completions messages, the same as the page sent them
    expect(toOpenAIMessages(messages)).toEqual([
      { role: 'system', content: 'You are a witch.' },
      { role: 'system', content: 'Stay in character.' },
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: '', tool_calls: [call] },
      { role: 'tool', tool_call_id: 'call_1', content: 'given' },
      { role: 'assistant', content: 'Here you are.' }
    ]);
    expect(() => toChatMessages([user, { role: 'assistant', content: null, tool_calls: [call] }])).toThrow(/call_1.*no tool message/);
    expect(() => toChatMessages([user, { role: 'tool', tool_call_id: 'call_9', content: 'x' }])).toThrow(/answers no tool call/);
    expect(() => toChatMessages([user, { role: 'assistant', content: null }])).toThrow(TypeError);
  });

  it('gives an answer that called tools back with the reasoning the app kept of it', () => {
    const reasoning = [{ type: 'reasoning' as const, text: 'think', signature: { provider: 'anthropic', value: 'sig' } }];
    const call = { id: 'call_1', type: 'function', function: { name: 'f', arguments: '{}' } };
    const [, answer] = toChatMessages([user, { role: 'assistant', content: 'ok', tool_calls: [call] }, { role: 'tool', tool_call_id: 'call_1', content: 'done' }], (id) => (id === 'call_1' ? { reasoning, vendorState: { providerContent: { provider: 'gemini', content: [] } } } : undefined));
    expect(answer!.parts.map((p) => p.type)).toEqual(['reasoning', 'text', 'tool']);
    expect(answer!.vendorState).toEqual({ providerContent: { provider: 'gemini', content: [] } });
  });
});

describe('the adapters\' requests for tool_choice and response_format', () => {
  const req = (o: Partial<ChatRequest>): ChatRequest => ({ model: 'm', messages: [{ id: 'u', role: 'user', parts: [{ type: 'text', text: 'hi' }] }], tools: [{ name: 'f', description: '', parameters: {} }], signal: new AbortController().signal, ...o });
  const schema = { type: 'object', properties: { mood: { type: 'string' } } };

  it('sends them as Chat Completions takes them', () => {
    expect(buildChatBody(venicePreset, req({ toolChoice: 'required', responseFormat: { type: 'json' } }))).toMatchObject({ tool_choice: 'required', response_format: { type: 'json_object' } });
    expect(buildChatBody(venicePreset, req({ toolChoice: { name: 'f' }, responseFormat: { type: 'json-schema', name: 'r', schema } }))).toMatchObject({
      tool_choice: { type: 'function', function: { name: 'f' } },
      response_format: { type: 'json_schema', json_schema: { name: 'r', schema } }
    });
  });

  it('sends a schema to Anthropic as structured output, and any JSON as an instruction', () => {
    expect(buildAnthropicBody(req({ toolChoice: 'required', responseFormat: { type: 'json-schema', name: 'r', schema } }))).toMatchObject({ tool_choice: { type: 'any' }, output_config: { format: { type: 'json_schema', schema } } });
    expect(buildAnthropicBody(req({ toolChoice: { name: 'f' } })).tool_choice).toEqual({ type: 'tool', name: 'f' });
    const json = buildAnthropicBody(req({ toolChoice: 'none', responseFormat: { type: 'json' } }));
    expect(json.tool_choice).toEqual({ type: 'none' });
    expect(json.output_config).toBeUndefined();
    expect(json.system?.[0]!.text).toMatch(/one JSON object only/);
  });

  it('sends them to Gemini as its JSON output and function calling mode', () => {
    expect(buildGeminiBody(req({ toolChoice: { name: 'f' }, responseFormat: { type: 'json-schema', name: 'r', schema } }))).toMatchObject({
      generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema },
      toolConfig: { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['f'] } }
    });
    expect(buildGeminiBody(req({ toolChoice: 'none' })).toolConfig).toEqual({ functionCallingConfig: { mode: 'NONE' } });
    expect(buildGeminiBody(req({ toolChoice: 'auto', tools: [] })).toolConfig).toBeUndefined();
  });
});

async function* events(list: ProviderEvent[]) {
  yield* list;
}
const run = { id: 'chatcmpl-1', created: 100, model: 'venice/m' };

/** What a run fails with, failing the test when it does not fail with a PageError */
async function failure(p: Promise<unknown>): Promise<PageError> {
  const e: unknown = await p.then(() => undefined, (x: unknown) => x);
  if (!(e instanceof PageError)) throw new Error(`did not fail with a PageError: ${String(e)}`);
  return e;
}

describe('a completion from the adapter\'s events', () => {
  const answer: ProviderEvent[] = [
    { type: 'start' },
    { type: 'reasoning-start', index: 0 },
    { type: 'reasoning-delta', index: 0, delta: 'hmm' },
    { type: 'reasoning-end', index: 0, signature: { provider: 'anthropic', value: 'sig' } },
    { type: 'text-start', index: 1 },
    { type: 'text-delta', index: 1, delta: 'Take ' },
    { type: 'text-delta', index: 1, delta: 'this.' },
    { type: 'text-end', index: 1 },
    { type: 'tool-call-start', index: 2, toolCallId: 'call_1', name: 'give_item' },
    { type: 'tool-call-delta', index: 2, argsDelta: '{"item":' },
    { type: 'tool-call-delta', index: 2, argsDelta: '"apple"}' },
    { type: 'tool-call-end', index: 2, input: { item: 'apple' } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 }, costUsd: 0.01 },
    { type: 'done', reason: 'tool-calls' }
  ];

  it('gives the whole completion, and keeps the reasoning of an answer that called tools', async () => {
    const usages: unknown[] = [];
    const r = await runCompletion(events(answer), run, (u, cost) => (usages.push([u, cost]), cost));
    expect(r.completion).toEqual({
      ...run,
      object: 'chat.completion',
      choices: [{ index: 0, message: { role: 'assistant', content: 'Take this.', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'give_item', arguments: '{"item":"apple"}' } }] }, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost_usd: 0.01 }
    });
    expect(r.kept).toEqual({ reasoning: [{ type: 'reasoning', text: 'hmm', signature: { provider: 'anthropic', value: 'sig' } }] });
    expect(usages).toEqual([[{ inputTokens: 10, outputTokens: 5 }, 0.01]]);
  });

  it('streams the chunks, the role first, then finish_reason, then the usage when asked for', async () => {
    const chunks: CompletionChunk[] = [];
    await runCompletion(events(answer), { ...run, onChunk: (c) => chunks.push(c), usage: true });
    const head = { ...run, object: 'chat.completion.chunk' };
    expect(chunks).toEqual([
      { ...head, choices: [{ index: 0, delta: { role: 'assistant', content: 'Take ' }, finish_reason: null }] },
      { ...head, choices: [{ index: 0, delta: { content: 'this.' }, finish_reason: null }] },
      { ...head, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'give_item', arguments: '' } }] }, finish_reason: null }] },
      { ...head, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"item":' } }] }, finish_reason: null }] },
      { ...head, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"apple"}' } }] }, finish_reason: null }] },
      { ...head, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
      { ...head, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }
    ]);
    const plain: CompletionChunk[] = [];
    await runCompletion(events([{ type: 'text-delta', index: 0, delta: 'hi' }, { type: 'done', reason: 'length' }]), { ...run, onChunk: (c) => plain.push(c) });
    expect(plain.map((c) => c.choices[0]!.finish_reason)).toEqual([null, 'length']);
  });

  it('checks an answer asked for as JSON, and gives its text with the error', async () => {
    const said = (text: string): ProviderEvent[] => [{ type: 'text-delta', index: 0, delta: text }, { type: 'done', reason: 'stop' }];
    const json = { ...run, responseFormat: { type: 'json' as const } };
    expect((await runCompletion(events(said('{"mood":"calm"}')), json)).completion.choices[0]!.message.content).toBe('{"mood":"calm"}');
    const err = await failure(runCompletion(events(said('Sure! {"mood"')), json));
    assert(err instanceof NotJsonError);
    expect(err.text).toBe('Sure! {"mood"');
  });

  it('gives the cost the app knows with the usage, also in the last chunk; none when it is not known', async () => {
    const chunks: CompletionChunk[] = [];
    const r = await runCompletion(events(answer), { ...run, onChunk: (c) => chunks.push(c), usage: true }, () => 0.02);
    expect(r.completion.usage.cost_usd).toBe(0.02);
    expect(chunks.at(-1)!.usage).toEqual({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost_usd: 0.02 });
    expect((await runCompletion(events(answer), run, () => undefined)).completion.usage).not.toHaveProperty('cost_usd');
  });

  it('throws the provider\'s error with its status, code, param and words, in English, and an AbortError when it was stopped', async () => {
    const refused = { kind: 'bad-request' as const, status: 400, message: '(the UI language)', detail: "Unsupported parameter: 'temperature'.", param: 'temperature' };
    const err = await failure(runCompletion(events([{ type: 'error', error: refused }]), run));
    expect(err.message).toBe("The model call failed (bad_request, HTTP 400): Unsupported parameter: 'temperature'.");
    expect(err.fields).toEqual({ status: 400, code: 'bad_request', param: 'temperature', providerMessage: "Unsupported parameter: 'temperature'." });
    // Only what is known: no param the provider did not name, a wait it asked for
    const limited = failedCall({ kind: 'rate-limit', status: 429, message: 'x', retryAfterMs: 20_000 });
    expect(limited.message).toBe('The model call failed (rate_limit, HTTP 429). Retry after 20 s.');
    expect(limited.fields).toEqual({ status: 429, code: 'rate_limit', retryAfterMs: 20_000 });
    expect(failedCall({ kind: 'network-or-cors', message: 'x' }).fields).toEqual({ code: 'network' });
    await expect(runCompletion(events([{ type: 'error', error: { kind: 'aborted', message: 'Stopped.' } }]), run)).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('the stand-in of a tried page: replies the model gives', () => {
  const run = { id: 'chatcmpl-preview-1', created: 1, model: 'venice/m' };
  it('reads a string, an assistant message or an error as the page reads it, and nothing else', () => {
    expect(standInReply('Hi.')).toEqual({ content: 'Hi.', toolCalls: [] });
    expect(standInReply({ role: 'assistant', content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'go', arguments: '{}' } }] })).toEqual({
      content: '',
      toolCalls: [{ id: 'c', type: 'function', function: { name: 'go', arguments: '{}' } }]
    });
    expect(standInReply({ error: { code: 'rate_limit', status: 429, retryAfterMs: 1000 } })).toEqual({ error: { code: 'rate_limit', status: 429, retryAfterMs: 1000 } });
    // With the call it answers
    expect(standInReply({ for: 'summary', content: '{}' })).toEqual({ content: '{}', toolCalls: [], for: 'summary' });
    expect(standInReply({ for: 'text', error: { code: 'timeout' } })).toEqual({ error: { code: 'timeout' }, for: 'text' });
    for (const bad of [1, null, { role: 'user', content: 'x' }, { content: 3 }, { for: 'summary', text: '{}' }, { error: { code: 'nope' } }, { error: { code: 'auth', status: '401' } }, { tool_calls: [{ function: {} }] }, { for: '', content: 'x' }, { for: 3, content: 'x' }])
      expect(standInReply(bad), JSON.stringify(bad)).toBeUndefined();
  });

  it('answers as a provider would: the text in pieces, tool calls, or its failure as failedCall gives it', async () => {
    const chunks: CompletionChunk[] = [];
    const r = await runCompletion(standInEvents(standInReply('Take this apple.')!), { ...run, onChunk: (c) => chunks.push(c) });
    expect(r.completion.choices[0]).toMatchObject({ message: { content: 'Take this apple.' }, finish_reason: 'stop' });
    expect(chunks.map((c) => c.choices[0]!.delta.content ?? '')).toEqual(['Take ', 'this ', 'apple.', '']);
    const called = await runCompletion(standInEvents(standInReply({ tool_calls: [{ function: { name: 'give_item', arguments: { item: 'apple' } } }] })!), run);
    expect(called.completion.choices[0]).toMatchObject({ message: { content: null, tool_calls: [{ id: 'call_1', function: { name: 'give_item', arguments: '{"item":"apple"}' } }] }, finish_reason: 'tool_calls' });
    const err = await failure(runCompletion(standInEvents(standInReply({ error: { code: 'bad_request', status: 400, param: 'temperature', providerMessage: 'no' } })!), run));
    expect(err.message).toBe('The model call failed (bad_request, HTTP 400): no');
    expect(err.fields).toEqual({ status: 400, code: 'bad_request', param: 'temperature', providerMessage: 'no' });
  });
});
