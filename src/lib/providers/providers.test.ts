import { describe, expect, it } from 'vitest';
import { PRESETS } from './registry';
import { parseSSE } from './sse';
import { ThinkSplitter } from './think-splitter';
import { openAICompatibleAdapter, toOpenAIMessages } from './openai-compatible';
import { flexTier } from './presets/define';
import { estimateCost } from '../usage';
import { venicePreset } from './presets/venice';
import { plainTransport } from './transport';
import { classifyError, ProviderFailure } from './errors';
import type { ProviderAdapter, ProviderConfig, ProviderEvent, ProviderPreset, Transport } from './types';
import { openaiResponsesAdapter } from './openai-responses';
import { anthropicAdapter } from './anthropic';
import { geminiAdapter } from './gemini';
import { t as tp } from './messages';
import { providerConfigOf } from '../keys/accounts';
import { fieldsOf } from '../parse';

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(enc.encode(ch));
      c.close();
    }
  });
}

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}

/** The events of one type, typed as that member of the union */
const ofType = <K extends ProviderEvent['type']>(evs: ProviderEvent[], type: K) => evs.filter((e): e is ProviderEvent & { type: K } => e.type === type);

/** Each event's data */
const dataOf = async (chunks: string[]) => (await collect(parseSSE(streamOf(chunks)))).map((e) => e.data);

describe('parseSSE', () => {
  it('handles events split across chunk boundaries, CRLF and comments', async () => {
    const msgs = await dataOf(['data: {"a"', ':1}\r\n\r\n: keep-alive\n\nda', 'ta: [DONE]\n\n']);
    expect(msgs).toEqual(['{"a":1}', '[DONE]']);
  });
  it('does not break multibyte characters that are split', async () => {
    const bytes = new TextEncoder().encode('data: こんにちは\n\n');
    const s = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.slice(0, 8));
        c.enqueue(bytes.slice(8));
        c.close();
      }
    });
    const msgs = await collect(parseSSE(s));
    expect(msgs[0]?.data).toBe('こんにちは');
  });
  it('emits the last data even without a trailing blank line', async () => {
    const msgs = await dataOf(['data: x']);
    expect(msgs[0]).toBe('x');
  });
  it("reads only an event's name and its data, joining multi-line data with newlines", async () => {
    expect(await collect(parseSSE(streamOf(['event: delta\nid: 7\ndata: a\ndata:b\n\nevent: ping\n\ndata: c\n\n'])))).toEqual([
      { event: 'delta', data: 'a\nb' },
      { event: '', data: 'c' }
    ]);
  });
  it('accepts bare CR line endings, and a CR at the end of a chunk followed by LF counts as one break', async () => {
    expect(await dataOf(['data: a\r\rdata: b\r\r'])).toEqual(['a', 'b']);
    expect(await dataOf(['data: a\r', '\ndata: b\r\n\r\n'])).toEqual(['a\nb']);
  });
});

describe('ThinkSplitter', () => {
  it('separates reasoning and text even when tags are split', () => {
    const s = new ThinkSplitter();
    const segs = [...s.push('<thi'), ...s.push('nk>考え'), ...s.push('中</th'), ...s.push('ink>答え'), ...s.flush()];
    const merged: Record<string, string> = { text: '', reasoning: '' };
    for (const g of segs) merged[g.kind] += g.text;
    expect(merged).toEqual({ text: '答え', reasoning: '考え中' });
  });
  it('keeps tag-like strings as text', () => {
    const s = new ThinkSplitter();
    const segs = [...s.push('a < b <th'), ...s.push('e end'), ...s.flush()];
    expect(segs.map((x) => x.text).join('')).toBe('a < b <the end');
    expect(segs.every((x) => x.kind === 'text')).toBe(true);
  });
  it('flushes an unclosed block as reasoning and a held-back partial tag as text', () => {
    const open = new ThinkSplitter();
    expect([...open.push('<think>still thinking'), ...open.flush()]).toEqual([{ kind: 'reasoning', text: 'still thinking' }]);
    const partial = new ThinkSplitter();
    expect(partial.push('answer <thi')).toEqual([{ kind: 'text', text: 'answer ' }]);
    expect(partial.flush()).toEqual([{ kind: 'text', text: '<thi' }]);
  });
  it('handles several blocks in one chunk', () => {
    const s = new ThinkSplitter();
    expect(s.push('a<think>r1</think>b<think>r2</think>c')).toEqual([
      { kind: 'text', text: 'a' },
      { kind: 'reasoning', text: 'r1' },
      { kind: 'text', text: 'b' },
      { kind: 'reasoning', text: 'r2' },
      { kind: 'text', text: 'c' }
    ]);
  });
});

