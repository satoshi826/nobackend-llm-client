import { describe, expect, it } from 'vitest';
import { ANTHROPIC_DEFAULT_MAX_TOKENS, anthropicAdapter, buildAnthropicBody, toAnthropic } from './anthropic';
import { anthropicPreset, customPreset, deepseekPreset, geminiPreset, groqPreset } from './presets/more';
import { buildChatBody, openAICompatibleAdapter, toOpenAIMessages } from './openai-compatible';
import { toGemini } from './gemini';
import { toResponsesInput } from './openai-responses';
import { buildGeminiBody } from './gemini';
import { openrouterPreset } from './presets/openrouter';
import { togetherPreset } from './presets/hosts';
import { appDirectOrigins, keyedProviderOrigins, parseCustomProviders } from './endpoints';
import { appCsp, vaultCsp } from '../../../csp.config';
import type { ChatMessage, Part, ProviderConfig, ProviderEvent, ProviderPreset, Transport } from './types';
import { accountById, providerConfigOf } from '../keys/accounts';
import { fieldsOf } from '../parse';

const enc = new TextEncoder();
function sse(events: { event?: string; data: unknown }[]): Response {
  const text = events.map((e) => `${e.event ? `event: ${e.event}\n` : ''}data: ${JSON.stringify(e.data)}\n\n`).join('');
  return new Response(new ReadableStream({ start: (c) => (c.enqueue(enc.encode(text)), c.close()) }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const msg = (role: ChatMessage['role'], parts: ChatMessage['parts'], id: string = role): ChatMessage => ({ id, role, parts });

describe('a call sent back', () => {
  it('goes back to every provider as the model sent it, not as the app prepared it to run', () => {
    // The app's prepared form adds what the model did not send (a default, an argument this conversation does not offer)
    const call: Part = { type: 'tool', toolCallId: 'c1', name: 'preview_page', argsText: '{"path":"a.html"}', input: { path: 'a.html', wait_ms: 1500, nbl_replies: [] }, state: 'output-available', modelOutput: 'ok' };
    const history = [msg('user', [{ type: 'text', text: 'x' }]), msg('assistant', [call]), msg('user', [{ type: 'text', text: 'y' }], 'u2')];
    const sent = { path: 'a.html' };
    expect(toAnthropic(history).messages[1]?.content).toContainEqual({ type: 'tool_use', id: 'c1', name: 'preview_page', input: sent });
    expect(toGemini(history).contents[1]?.parts).toContainEqual({ functionCall: { name: 'preview_page', args: sent } });
    expect(toOpenAIMessages(history)[1]).toMatchObject({ tool_calls: [{ function: { arguments: '{"path":"a.html"}' } }] });
    expect(toResponsesInput(history).input).toContainEqual({ type: 'function_call', call_id: 'c1', name: 'preview_page', arguments: '{"path":"a.html"}' });
  });
});

describe('Anthropic adapter', () => {
  it('keeps a tool call that comes without its id as an unknown block, since nothing could answer it', async () => {
    const turn = sse([
      { data: { type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 1 } } } },
      { data: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', name: 'read_file', input: {} } } },
      { data: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"path":"a"}' } } },
      { data: { type: 'content_block_stop', index: 0 } },
      { data: { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 9 } } }
    ]);
    const req = { model: 'claude-opus-5-5', messages: [msg('user', [{ type: 'text', text: 'x' }])], signal: new AbortController().signal };
    const evs: ProviderEvent[] = [];
    for await (const ev of anthropicAdapter.chat(providerConfigOf('anthropic')!, anthropicPreset, undefined, req, { fetch: async () => turn })) evs.push(ev);
    expect(evs.filter((e) => e.type.startsWith('tool-call'))).toEqual([]);
  });

  it('converts system, tool calls and tool results to the Messages API shape', () => {
    const r = toAnthropic([
      msg('system', [{ type: 'text', text: 'be brief' }]),
      msg('user', [{ type: 'text', text: 'weather?' }]),
      msg('assistant', [
        { type: 'text', text: 'checking' },
        { type: 'tool', toolCallId: 't1', name: 'web_search', argsText: '{"query":"x"}', input: { query: 'x' }, state: 'output-available', modelOutput: 'sunny' }
      ]),
      msg('assistant', [{ type: 'tool', toolCallId: 't2', name: 'fetch_url', argsText: '', input: { url: 'u' }, state: 'output-denied', approval: { approved: false, auto: false } }], 'a2')
    ]);
    expect(r.system).toBe('be brief');
    expect(r.messages[0]).toEqual({ role: 'user', content: [{ type: 'text', text: 'weather?' }] });
    expect(r.messages[1]!.content[1]).toEqual({ type: 'tool_use', id: 't1', name: 'web_search', input: { query: 'x' } });
    expect(r.messages[2]!.content[0]).toEqual({ type: 'tool_result', tool_use_id: 't1', content: 'sunny' });
    // Consecutive assistant / user messages are each merged into one
    expect(r.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user']);
    expect(r.messages[4]!.content[0]).toMatchObject({ tool_use_id: 't2', is_error: true });
  });

  it('builds a request with max_tokens, cache breakpoints and tools', () => {
    const b = buildAnthropicBody({
      model: 'claude-x',
      messages: [msg('system', [{ type: 'text', text: 'sys' }]), msg('user', [{ type: 'text', text: 'hi' }])],
      tools: [{ name: 'echo', description: 'd', parameters: { type: 'object' } }],
      params: { temperature: 1.5 },
      signal: new AbortController().signal
    });
    expect(b.max_tokens).toBeGreaterThan(0);
    expect(b.temperature).toBe(1);
    expect(b.system?.[0]!.cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
    expect(b.messages[0]!.content[0]).toMatchObject({ cache_control: { type: 'ephemeral' } });
    expect(b.tools?.[0]).toEqual({ name: 'echo', description: 'd', input_schema: { type: 'object' } });
  });

  it('sends a temperature only where Claude takes one: 4.6 and earlier, while they do not think', () => {
    const sent = (model: string, reasoningEffort?: string) =>
      buildAnthropicBody({ model, messages: [msg('user', [{ type: 'text', text: 'hi' }])], params: { temperature: 0.5, reasoningEffort }, signal: new AbortController().signal }).temperature;
    for (const model of ['claude-opus-5-6', 'claude-sonnet-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-mythos-preview']) expect(sent(model, 'none'), model).toBeUndefined();
    expect(sent('claude-sonnet-4-6')).toBe(0.5);
    expect(sent('claude-sonnet-4-6', 'high')).toBeUndefined();
    expect(sent('claude-haiku-4-5-20251001')).toBe(0.5);
  });

  it("sends the chat's effort as output_config.effort, beside a JSON Schema", () => {
    const body = buildAnthropicBody({
      model: 'claude-x',
      messages: [msg('user', [{ type: 'text', text: 'hi' }])],
      params: { reasoningEffort: 'low' },
      responseFormat: { type: 'json-schema', name: 'r', schema: { type: 'object' } },
      signal: new AbortController().signal
    });
    expect(body.output_config).toEqual({ effort: 'low', format: { type: 'json_schema', schema: { type: 'object' } } });
    expect(buildAnthropicBody({ model: 'claude-x', messages: [msg('user', [{ type: 'text', text: 'hi' }])], signal: new AbortController().signal })).not.toHaveProperty('output_config');
  });

  it("asks for the chat's answer length, else the model's longest, else a fixed one", () => {
    const body = (o: { maxTokens?: number; maxOutputTokens?: number }) =>
      buildAnthropicBody({ model: 'claude-x', messages: [msg('user', [{ type: 'text', text: 'hi' }])], params: o.maxTokens ? { maxTokens: o.maxTokens } : undefined, maxOutputTokens: o.maxOutputTokens, signal: new AbortController().signal }).max_tokens;
    expect(body({ maxTokens: 4000, maxOutputTokens: 64000 })).toBe(4000);
    expect(body({ maxOutputTokens: 64000 })).toBe(64000);
    expect(body({})).toBe(ANTHROPIC_DEFAULT_MAX_TOKENS);
  });

  it('asks models that think by default (Claude 5 and later) for a summary of their thinking, and leaves older ones as they are', () => {
    const body = (model: string) => buildAnthropicBody({ model, messages: [msg('user', [{ type: 'text', text: 'hi' }])], signal: new AbortController().signal });
    for (const model of ['claude-opus-5-5', 'claude-fable-5-2', 'claude-mythos-5-1', 'claude-sonnet-5', 'claude-haiku-5-5', 'claude-opus-6'])
      expect(body(model).thinking, model).toEqual({ type: 'adaptive', display: 'summarized', block_binding: { prefix_mismatch_behavior: 'drop_block' } });
    for (const model of ['claude-opus-4-8', 'claude-sonnet-4-6', 'claude-haiku-4-5', 'claude-3-5-sonnet-20241022', 'm']) expect(body(model).thinking, model).toBeUndefined();
  });

  it("follows the chat's thinking level: off with nothing else, adaptive with the effort at a level, the effort alone on a model without adaptive thinking", () => {
    const body = (model: string, reasoningEffort: string) => buildAnthropicBody({ model, messages: [msg('user', [{ type: 'text', text: 'hi' }])], params: { reasoningEffort }, signal: new AbortController().signal });
    // Off: display and block_binding are refused with it, and an effort above high too on some models
    expect(body('claude-sonnet-5', 'none')).toMatchObject({ thinking: { type: 'disabled' } });
    expect(body('claude-sonnet-5', 'none').thinking).toEqual({ type: 'disabled' });
    expect(body('claude-sonnet-5', 'none')).not.toHaveProperty('output_config');
    expect(body('claude-sonnet-5-5', 'none').thinking).toEqual({ type: 'between_tools' });
    expect(body('claude-sonnet-4-6', 'none').thinking).toEqual({ type: 'disabled' });
    // A level turns Claude 4.6's thinking on (adaptive, its summary shown); block_binding is for Claude 5's kept thinking
    expect(body('claude-sonnet-4-6', 'high')).toMatchObject({ thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: 'high' } });
    expect(body('claude-sonnet-4-6', 'high').thinking).not.toHaveProperty('block_binding');
    expect(body('claude-opus-5-5', 'max')).toMatchObject({ thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } }, output_config: { effort: 'max' } });
    const older = body('claude-opus-4-5-20251101', 'high');
    expect(older).not.toHaveProperty('thinking');
    expect(older.output_config).toEqual({ effort: 'high' });
  });

  it('streams a thinking summary as reasoning, and keeps its signature in a step sent back as received', async () => {
    const evs: ProviderEvent[] = [];
    const turn = sse([
      { data: { type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 1 } } } },
      { data: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } } },
      { data: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Weighing it.' } } },
      { data: { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'SIG' } } },
      { data: { type: 'content_block_stop', index: 0 } },
      { data: { type: 'content_block_start', index: 1, content_block: { type: 'server_tool_use', id: 's1', name: 'web_search', input: {} } } },
      { data: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"query":"q"}' } } },
      { data: { type: 'content_block_stop', index: 1 } },
      { data: { type: 'message_delta', delta: { stop_reason: 'pause_turn' }, usage: { output_tokens: 3 } } }
    ]);
    const req = { model: 'claude-opus-5-5', messages: [msg('user', [{ type: 'text', text: 'x' }])], webSearch: 'auto' as const, signal: new AbortController().signal };
    for await (const ev of anthropicAdapter.chat(providerConfigOf('anthropic')!, anthropicPreset, undefined, req, { fetch: async () => turn })) evs.push(ev);
    expect(evs.flatMap((e) => (e.type === 'reasoning-delta' ? [e.delta] : [])).join('')).toBe('Weighing it.');
    const raw = evs.flatMap((e) => (e.type === 'provider-content' ? [e.content] : []))[0]!;
    expect(raw[0]).toEqual({ type: 'thinking', thinking: 'Weighing it.', signature: 'SIG' });
    const sent = toAnthropic([msg('user', [{ type: 'text', text: 'x' }]), { ...msg('assistant', []), vendorState: { providerContent: { provider: 'anthropic', content: raw } } }]);
    expect(sent.messages[1]!.content).toEqual(raw);
  });

  it('keeps each whole thinking block with its signature, and sends it back unchanged before the step\'s tool call, in later turns and to another model too', async () => {
    let sent: { init: RequestInit } | undefined;
    const turn = sse([
      { data: { type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 1 } } } },
      { data: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: 'Check ', signature: '' } } },
      { data: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'the file.' } } },
      { data: { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'SIG1' } } },
      { data: { type: 'content_block_stop', index: 0 } },
      { data: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } } },
      { data: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Reading it.' } } },
      { data: { type: 'content_block_stop', index: 1 } },
      { data: { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'tu1', name: 'read_file', input: {} } } },
      { data: { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"path":"a"}' } } },
      { data: { type: 'content_block_stop', index: 2 } },
      { data: { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 9 } } }
    ]);
    const req = { model: 'claude-opus-5-5', messages: [msg('user', [{ type: 'text', text: 'x' }])], signal: new AbortController().signal };
    const evs: ProviderEvent[] = [];
    for await (const ev of anthropicAdapter.chat(providerConfigOf('anthropic')!, anthropicPreset, undefined, req, { fetch: async (_u, init) => ((sent = { init }), turn) })) evs.push(ev);
    // block_binding goes with its beta
    expect(new Headers(sent!.init.headers).get('anthropic-beta')).toBe('thinking-binding-controls-2026-08-01');
    expect(evs.find((e) => e.type === 'reasoning-end')).toEqual({ type: 'reasoning-end', index: 0, signature: { provider: 'anthropic', value: 'SIG1' } });
    // No step kept as received: the thinking goes back from its part
    expect(evs.some((e) => e.type === 'provider-content')).toBe(false);

    const thought = { type: 'reasoning' as const, text: 'Check the file.', signature: { provider: 'anthropic', value: 'SIG1' } };
    const call = { type: 'tool' as const, toolCallId: 'tu1', name: 'read_file', argsText: '{"path":"a"}', input: { path: 'a' }, state: 'output-available' as const, modelOutput: 'contents' };
    const answer = msg('assistant', [thought, { type: 'text', text: 'Reading it.' }, call, { type: 'step-start' }, { ...thought, text: '', signature: { provider: 'anthropic', value: 'SIG2' } }, { type: 'text', text: 'Done.' }]);
    const r = toAnthropic([msg('user', [{ type: 'text', text: 'x' }]), answer, msg('user', [{ type: 'text', text: 'next' }], 'u2')]);
    expect(r.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'x' }] },
      {
        role: 'assistant',
        content: [{ type: 'thinking', thinking: 'Check the file.', signature: 'SIG1' }, { type: 'text', text: 'Reading it.' }, { type: 'tool_use', id: 'tu1', name: 'read_file', input: { path: 'a' } }]
      },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'contents' }] },
      // Thinking that came back without text is sent back as it came
      { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'SIG2' }, { type: 'text', text: 'Done.' }] },
      { role: 'user', content: [{ type: 'text', text: 'next' }] }
    ]);
    // An older model is sent the same blocks (its API drops what it cannot read) and asked for no thinking
    const older = buildAnthropicBody({ model: 'claude-opus-4-8', messages: [msg('user', [{ type: 'text', text: 'x' }]), answer], signal: new AbortController().signal });
    expect(older.thinking).toBeUndefined();
    expect(older.messages[1]!.content[0]).toEqual({ type: 'thinking', thinking: 'Check the file.', signature: 'SIG1' });
    // Reasoning without a signature, or signed by another provider, is not sent
    const others = toAnthropic([msg('user', [{ type: 'text', text: 'x' }]), msg('assistant', [{ type: 'reasoning', text: 'plain' }, { type: 'reasoning', text: 'g', signature: { provider: 'gemini', value: 'G' } }, { type: 'text', text: 'ok' }])]);
    expect(others.messages[1]!.content).toEqual([{ type: 'text', text: 'ok' }]);
  });

  it('gives no signature for a thinking block the stream cut off', async () => {
    const cut = sse([
      { data: { type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 1 } } } },
      { data: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } } },
      { data: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Half' } } },
      { data: { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'SI' } } },
      { event: 'error', data: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } }
    ]);
    const req = { model: 'claude-opus-5-5', messages: [msg('user', [{ type: 'text', text: 'x' }])], signal: new AbortController().signal };
    const evs: ProviderEvent[] = [];
    for await (const ev of anthropicAdapter.chat(providerConfigOf('anthropic')!, anthropicPreset, undefined, req, { fetch: async () => cut })) evs.push(ev);
    expect(evs.find((e) => e.type === 'reasoning-end')).toEqual({ type: 'reasoning-end', index: 0 });
  });

  it('ends an answer cut by its length, by the context or by its schema as cut short', async () => {
    const reasonOf = async (stop_reason: string) => {
      const req = { model: 'claude-opus-5-5', messages: [msg('user', [{ type: 'text', text: 'x' }])], signal: new AbortController().signal };
      const events: ProviderEvent[] = [];
      const transport: Transport = { fetch: async () => sse([{ data: { type: 'message_delta', delta: { stop_reason }, usage: { output_tokens: 1 } } }, { data: { type: 'message_stop' } }]) };
      for await (const ev of anthropicAdapter.chat(providerConfigOf('anthropic')!, anthropicPreset, undefined, req, transport)) events.push(ev);
      return events.flatMap((e) => (e.type === 'done' ? [e.reason] : []));
    };
    for (const stop of ['max_tokens', 'model_context_window_exceeded', 'schema_enforcement_failed']) expect(await reasonOf(stop), stop).toEqual(['length']);
    expect(await reasonOf('end_turn')).toEqual(['stop']);
  });

  it('streams text, tool calls and usage', async () => {
    let sent: { url: string; init: RequestInit; auth?: unknown } | null = null;
    const t: Transport = {
      async fetch(url, init, auth) {
        sent = { url, init, auth };
        return sse([
          { data: { type: 'message_start', message: { usage: { input_tokens: 10, cache_read_input_tokens: 80, cache_creation_input_tokens: 10, cache_creation: { ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 6 }, output_tokens: 1 } } } },
          { data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
          { data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } } },
          { data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } } },
          { data: { type: 'content_block_stop', index: 0 } },
          { data: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu1', name: 'echo', input: {} } } },
          { data: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"q":' } } },
          { data: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"a"}' } } },
          { data: { type: 'content_block_stop', index: 1 } },
          { data: { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 20 } } },
          { data: { type: 'message_stop' } }
        ]);
      }
    };
    const cfg: ProviderConfig = providerConfigOf('anthropic')!;
    const evs: ProviderEvent[] = [];
    for await (const ev of anthropicAdapter.chat(cfg, anthropicPreset, { keyId: 'anthropic' }, { model: 'm', messages: [msg('user', [{ type: 'text', text: 'x' }])], signal: new AbortController().signal }, t)) evs.push(ev);
    expect(sent!.url).toBe('https://api.anthropic.com/v1/messages');
    expect(new Headers(sent!.init.headers).get('anthropic-dangerous-direct-browser-access')).toBe('true');
    expect(sent!.auth).toEqual({ keyId: 'anthropic' });
    expect(evs.flatMap((e) => (e.type === 'text-delta' ? [e.delta] : [])).join('')).toBe('Hello');
    expect(evs.find((e) => e.type === 'tool-call-end')).toMatchObject({ input: { q: 'a' } });
    expect(evs.find((e) => e.type === 'usage')).toMatchObject({ usage: { inputTokens: 100, cachedInputTokens: 80, cacheWriteTokens: 10, cacheWriteHourTokens: 6, outputTokens: 20 } });
    expect(evs[evs.length - 1]).toEqual({ type: 'done', reason: 'tool-calls' });
  });

  it('classifies an error sent inside the stream by its type, and an HTTP error by its status and body', async () => {
    const cfg = providerConfigOf('anthropic')!;
    const run = async (res: Response) => {
      const evs: ProviderEvent[] = [];
      for await (const ev of anthropicAdapter.chat(cfg, anthropicPreset, { keyId: 'anthropic' }, { model: 'm', messages: [msg('user', [{ type: 'text', text: 'x' }])], signal: new AbortController().signal }, { fetch: async () => res })) evs.push(ev);
      const last = evs.at(-1);
      if (last?.type !== 'error') throw new Error('the stream did not end in an error');
      return last;
    };
    const overloaded = await run(sse([{ event: 'error', data: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } }]));
    expect(overloaded.error).toMatchObject({ kind: 'overloaded', status: 529, detail: 'Overloaded' });
    const rate = await run(sse([{ event: 'error', data: { type: 'error', error: { type: 'rate_limit_error', message: 'slow' } } }]));
    expect(rate.error.kind).toBe('rate-limit');
    const credit = await run(new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } }), { status: 400 }));
    expect(credit.error).toMatchObject({ kind: 'insufficient-balance', status: 400 });
  });

  it('sends the key as x-api-key', () => {
    expect(accountById('anthropic')!.keyHeader).toEqual({ name: 'x-api-key', prefix: '' });
    expect(anthropicPreset.modelsNeedKey).toBe(true);
  });
});

