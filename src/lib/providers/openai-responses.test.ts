// OpenAI's Responses API: what a request carries, and how its stream becomes the app's events. Shapes as the API
// reference gives them (developers.openai.com/api/reference/resources/responses, read 2026-12-09)
import { describe, expect, it } from 'vitest';
import { buildResponsesBody, openaiResponsesAdapter, strictReady, toResponsesInput } from './openai-responses';
import { PRESETS } from './registry';
import { estimateCost } from '../usage';
import type { ChatMessage, ChatRequest, ProviderEvent, Transport } from './types';
import { providerConfigOf } from '../keys/accounts';
import { fieldsOf } from '../parse';

const preset = PRESETS.openai!;
const cfg = providerConfigOf('openai')!;
const enc = new TextEncoder();
const sse = (events: unknown[]) =>
  new Response(new ReadableStream({ start: (c) => (c.enqueue(enc.encode(events.map((d) => `data: ${JSON.stringify(d)}\n\n`).join(''))), c.close()) }), { status: 200 });
const msg = (role: ChatMessage['role'], parts: ChatMessage['parts']): ChatMessage => ({ id: role, role, parts });
const req = (extra: Partial<ChatRequest> = {}): ChatRequest => ({ model: 'gpt-6.2-sol', messages: [msg('user', [{ type: 'text', text: 'q' }])], signal: new AbortController().signal, ...extra });
async function collect(it: AsyncIterable<ProviderEvent>): Promise<ProviderEvent[]> {
  const out: ProviderEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}
/** The usage the events carry */
const usageOf = (evs: ProviderEvent[]) => evs.flatMap((e) => (e.type === 'usage' ? [e.usage] : []))[0]!;
/** A transport that answers each request in turn, keeping the bodies sent */
function answering(...answers: (() => Response)[]): Transport & { bodies: unknown[]; urls: string[] } {
  const bodies: unknown[] = [];
  const urls: string[] = [];
  return {
    bodies,
    urls,
    async fetch(url, init) {
      urls.push(url);
      bodies.push(JSON.parse(String(init.body)));
      return answers[bodies.length - 1]!();
    }
  };
}
const refuse = (status: number, error: object) => () => new Response(JSON.stringify({ error }), { status });
const done = (response: object = {}) => ({ type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 10, output_tokens: 5 }, ...response } });