const cfg: ProviderConfig = { ...providerConfigOf('venice')!, id: 'p1', baseUrl: 'https://api.venice.ai/api/v1' };
const cred = { keyId: 'venice' };

function fakeTransport(body: string[] | (() => Response), capture?: { url?: string; init?: RequestInit }): Transport {
  return {
    async fetch(url, init) {
      if (capture) {
        capture.url = url;
        capture.init = init;
      }
      if (typeof body === 'function') return body();
      return new Response(streamOf(body), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
  };
}

const sse = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;

describe('openAICompatibleAdapter.chat', () => {
  it('turns reasoning_content → content → usage (empty choices) into the right events', async () => {
    const capture: { url?: string; init?: RequestInit } = {};
    const t = fakeTransport(
      [
        sse({ choices: [{ delta: { reasoning_content: '考え' } }] }),
        sse({ choices: [{ delta: { reasoning_content: '中' } }] }),
        sse({ choices: [{ delta: { content: 'こん' } }] }),
        sse({ choices: [{ delta: { content: 'にちは' }, finish_reason: 'stop' }] }),
        sse({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 }, cost: { usd: 0.0012 } }),
        'data: [DONE]\n\n'
      ],
      capture
    );
    const ctrl = new AbortController();
    const evs = await collect(
      openAICompatibleAdapter.chat(cfg, venicePreset, cred, { model: 'm', messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }], signal: ctrl.signal }, t)
    );
    const types = evs.map((e) => e.type);
    expect(types).toEqual(['start', 'reasoning-start', 'reasoning-delta', 'reasoning-delta', 'reasoning-end', 'text-start', 'text-delta', 'text-delta', 'usage', 'text-end', 'done']);
    expect(ofType(evs, 'usage')[0]!.costUsd).toBe(0.0012);
    expect(JSON.parse(String(capture.init!.body))).toMatchObject({ venice_parameters: { include_venice_system_prompt: false }, stream: true });
    expect(capture.url).toBe('https://api.venice.ai/api/v1/chat/completions');
  });

  it('also separates <think>-tag reasoning', async () => {
    const t = fakeTransport([sse({ choices: [{ delta: { content: '<think>ふむ</think>' } }] }), sse({ choices: [{ delta: { content: '結論' }, finish_reason: 'stop' }] })]);
    const evs = await collect(openAICompatibleAdapter.chat(cfg, venicePreset, cred, { model: 'm', messages: [], signal: new AbortController().signal }, t));
    const r = ofType(evs, 'reasoning-delta').map((e) => e.delta).join('');
    const x = ofType(evs, 'text-delta').map((e) => e.delta).join('');
    expect(r).toBe('ふむ');
    expect(x).toBe('結論');
  });

  it('turns in-stream errors into classified error events', async () => {
    const t = fakeTransport([sse({ choices: [{ delta: { content: 'a' } }] }), sse({ error: { message: 'Model overloaded', retry_after: 3 } })]);
    const evs = await collect(openAICompatibleAdapter.chat(cfg, venicePreset, cred, { model: 'm', messages: [], signal: new AbortController().signal }, t));
    expect(evs.at(-1)).toMatchObject({ type: 'error', error: { kind: 'overloaded', retryAfterMs: 3000, detail: 'Model overloaded' } });
    // OpenRouter: the status in error.code, with finish_reason "error"
    const or = fakeTransport([sse({ error: { code: 429, message: 'Rate limited', metadata: { error_type: 'rate_limit_exceeded' } }, choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }] })]);
    const orEvs = await collect(openAICompatibleAdapter.chat(cfg, venicePreset, cred, { model: 'm', messages: [], signal: new AbortController().signal }, or));
    expect(orEvs.at(-1)).toMatchObject({ type: 'error', error: { kind: 'rate-limit', status: 429 } });
  });

  it('takes an event named error as one, whatever its data', async () => {
    const run = (body: string[]) => collect(openAICompatibleAdapter.chat(cfg, venicePreset, cred, { model: 'm', messages: [], signal: new AbortController().signal }, fakeTransport(body)));
    // LM Studio, for input longer than the context it loaded the model with: HTTP 200, then a bare JSON string
    const said =
      'Trying to keep the first 6012 tokens when context the overflows. However, the model is loaded with context length of only 4096 tokens, which is not enough. Try to load the model with a larger context length, or provide a shorter input';
    expect((await run([`event: error\ndata: ${JSON.stringify(said)}\n\n`])).at(-1)).toMatchObject({ type: 'error', error: { kind: 'context-length', detail: said } });
    expect((await run(['event: error\ndata: The model crashed\n\n'])).at(-1)).toMatchObject({ type: 'error', error: { kind: 'server', detail: 'The model crashed' } });
    expect((await run([`event: error\n${sse({ message: 'Too many requests', code: 'rate_limit' })}`])).at(-1)).toMatchObject({ type: 'error', error: { kind: 'rate-limit', detail: 'Too many requests' } });
    // An error body of the API's own is read as it is
    expect((await run([`event: error\n${sse({ error: { message: 'Busy', code: 'overloaded' } })}`])).at(-1)).toMatchObject({ type: 'error', error: { kind: 'overloaded', detail: 'Busy' } });
  });

  it('says so when the stream ends with neither an answer nor why it ended, and leaves an answer the model ended empty', async () => {
    const run = (body: string[]) => collect(openAICompatibleAdapter.chat(cfg, venicePreset, cred, { model: 'm', messages: [], signal: new AbortController().signal }, fakeTransport(body)));
    expect((await run(['data: [DONE]\n\n'])).at(-1)).toEqual({ type: 'error', error: { kind: 'server', message: tp('stream.emptyBody') } });
    expect((await run([sse({ choices: [{ delta: {}, finish_reason: 'stop' }] })])).at(-1)).toEqual({ type: 'done', reason: 'stop' });
    expect((await run([sse({ choices: [{ delta: { content: 'a' } }] })])).at(-1)).toEqual({ type: 'done', reason: 'stop' });
  });

  it('gives a key vault network failure the app text and the provider’s CORS hint', async () => {
    const t: Transport = {
      fetch: async () => {
        throw new ProviderFailure({ kind: 'network-or-cors', message: 'vault words' });
      }
    };
    const evs = await collect(openAICompatibleAdapter.chat(cfg, venicePreset, cred, { model: 'm', messages: [], signal: new AbortController().signal }, t));
    expect(evs[0]).toMatchObject({ type: 'error', error: { kind: 'network-or-cors', hint: venicePreset.corsHint } });
  });

  it('accumulates tool_calls fragments and parses JSON at tool-call-end', async () => {
    const t = fakeTransport([
      sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'web_search', arguments: '{"q":' } }] } }] }),
      sse({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"猫"}' } }] }, finish_reason: 'tool_calls' }] })
    ]);
    const evs = await collect(openAICompatibleAdapter.chat(cfg, venicePreset, cred, { model: 'm', messages: [], signal: new AbortController().signal }, t));
    expect(ofType(evs, 'tool-call-end')[0]!.input).toEqual({ q: '猫' });
    expect(evs[evs.length - 1]).toEqual({ type: 'done', reason: 'tool-calls' });
  });

  it('classifies HTTP 402 as insufficient-balance', async () => {
    const t = fakeTransport(() => new Response(JSON.stringify({ error: 'Insufficient balance' }), { status: 402 }));
    const evs = await collect(openAICompatibleAdapter.chat(cfg, venicePreset, cred, { model: 'm', messages: [], signal: new AbortController().signal }, t));
    expect(evs[0]).toMatchObject({ type: 'error', error: { kind: 'insufficient-balance' } });
  });

  it('turns Venice citations into source events (deduplicated)', async () => {
    const cit = { venice_parameters: { web_search_citations: [{ title: 'A', url: 'https://a.example/', content: 'x' }, { url: 'javascript:alert(1)' }] } };
    const t = fakeTransport([sse(cit), sse(cit), sse({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })]);
    const evs = await collect(openAICompatibleAdapter.chat(cfg, venicePreset, cred, { model: 'm', messages: [], signal: new AbortController().signal }, t));
    const sources = evs.filter((e) => e.type === 'source');
    expect(sources).toHaveLength(1);
  });
});