describe('OpenAI-compatible presets', () => {
  const withReasoning = [
    msg('user', [{ type: 'text', text: 'q' }]),
    msg('assistant', [{ type: 'reasoning', text: 'thought' }, { type: 'text', text: 'a' }]),
    msg('assistant', [{ type: 'reasoning', text: 'tool thought' }, { type: 'tool', toolCallId: 't', name: 'x', argsText: '{}', input: {}, state: 'output-available', modelOutput: 'r' }, { type: 'step-start' }, { type: 'reasoning', text: 'last' }, { type: 'text', text: 'b' }], 'a2')
  ];
  const req = { model: 'm', messages: withReasoning, signal: new AbortController().signal };
  it('sends each step its own reasoning: DeepSeek every step’s (its API refuses a request with tools without them), Groq none', () => {
    const ds = buildChatBody(deepseekPreset, req).messages;
    expect(ds.flatMap((m) => (m.role === 'assistant' ? [m.reasoning_content] : []))).toEqual(['thought', 'tool thought', 'last']);
    expect(deepseekPreset.earlierReasoning?.('deepseek-flash')).toBe('required');
    expect(buildChatBody(groqPreset, req).messages.some((m) => 'reasoning_content' in m)).toBe(false);
  });
  it("send thinking turned off in each provider's words", () => {
    const off = { ...req, params: { reasoningEffort: 'none' } };
    expect(buildChatBody(deepseekPreset, off).reasoning_effort).toBe('none');
    expect(buildChatBody(openrouterPreset, off).reasoning).toEqual({ effort: 'none' });
    const together = buildChatBody(togetherPreset, off);
    expect(together.reasoning).toEqual({ enabled: false });
    expect(together).not.toHaveProperty('reasoning_effort');
    expect(buildChatBody(togetherPreset, { ...req, params: { reasoningEffort: 'high' } }).reasoning_effort).toBe('high');
  });
  it("send Gemini's thinking level, and none when the chat chose none", () => {
    const body = (reasoningEffort?: string) => buildGeminiBody({ model: 'gemini-4-hydrogen', messages: withReasoning, params: { reasoningEffort }, signal: new AbortController().signal }).generationConfig;
    expect(body('xhigh')?.thinkingConfig).toEqual({ includeThoughts: true, thinkingLevel: 'XHIGH' });
    expect(body()?.thinkingConfig).toEqual({ includeThoughts: true });
    expect(geminiPreset.mapModel!({ name: 'models/gemini-4-hydrogen' }, 'gemini')!.capabilities).toMatchObject({ reasoningEffort: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high' });
    expect(geminiPreset.mapModel!({ name: 'models/gemini-3.5-flash-lite' }, 'gemini')!.capabilities).toMatchObject({ reasoningEffort: ['minimal', 'low', 'medium', 'high'], defaultEffort: 'minimal' });
  });
  it('map only chat models', () => {
    expect(geminiPreset.mapModel!({ id: 'models/gemini-2.5-flash' }, 'gemini')?.id).toBe('gemini-2.5-flash');
    for (const id of ['text-embedding-004', 'gemini-transcribe-1', 'gemini-3.5-transcribe']) expect(geminiPreset.mapModel!({ id: `models/${id}` }, 'gemini'), id).toBeNull();
    expect(groqPreset.mapModel!({ id: 'whisper-large-v3' }, 'groq')).toBeNull();
    expect(groqPreset.mapModel!({ id: 'llama-3.3-70b-versatile', context_window: 131072 }, 'groq')?.contextLength).toBe(131072);
  });
});

describe('build-time custom providers', () => {
  const json = JSON.stringify([{ id: 'ollama', label: 'Ollama', baseUrl: 'http://localhost:11434/v1/', keyOptional: true }, { id: 'lab', baseUrl: 'https://llm.example.com/v1' }]);
  it('parses and validates', () => {
    const list = parseCustomProviders(json);
    // The vault sends their keys only to the OpenAI-compatible chat and model list under the base URL
    const paths = ['chat/completions', 'models'];
    expect(list).toEqual([
      { id: 'ollama', label: 'Ollama', name: 'Ollama', kind: 'openai-compatible', baseUrl: 'http://localhost:11434/v1', keyOptional: true, publicModels: true, paths },
      { id: 'lab', label: 'lab', name: 'lab', kind: 'openai-compatible', baseUrl: 'https://llm.example.com/v1', keyOptional: false, publicModels: false, keyCheck: 'models', paths }
    ]);
    expect(() => parseCustomProviders('[{"id":"venice","baseUrl":"https://x"}]')).toThrow();
    expect(() => parseCustomProviders('[{"id":"x","baseUrl":"http://evil.example.com"}]')).toThrow();
    expect(() => parseCustomProviders('[{"id":"x","baseUrl":"https://u:p@x.example.com"}]')).toThrow();
    expect(() => parseCustomProviders('not json')).toThrow();
  });
  it('flows into the CSP of the app and the vault', () => {
    const env = { VITE_CUSTOM_PROVIDERS: json };
    expect(appDirectOrigins(env)).toContain('http://localhost:11434');
    expect(appDirectOrigins(env)).not.toContain('https://llm.example.com');
    expect(keyedProviderOrigins(env)).toEqual(expect.arrayContaining(['https://api.anthropic.com', 'https://generativelanguage.googleapis.com', 'https://llm.example.com', 'http://localhost:11434']));
    expect(appCsp(env)).toContain('http://localhost:11434');
    expect(appCsp(env)).not.toContain('api.anthropic.com');
    expect(vaultCsp(env, ["'self'"])).toContain('https://api.groq.com');
  });
  it('makes a key-optional preset, whose key is not checked', () => {
    const [ollama, lab] = parseCustomProviders(json);
    expect(customPreset(ollama!).modelsNeedKey).toBe(false);
    expect(customPreset(lab!).modelsNeedKey).toBe(true);
    expect(ollama!.keyCheck).toBeUndefined();
  });
  it('offers its models tools, which its list says nothing of, and sends a request refused because of them again without', async () => {
    const preset = customPreset(parseCustomProviders(json)[0]!);
    const at: ProviderConfig = { id: 'ollama', name: 'Ollama', kind: 'openai-compatible', baseUrl: 'http://localhost:11434/v1' };
    const list = await openAICompatibleAdapter.listModels(at, preset, { fetch: async () => Response.json({ data: [{ id: 'a:8b' }] }) });
    expect(list).toMatchObject([{ id: 'a:8b', capabilities: { tools: true } }]);

    const tools = [{ name: 'bash', description: 'Run', parameters: {} }];
    /** Whether each request carried tools, and how the answer ended, when the server refuses the first with this */
    const run = async (preset: ProviderPreset, status: number, message: string) => {
      const sent: boolean[] = [];
      const transport: Transport = {
        async fetch(_url, init) {
          sent.push('tools' in fieldsOf(JSON.parse(String(init.body))));
          return sent.length === 1 ? Response.json({ error: { message } }, { status }) : new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n');
        }
      };
      const events: ProviderEvent['type'][] = [];
      for await (const ev of openAICompatibleAdapter.chat(at, preset, undefined, { model: 'm', messages: [], tools, signal: new AbortController().signal }, transport)) events.push(ev.type);
      return { sent, told: events.includes('tools-refused'), end: events.at(-1) };
    };
    // Ollama, vLLM and llama.cpp's server, in their own words
    for (const [status, said] of [
      [400, 'registry.ollama.ai/library/gemma:2b does not support tools'],
      [400, '"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set'],
      [500, 'tools param requires --jinja flag']
    ] as const)
      expect(await run(preset, status, said), said).toEqual({ sent: [true, false], told: true, end: 'done' });
    // Another refusal stands, and so does one of a provider whose list says what its models can do
    expect(await run(preset, 400, 'Unknown parameter: stream_options')).toEqual({ sent: [true], told: false, end: 'error' });
    expect(await run(preset, 401, 'No key for tools')).toEqual({ sent: [true], told: false, end: 'error' });
    expect(await run(groqPreset, 400, 'This model does not support tools')).toEqual({ sent: [true], told: false, end: 'error' });
  });
});

describe('provider order', () => {
  it('lists providers alphabetically by label', async () => {
    const { PRESET_ORDER, PRESETS } = await import('./registry');
    const labels = PRESET_ORDER.map((id) => PRESETS[id]!.label);
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
    expect(PRESET_ORDER[0]).toBe('anthropic');
  });
});