describe('Responses request', () => {
  it('keeps nothing at OpenAI, asks for the reasoning back encrypted with its summary, and sends the effort chosen', () => {
    const b = buildResponsesBody(preset, req({ params: { reasoningEffort: 'high', maxTokens: 2000, temperature: 0.5 }, cacheKey: 'conv-1' }));
    expect(b).toMatchObject({ model: 'gpt-6.2-sol', store: false, stream: true, include: ['reasoning.encrypted_content'], reasoning: { effort: 'high', summary: 'auto' }, max_output_tokens: 2000, prompt_cache_key: 'conv-1' });
    expect(b).not.toHaveProperty('previous_response_id');
    // A reasoning model refuses temperature
    expect(b.temperature).toBeUndefined();
    // Thinking turned off: no summary to ask for
    expect(buildResponsesBody(preset, req({ model: 'gpt-6-sol', params: { reasoningEffort: 'none' } })).reasoning).toEqual({ effort: 'none' });
  });

  it('sends temperature, and no reasoning, to a model that does not reason', () => {
    const b = buildResponsesBody(preset, req({ model: 'gpt-4.1', params: { temperature: 0.5 } }));
    expect(b.temperature).toBe(0.5);
    expect(b.reasoning).toBeUndefined();
    expect(b.include).toBeUndefined();
  });

  it('sends function tools (strict only where the schema is strict-ready), the tool asked for, JSON, flex and web search', () => {
    const closed = { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false };
    const open = { type: 'object', properties: { path: { type: 'string' }, limit: { type: 'number' } }, required: ['path'] };
    const b = buildResponsesBody(preset, {
      ...req({ model: 'gpt-6.1-sol', tools: [{ name: 'read', description: 'Read', parameters: closed }, { name: 'list', description: 'List', parameters: open }], toolChoice: { name: 'read' }, webSearch: 'auto' }),
      responseFormat: { type: 'json-schema', name: 'r', schema: { type: 'object' }, strict: true },
      providerOptions: { openai: { service_tier: 'flex' } }
    });
    expect(b.tools).toEqual([
      { type: 'function', name: 'read', description: 'Read', parameters: closed, strict: true },
      { type: 'function', name: 'list', description: 'List', parameters: open, strict: false },
      { type: 'web_search' }
    ]);
    expect(b.max_tool_calls).toBe(5);
    expect(b.tool_choice).toEqual({ type: 'function', name: 'read' });
    expect(b.text).toEqual({ format: { type: 'json_schema', name: 'r', schema: { type: 'object' }, strict: true } });
    expect(b.service_tier).toBe('flex');
    expect(buildResponsesBody(preset, req({ responseFormat: { type: 'json' } })).text).toEqual({ format: { type: 'json_object' } });
  });

  it('asks for flex only of the models that have it: none from GPT-6.2 on', () => {
    const tierOf = (model: string) => buildResponsesBody(preset, { ...req({ model }), providerOptions: { openai: { service_tier: 'flex' } } }).service_tier;
    for (const model of ['gpt-5.4', 'gpt-6-luna', 'gpt-6.1-terra', 'o4-mini']) expect(tierOf(model), model).toBe('flex');
    for (const model of ['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6.10-sol', 'gpt-7-sol']) expect(tierOf(model), model).toBeUndefined();
  });

  it('calls a schema strict-ready only when every object in it is closed with all its properties required', () => {
    const closed = (properties: object, extra: object = {}) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false, ...extra });
    expect(strictReady(closed({ a: { type: 'array', items: closed({ b: { type: 'string' } }) } }))).toBe(true);
    expect(strictReady(closed({ a: { type: 'array', items: { type: 'object', properties: { b: { type: 'string' } } } } }))).toBe(false);
    expect(strictReady({ type: 'object' })).toBe(false);
    // A property named like a keyword is a property
    expect(strictReady(closed({ type: { type: 'string' }, properties: { type: 'string' } }))).toBe(true);
  });

  it('sends images and PDFs as input parts, and the instructions apart', () => {
    const { instructions, input } = toResponsesInput([
      msg('system', [{ type: 'text', text: 'Be brief.' }]),
      msg('user', [
        { type: 'media', name: 'a.png', mimeType: 'image/png', data: 'AAA' },
        { type: 'media', name: 'b.pdf', mimeType: 'application/pdf', data: 'BBB' },
        { type: 'text', text: 'Look' }
      ])
    ]);
    expect(instructions).toBe('Be brief.');
    expect(input).toEqual([
      {
        role: 'user',
        content: [
          { type: 'input_image', image_url: 'data:image/png;base64,AAA' },
          { type: 'input_file', filename: 'b.pdf', file_data: 'data:application/pdf;base64,BBB' },
          { type: 'input_text', text: 'Look' }
        ]
      }
    ]);
  });

  it("sends an answer back step by step: OpenAI's own reasoning items in their place, the calls, then every call's output", () => {
    const signed = (text: string, id: string) => ({ type: 'reasoning' as const, text, signature: { provider: 'openai', value: `ENC-${id}`, id } });
    const { input } = toResponsesInput([
      msg('user', [{ type: 'text', text: 'q' }]),
      msg('assistant', [
        signed('I will look', 'rs_1'),
        { type: 'text', text: 'Looking.' },
        { type: 'tool', toolCallId: 'c1', name: 'read', argsText: '{"path":"a"}', state: 'output-available', modelOutput: 'A', modelMedia: [{ type: 'media', name: 'a.png', mimeType: 'image/png', data: 'AAA' }] },
        { type: 'tool', toolCallId: 'c2', name: 'read', argsText: '{"path":"b"}', state: 'output-denied', approval: { approved: false, auto: false } },
        { type: 'step-start' },
        // Another provider's reasoning, and reasoning nothing followed (an answer stopped while it thought)
        { type: 'reasoning', text: 'claude', signature: { provider: 'anthropic', value: 'sig' } },
        signed('', 'rs_2'),
        { type: 'text', text: 'Done.' },
        signed('', 'rs_3')
      ])
    ]);
    expect(input.slice(1)).toEqual([
      { type: 'reasoning', id: 'rs_1', encrypted_content: 'ENC-rs_1', summary: [{ type: 'summary_text', text: 'I will look' }] },
      { role: 'assistant', content: 'Looking.' },
      { type: 'function_call', call_id: 'c1', name: 'read', arguments: '{"path":"a"}' },
      { type: 'function_call', call_id: 'c2', name: 'read', arguments: '{"path":"b"}' },
      { type: 'function_call_output', call_id: 'c1', output: [{ type: 'input_text', text: 'A' }, { type: 'input_image', image_url: 'data:image/png;base64,AAA' }] },
      { type: 'function_call_output', call_id: 'c2', output: 'The user denied running this tool.' },
      { type: 'reasoning', id: 'rs_2', encrypted_content: 'ENC-rs_2', summary: [] },
      { role: 'assistant', content: 'Done.' }
    ]);
  });
});