describe('an answer stopped or cut off', () => {
  // A first piece of text in each adapter's stream
  const adapters: [string, ProviderAdapter, ProviderPreset, string][] = [
    ['Chat Completions', openAICompatibleAdapter, venicePreset, sse({ choices: [{ delta: { content: 'a' } }] })],
    ['Responses', openaiResponsesAdapter, PRESETS.openai!, sse({ type: 'response.output_item.added', output_index: 0, item: { type: 'message' } }) + sse({ type: 'response.output_text.delta', output_index: 0, delta: 'a' })],
    ['Anthropic', anthropicAdapter, PRESETS.anthropic!, sse({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) + sse({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'a' } })],
    ['Gemini', geminiAdapter, PRESETS.gemini!, sse({ candidates: [{ content: { parts: [{ text: 'a' }] } }] })]
  ];
  it.each(adapters)('%s closes the open block, then says it was stopped or cut off', async (_, adapter, preset, first) => {
    for (const [cut, kind] of [
      [false, 'aborted'],
      [true, 'network-or-cors']
    ] as const) {
      const ctrl = new AbortController();
      const body = new ReadableStream<Uint8Array>({
        start: (c) => c.enqueue(new TextEncoder().encode(first)),
        pull: (c) => (cut ? c.error(new TypeError('network error')) : ctrl.abort())
      });
      const evs = await collect(adapter.chat(cfg, preset, cred, { model: 'm', messages: [], signal: ctrl.signal }, fakeTransport(() => new Response(body))));
      expect(evs.slice(-2)).toEqual([
        { type: 'text-end', index: 0 },
        { type: 'error', error: { kind, message: tp(cut ? 'stream.disconnected' : 'stream.stopped') } }
      ]);
    }
  });
});

describe('requests with keys', () => {
  it('requests not going through the key vault (plainTransport) reject a key reference', async () => {
    await expect(plainTransport.fetch('https://api.venice.ai/api/v1/chat/completions', { method: 'POST' }, { keyId: 'venice' })).rejects.toThrow();
  });
  it('the Adapter never handles key values and only tells the Transport which key to attach', async () => {
    let seen: unknown;
    const t: Transport = {
      async fetch(_url, _init, auth) {
        seen = auth;
        return new Response(streamOf([sse({ choices: [{ delta: { content: 'x' }, finish_reason: 'stop' }] })]), { status: 200 });
      }
    };
    await collect(openAICompatibleAdapter.chat(cfg, venicePreset, { keyId: 'venice' }, { model: 'm', messages: [], signal: new AbortController().signal }, t));
    expect(seen).toEqual({ keyId: 'venice' });
  });
});

describe('Venice mapModel', () => {
  it('maps model_spec to ModelInfo', () => {
    const m = venicePreset.mapModel!(
      {
        id: 'venice-uncensored',
        model_spec: {
          name: 'Venice Uncensored',
          availableContextTokens: 128000,
          privacy: 'private',
          traits: ['most_uncensored'],
          pricing: { input: { usd: 0.2 }, output: { usd: 0.9 } },
          capabilities: { supportsFunctionCalling: true, supportsVision: false, supportsWebSearch: true }
        }
      },
      'p1'
    )!;
    expect(m.privacy).toBe('private');
    expect(m.capabilities.tools).toBe(true);
    expect(m.pricing?.outputPerMTok).toBe(0.9);
  });
});

describe('toOpenAIMessages', () => {
  it('converts tool results into tool messages', () => {
    const out = toOpenAIMessages([
      {
        id: 'a',
        role: 'assistant',
        parts: [{ type: 'tool', toolCallId: 'c1', name: 'x', argsText: '{}', state: 'output-available', modelOutput: 'R' }]
      }
    ]);
    expect(out[0]).toMatchObject({ tool_calls: [{ id: 'c1' }] });
    expect(out[1]).toEqual({ role: 'tool', tool_call_id: 'c1', content: 'R' });
  });
});

describe('classifyError', () => {
  it('maps PRO_ONLY_MODEL to model-unavailable', () => {
    expect(classifyError(401, { error: { code: 'PRO_ONLY_MODEL' } }).kind).toBe('model-unavailable');
  });
  it('reads retry-after on 429', () => {
    expect(classifyError(429, null, '5').retryAfterMs).toBe(5000);
  });
});