describe('Responses stream', () => {
  it("keeps a call's arguments that come whole, with no delta, as the call's text", async () => {
    const t = answering(() =>
      sse([
        { type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', call_id: 'c1', name: 'read', arguments: '' } },
        { type: 'response.output_item.done', output_index: 0, item: { type: 'function_call', call_id: 'c1', name: 'read', arguments: '{"path":"a"}' } },
        done()
      ])
    );
    const evs = await collect(openaiResponsesAdapter.chat(cfg, preset, { keyId: 'openai' }, req(), t));
    expect(evs.filter((e) => e.type === 'tool-call-delta' || e.type === 'tool-call-end')).toEqual([
      { type: 'tool-call-delta', index: 0, argsDelta: '{"path":"a"}' },
      { type: 'tool-call-end', index: 0, input: { path: 'a' } }
    ]);
  });

  it('leaves out a call that comes without its call_id, since nothing could answer it', async () => {
    const t = answering(() =>
      sse([
        { type: 'response.created', response: { id: 'resp_1', status: 'in_progress' } },
        { type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', name: 'read', arguments: '' } },
        { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"path":"a"}' },
        { type: 'response.output_item.done', output_index: 0, item: { type: 'function_call', name: 'read', arguments: '{"path":"a"}' } },
        done()
      ])
    );
    const evs = await collect(openaiResponsesAdapter.chat(cfg, preset, { keyId: 'openai' }, req(), t));
    expect(evs.filter((e) => e.type.startsWith('tool-call'))).toEqual([]);
    expect(evs.at(-1)).toEqual({ type: 'done', reason: 'stop' });
  });

  it('reads reasoning with its summary and encrypted content, text, two calls in one response, and the usage', async () => {
    const t = answering(() =>
      sse([
        { type: 'response.created', response: { id: 'resp_1', status: 'in_progress' } },
        { type: 'response.output_item.added', output_index: 0, item: { type: 'reasoning', id: 'rs_1', summary: [] } },
        { type: 'response.reasoning_summary_part.added', output_index: 0, summary_index: 0 },
        { type: 'response.reasoning_summary_text.delta', output_index: 0, summary_index: 0, delta: 'First' },
        { type: 'response.reasoning_summary_part.added', output_index: 0, summary_index: 1 },
        { type: 'response.reasoning_summary_text.delta', output_index: 0, summary_index: 1, delta: 'Second' },
        { type: 'response.output_item.done', output_index: 0, item: { type: 'reasoning', id: 'rs_1', encrypted_content: 'ENC1', summary: [] } },
        { type: 'response.output_item.added', output_index: 1, item: { type: 'message', role: 'assistant', content: [] } },
        { type: 'response.output_text.delta', output_index: 1, content_index: 0, delta: 'Reading.' },
        { type: 'response.output_item.done', output_index: 1, item: { type: 'message', content: [{ type: 'output_text', text: 'Reading.', annotations: [] }] } },
        { type: 'response.output_item.added', output_index: 2, item: { type: 'function_call', call_id: 'call_a', name: 'read', arguments: '' } },
        { type: 'response.function_call_arguments.delta', output_index: 2, delta: '{"path":' },
        { type: 'response.function_call_arguments.delta', output_index: 2, delta: '"a"}' },
        { type: 'response.output_item.done', output_index: 2, item: { type: 'function_call', call_id: 'call_a', name: 'read', arguments: '{"path":"a"}' } },
        { type: 'response.output_item.added', output_index: 3, item: { type: 'function_call', call_id: 'call_b', name: 'read', arguments: '' } },
        { type: 'response.function_call_arguments.delta', output_index: 3, delta: '{"path":"b"}' },
        { type: 'response.output_item.done', output_index: 3, item: { type: 'function_call', call_id: 'call_b', name: 'read', arguments: '{"path":"b"}' } },
        done({ usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 80, cache_write_tokens: 15 }, output_tokens: 40, output_tokens_details: { reasoning_tokens: 30 } } })
      ])
    );
    const evs = await collect(openaiResponsesAdapter.chat(cfg, preset, { keyId: 'openai' }, req(), t));
    expect(t.urls).toEqual(['https://api.openai.com/v1/responses']);
    expect(evs).toEqual([
      { type: 'start' },
      { type: 'reasoning-start', index: 0 },
      { type: 'reasoning-delta', index: 0, delta: 'First' },
      { type: 'reasoning-delta', index: 0, delta: '\n\n' },
      { type: 'reasoning-delta', index: 0, delta: 'Second' },
      { type: 'reasoning-end', index: 0, signature: { provider: 'openai', value: 'ENC1', id: 'rs_1' } },
      { type: 'text-start', index: 1 },
      { type: 'text-delta', index: 1, delta: 'Reading.' },
      { type: 'text-end', index: 1 },
      { type: 'tool-call-start', index: 2, toolCallId: 'call_a', name: 'read' },
      { type: 'tool-call-delta', index: 2, argsDelta: '{"path":' },
      { type: 'tool-call-delta', index: 2, argsDelta: '"a"}' },
      { type: 'tool-call-end', index: 2, input: { path: 'a' } },
      { type: 'tool-call-start', index: 3, toolCallId: 'call_b', name: 'read' },
      { type: 'tool-call-delta', index: 3, argsDelta: '{"path":"b"}' },
      { type: 'tool-call-end', index: 3, input: { path: 'b' } },
      { type: 'usage', usage: { inputTokens: 100, cachedInputTokens: 80, cacheWriteTokens: 15, outputTokens: 40, reasoningTokens: 30 } },
      { type: 'done', reason: 'tool-calls' }
    ]);
  });

  it("shows OpenAI's web search, with the answer's citations as sources", async () => {
    const t = answering(() =>
      sse([
        { type: 'response.output_item.added', output_index: 0, item: { type: 'web_search_call', id: 'ws_1', status: 'in_progress' } },
        { type: 'response.output_item.done', output_index: 0, item: { type: 'web_search_call', id: 'ws_1', status: 'completed', action: { type: 'search', query: 'weather' } } },
        { type: 'response.output_item.added', output_index: 1, item: { type: 'message', content: [] } },
        { type: 'response.output_text.delta', output_index: 1, delta: 'Sunny.' },
        { type: 'response.output_item.done', output_index: 1, item: { type: 'message', content: [{ type: 'output_text', text: 'Sunny.', annotations: [{ type: 'url_citation', url: 'https://a.example/', title: 'A', start_index: 0, end_index: 6 }] }] } },
        done()
      ])
    );
    const evs = await collect(openaiResponsesAdapter.chat(cfg, preset, undefined, req({ webSearch: 'auto' }), t));
    expect(evs.filter((e) => e.type === 'server-tool' || e.type === 'source')).toEqual([
      { type: 'server-tool', id: 'ws_1', name: 'web_search', state: 'running' },
      { type: 'server-tool', id: 'ws_1', name: 'web_search', query: 'weather', state: 'done' },
      { type: 'source', url: 'https://a.example/', title: 'A' }
    ]);
    expect(usageOf(evs).webSearches).toBe(1);
  });

  it('ends a refusal, an answer cut at its length, a failed response and an error event as the app knows them', async () => {
    const run = async (events: unknown[]) => collect(openaiResponsesAdapter.chat(cfg, preset, undefined, req(), answering(() => sse(events))));
    const message = { type: 'response.output_item.added', output_index: 0, item: { type: 'message', content: [] } };
    const refusal = await run([message, { type: 'response.refusal.delta', output_index: 0, delta: 'I cannot help.' }, done()]);
    expect(refusal.filter((e) => e.type === 'text-delta' || e.type === 'done')).toEqual([
      { type: 'text-delta', index: 0, delta: 'I cannot help.' },
      { type: 'done', reason: 'content-filter' }
    ]);
    const cut = await run([message, { type: 'response.output_text.delta', output_index: 0, delta: 'Part' }, { type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } } }]);
    expect(cut.at(-1)).toEqual({ type: 'done', reason: 'length' });
    const failed = await run([message, { type: 'response.output_text.delta', output_index: 0, delta: 'Part' }, { type: 'response.failed', response: { status: 'failed', error: { code: 'rate_limit_exceeded', message: 'Rate limit reached' } } }]);
    expect(failed.at(-2)).toEqual({ type: 'text-end', index: 0 });
    expect(failed.at(-1)).toMatchObject({ type: 'error', error: { kind: 'rate-limit' } });
    const error = await run([{ type: 'error', code: 'context_length_exceeded', message: 'Your input exceeds the context window of this model.' }]);
    expect(error.at(-1)).toMatchObject({ type: 'error', error: { kind: 'context-length' } });
  });

  it('maps an error answer, such as a context too long, to the common error', async () => {
    const t = answering(refuse(400, { message: 'Your input exceeds the context window of this model.', type: 'invalid_request_error', param: 'input', code: 'context_length_exceeded' }));
    const evs = await collect(openaiResponsesAdapter.chat(cfg, preset, undefined, req(), t));
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ type: 'error', error: { kind: 'context-length', status: 400 } });
  });

  it('asks again without the summary for an organization not verified for summaries, and from then on without it', async () => {
    const unverified = refuse(400, {
      message: 'Your organization must be verified to generate reasoning summaries. Please go to: https://platform.openai.com/settings/organization/general and click on Verify Organization.',
      type: 'invalid_request_error',
      param: 'reasoning.summary',
      code: 'unsupported_value'
    });
    const ok = () => sse([done()]);
    const conn = { ...cfg, id: 'openai-unverified' };
    const t = answering(unverified, ok, ok);
    expect((await collect(openaiResponsesAdapter.chat(conn, preset, undefined, req({ params: { reasoningEffort: 'high' } }), t))).at(-1)).toEqual({ type: 'done', reason: 'stop' });
    await collect(openaiResponsesAdapter.chat(conn, preset, undefined, req(), t));
    expect(t.bodies.map((b) => fieldsOf(b).reasoning)).toEqual([{ effort: 'high', summary: 'auto' }, { effort: 'high' }, undefined]);
    // Another error stands
    const other = answering(refuse(400, { message: 'Invalid value for reasoning.effort', type: 'invalid_request_error', param: 'reasoning.effort' }));
    expect((await collect(openaiResponsesAdapter.chat(cfg, preset, undefined, req(), other))).at(-1)).toMatchObject({ type: 'error', error: { kind: 'bad-request' } });
    expect(other.bodies).toHaveLength(1);
  });

  it('sends a request the flex tier refuses again in the standard tier, and prices an answer flex served at its share', async () => {
    const flex = { model: 'gpt-6.1-sol', providerOptions: { openai: { service_tier: 'flex' } } };
    const t = answering(refuse(429, { message: 'Resource unavailable', type: 'invalid_request_error' }), () => sse([done({ service_tier: 'default' })]), () => sse([done({ service_tier: 'flex' })]));
    const first = await collect(openaiResponsesAdapter.chat(cfg, preset, undefined, req(flex), t));
    expect(t.bodies.map((b) => fieldsOf(b).service_tier)).toEqual(['flex', undefined]);
    expect(usageOf(first).priceFactor).toBeUndefined();
    const second = await collect(openaiResponsesAdapter.chat(cfg, preset, undefined, req(flex), t));
    const usage = usageOf(second);
    expect(usage.priceFactor).toBe(0.5);
    expect(estimateCost(usage, { inputPerMTok: 1, outputPerMTok: 2, currency: 'USD' })).toBeCloseTo((10 * 1 + 5 * 2) / 2 / 1e6);
  });
});