describe('prompt cache', () => {
  it('sends a cache key to Venice and reads the cached and written token counts', async () => {
    const capture: { url?: string; init?: RequestInit } = {};
    const t = fakeTransport(
      [
        sse({ choices: [{ delta: { content: 'x' }, finish_reason: 'stop' }] }),
        sse({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 80, cache_creation_input_tokens: 15 } } })
      ],
      capture
    );
    const evs = await collect(openAICompatibleAdapter.chat(cfg, venicePreset, cred, { model: 'm', messages: [], cacheKey: 'conv-1', signal: new AbortController().signal }, t));
    expect(JSON.parse(String(capture.init!.body))).toMatchObject({ prompt_cache_key: 'conv-1' });
    expect(ofType(evs, 'usage')[0]!.usage).toMatchObject({ cachedInputTokens: 80, cacheWriteTokens: 15 });
  });
});

describe('balance APIs', () => {
  // Response shapes from each provider's docs (2026-11-26)
  it('read the USD balance, or this key’s limit left on OpenRouter', () => {
    expect(PRESETS.venice!.balanceApi!.read({ data: { balances: { USD: 12.5, DIEM: 3 } } })).toBe(12.5);
    expect(PRESETS.openrouter!.balanceApi!.read({ data: { limit: 10, limit_remaining: 7.25 } })).toBe(7.25);
    expect(PRESETS.openrouter!.balanceApi!.read({ data: { limit: null, limit_remaining: null } })).toBeUndefined();
    expect(PRESETS.deepseek!.balanceApi!.read({ balance_infos: [{ currency: 'CNY', total_balance: '50' }, { currency: 'USD', total_balance: '4.20' }] })).toBe(4.2);
    expect(PRESETS.deepseek!.balanceApi!.read({ balance_infos: [{ currency: 'CNY', total_balance: '50' }] })).toBeUndefined();
    expect(PRESETS.nanogpt!.balanceApi!.read({ usd_balance: '1.75', nano_balance: '9' })).toBe(1.75);
  });
});

describe('flex tier', () => {
  const flexPreset = { ...venicePreset, id: 'flexy', transformRequest: undefined, ...flexTier(0.5) };
  const ask = (t: Transport, flex: boolean) =>
    collect(
      openAICompatibleAdapter.chat(
        cfg,
        flexPreset,
        cred,
        {
          model: 'm',
          messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
          providerOptions: { flexy: flexPreset.requestOptions!({ purpose: 'chat', webSearch: 'off', settings: { flex: flex } }) ?? {} },
          signal: new AbortController().signal
        },
        t
      )
    );
  const answer = (tier: string) => [
    sse({ service_tier: tier, choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }),
    sse({ service_tier: tier, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } }),
    'data: [DONE]\n\n'
  ];

  it('asks for flex only when the setting is on, and prices an answer flex served at its share', async () => {
    const bodies: unknown[] = [];
    const t: Transport = {
      async fetch(_url, init) {
        bodies.push(JSON.parse(String(init.body)));
        return new Response(streamOf(answer('flex')), { status: 200 });
      }
    };
    const evs = await ask(t, true);
    expect(bodies[0]).toMatchObject({ service_tier: 'flex' });
    const usage = ofType(evs, 'usage')[0]!;
    expect(usage.usage.priceFactor).toBe(0.5);
    expect(estimateCost(usage.usage, { inputPerMTok: 1, outputPerMTok: 2, currency: 'USD' })).toBeCloseTo((10 * 1 + 5 * 2) / 2 / 1e6);
    await ask(t, false);
    expect(bodies[1]).not.toHaveProperty('service_tier');
  });

  it('sends a request flex refuses again in the standard tier, priced in full', async () => {
    const bodies: unknown[] = [];
    const t: Transport = {
      async fetch(_url, init) {
        bodies.push(JSON.parse(String(init.body)));
        return bodies.length === 1
          ? new Response(JSON.stringify({ error: { message: 'Resource unavailable' } }), { status: 429 })
          : new Response(streamOf(answer('default')), { status: 200 });
      }
    };
    const evs = await ask(t, true);
    expect(bodies.map((b) => fieldsOf(b).service_tier)).toEqual(['flex', undefined]);
    expect(evs.some((e) => e.type === 'error')).toBe(false);
    expect(ofType(evs, 'usage')[0]!.usage.priceFactor).toBeUndefined();
  });
});
