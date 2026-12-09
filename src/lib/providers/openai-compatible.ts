// OpenAI-compatible Chat Completions adapter (every provider but Anthropic and Gemini, the custom ones added at build time included)
import type {
  ParamList,
  ChatMessage,
  ChatRequest,
  AuthRef,
  ModelInfo,
  ProviderAdapter,
  ProviderConfig,
  ProviderError,
  ProviderEvent,
  ProviderPreset,
  MediaPart,
  Part,
  Transport
} from './types';
import { parseSSE } from './sse';
import { ThinkSplitter } from './think-splitter';
import { classifyError, failureOf, isAbort, ProviderFailure, sendOrFail } from './errors';
import { t as tp } from './messages';

/** A number from a JSON number or numeric string */
export function numberOf(x: unknown): number | undefined {
  const n = typeof x === 'string' ? parseFloat(x) : x;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

/**
 * What the model reads for a tool call that failed, was denied or never ended, its answer stopped first (undefined for
 * one that ran): in English, whatever the UI language. The app's own texts come as modelError; a tool's raw error and
 * the user's reason as they are
 */
export function toolFailureText(t: Extract<Part, { type: 'tool' }>): string | undefined {
  if (t.state === 'output-denied') {
    const reason = t.modelError ?? t.approval?.reason;
    return reason ? `The user denied running this tool. ${reason}` : 'The user denied running this tool.';
  }
  if (t.state === 'output-error') return `The tool failed: ${t.modelError ?? t.error ?? ''}`;
  if (t.state === 'input-available') return 'The answer was stopped before this call finished, so whether it ran is unknown.';
  if (t.state === 'input-streaming' || t.state === 'approval-requested') return 'The tool did not run: the answer was stopped before it did.';
  return undefined;
}

/** What the model reads as a tool call's result: what went wrong, or the tool's output as text */
export function toolResultText(t: Extract<Part, { type: 'tool' }>): string {
  return toolFailureText(t) ?? (typeof t.modelOutput === 'string' ? t.modelOutput : JSON.stringify(t.modelOutput ?? null));
}

export function joinUrl(base: string, path: string): string {
  // "../x" climbs out of the base path (e.g. a model list kept beside /v1)
  if (path.startsWith('../')) return new URL(path, base.replace(/\/+$/, '') + '/').toString();
  return base.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '');
}

/**
 * Send a request to a provider (its connection's headers added). Not reaching it, or an error answer, throws a
 * ProviderFailure with the common error
 */
export function send(cfg: ProviderConfig, preset: ProviderPreset, transport: Transport, auth: AuthRef | undefined, path: string, init: RequestInit & { headers: Record<string, string> }): Promise<Response> {
  return sendOrFail(() => transport.fetch(joinUrl(cfg.baseUrl, path), { ...init, headers: { ...init.headers, ...cfg.headers } }, auth), preset.corsHint);
}

/** A body to send instead of one the provider refused with this error (undefined: the refusal stands) */
export type Fallback = (body: Record<string, any>, error: ProviderError) => Record<string, any> | undefined;

/** The flex tier can refuse a request (busy, or not offered for this model): once more in the standard tier */
export const standardTier: Fallback = (body, e) => {
  if (body.service_tier !== 'flex' || e.status === undefined || e.status === 401 || e.status === 403) return undefined;
  const { service_tier: _flex, ...standard } = body;
  return standard;
};

/** Whether a request asks for the flex tier: the connection has one and its setting is on */
export const asksFlex = (preset: ProviderPreset, req: ChatRequest) => !!preset.flex && req.providerOptions?.[preset.id]?.service_tier === 'flex';

/** POST a streaming request; a refused one is sent again as the first fallback that takes it says, each fallback once */
export async function postStream(cfg: ProviderConfig, preset: ProviderPreset, transport: Transport, auth: AuthRef | undefined, path: string, body: Record<string, any>, signal: AbortSignal, fallbacks: Fallback[]): Promise<Response> {
  const left = [...fallbacks];
  for (;;) {
    try {
      return await send(cfg, preset, transport, auth, path, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body: JSON.stringify(body), signal });
    } catch (e) {
      if (!(e instanceof ProviderFailure)) throw e;
      let next: Record<string, any> | undefined;
      const i = left.findIndex((f) => (next = f(body, e.error)) !== undefined);
      if (i < 0 || !next) throw e;
      left.splice(i, 1);
      body = next;
    }
  }
}

/** A message's text: its text parts, and the text of media parts that go without their file */
export function textOf(parts: Part[]): string {
  return parts.map((p) => (p.type === 'text' ? p.text : p.type === 'media' && !p.data ? (p.text ?? '') : '')).join('');
}

/** Media parts that go as themselves (filled for the request) */
export const mediaOf = (parts: Part[]): MediaPart[] => parts.filter((p): p is MediaPart => p.type === 'media' && !!p.data);

/** A media part as a Chat Completions content part: an image, or a PDF as a file (where the provider reads them) */
const openAIMedia = (m: MediaPart) =>
  m.mimeType === 'application/pdf'
    ? { type: 'file', file: { filename: m.name, file_data: `data:${m.mimeType};base64,${m.data}` } }
    : { type: 'image_url', image_url: { url: `data:${m.mimeType};base64,${m.data}` } };

/**
 * An answer's steps (split at step-start), each with its parts in order: an earlier answer is sent step by step, as
 * its steps were sent while it was written, so a request starts as the one before it did (prompt cache)
 */
export function stepsOf(parts: Part[]): Part[][] {
  const out: Part[][] = [[]];
  for (const p of parts) {
    if (p.type === 'step-start') out.push([]);
    else out[out.length - 1].push(p);
  }
  return out.filter((s) => s.length);
}

/** Normalized messages → OpenAI format */
export function toOpenAIMessages(messages: ChatMessage[]): any[] {
  const out: any[] = [];
  for (const m of messages) {
    if (m.role !== 'assistant') {
      const text = textOf(m.parts);
      const media = m.role === 'user' ? mediaOf(m.parts) : [];
      out.push({ role: m.role, content: media.length ? [...media.map(openAIMedia), ...(text ? [{ type: 'text', text }] : [])] : text });
      continue;
    }
    const steps = stepsOf(m.parts);
    steps.forEach((step) => {
      const toolParts = step.filter((p) => p.type === 'tool') as Extract<ChatMessage['parts'][number], { type: 'tool' }>[];
      const msg: any = { role: 'assistant', content: textOf(step) };
      // The step's own reasoning (reasoning another provider signed is not this one's to read)
      const reasoning = step.map((p) => (p.type === 'reasoning' && !p.signature ? p.text : '')).join('');
      if (reasoning) msg.reasoning_content = reasoning;
      if (toolParts.length > 0) {
        msg.tool_calls = toolParts.map((t) => ({
          id: t.toolCallId,
          type: 'function',
          function: { name: t.name, arguments: t.argsText || JSON.stringify(t.input ?? {}) }
        }));
      }
      out.push(msg);
      // Every call gets its result (one a stopped answer left unfinished says so): a call without one is refused
      for (const t of toolParts) out.push({ role: 'tool', tool_call_id: t.toolCallId, content: toolResultText(t) });
      // A tool message carries text only: what the results show as files comes next, in a user message of its own
      const shown = toolParts.flatMap((t) => mediaOf(t.modelMedia ?? []).map((media) => ({ call: t, media })));
      if (shown.length)
        out.push({
          role: 'user',
          content: shown.flatMap(({ call, media }) => [{ type: 'text', text: `[${media.name}, given by the ${call.name} call ${call.toolCallId}:]` }, openAIMedia(media)])
        });
    });
  }
  return out;
}

/** Strip reasoning_content for APIs that do not accept reasoning being sent back */
function limitReasoning(msgs: any[], mode: 'always' | 'tool-turns' | 'never'): any[] {
  if (mode === 'always') return msgs;
  return msgs.map((m) => {
    if (m.role !== 'assistant' || m.reasoning_content === undefined) return m;
    if (mode === 'tool-turns' && m.tool_calls?.length) return m;
    const { reasoning_content: _r, ...rest } = m;
    return rest;
  });
}

/** The Chat Completions parameters buildChatBody sends or leaves out; each preset adds its own and overrides these */
export const CHAT_COMPLETIONS_PARAMS: ParamList = {
  model: { auto: "the chat's model" },
  messages: { auto: 'the conversation' },
  stream: { auto: 'the answer shows as it is written' },
  stream_options: { auto: 'include_usage: the tokens of each answer' },
  temperature: { offered: 'Settings → Chat; the model list does not say which models take it' },
  max_completion_tokens: { offered: "the chat's answer length, up to the model list's longest" },
  reasoning_effort: { out: "an OpenAI-style model list gives no levels; each preset that knows them (from its list or its docs) offers it" },
  tools: { auto: "the app's tools the chat has on" },
  tool_choice: { auto: 'what a side job or a page asks for' },
  response_format: { auto: 'JSON a side job or a page asks for' },
  top_p: { out: 'not yet offered' },
  stop: { out: 'not yet offered' },
  seed: { out: 'not yet offered' },
  frequency_penalty: { out: 'not yet offered' },
  presence_penalty: { out: 'not yet offered' }
};

export function buildChatBody(preset: ProviderPreset, req: ChatRequest): Record<string, any> {
  const p = req.params ?? {};
  let body: Record<string, any> = {
    model: req.model,
    messages: limitReasoning(toOpenAIMessages(req.messages), preset.reasoningResend ?? 'always'),
    stream: true,
    stream_options: { include_usage: true }
  };
  if (p.temperature !== undefined) body.temperature = p.temperature;
  if (p.maxTokens !== undefined) body.max_completion_tokens = p.maxTokens;
  if (p.reasoningEffort) body.reasoning_effort = p.reasoningEffort;
  if (req.tools?.length) {
    body.tools = req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    const choice = req.toolChoice;
    if (choice) body.tool_choice = typeof choice === 'string' ? choice : { type: 'function', function: { name: choice.name } };
  }
  const format = req.responseFormat;
  if (format?.type === 'json') body.response_format = { type: 'json_object' };
  else if (format) body.response_format = { type: 'json_schema', json_schema: { name: format.name, schema: format.schema, ...(format.strict !== undefined ? { strict: format.strict } : {}) } };
  if (asksFlex(preset, req)) body.service_tier = 'flex';
  if (preset.transformRequest) body = preset.transformRequest(body, req);
  return body;
}

export const openAICompatibleAdapter: ProviderAdapter = {
  async listModels(cfg, preset, transport, auth): Promise<ModelInfo[]> {
    const res = await send(cfg, preset, transport, auth, preset.modelsPath ?? 'models', { method: 'GET', headers: { Accept: 'application/json' } });
    const json = await res.json();
    const list: any[] = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : [];
    const mapped: ModelInfo[] = [];
    for (const raw of list) {
      const m = preset.mapModel ? preset.mapModel(raw, cfg.id) : defaultMapModel(raw, cfg.id);
      if (m) mapped.push(m);
    }
    return mapped;
  },

  chat(cfg, preset, auth, req, transport) {
    return streamChat(cfg, preset, auth, req, transport);
  }
};

function defaultMapModel(raw: any, providerId: string): ModelInfo | null {
  if (!raw?.id) return null;
  return { providerId, id: String(raw.id), name: String(raw.name ?? raw.id), capabilities: {}, privacy: 'unknown', source: 'fetched' };
}

async function* streamChat(
  cfg: ProviderConfig,
  preset: ProviderPreset,
  auth: AuthRef | undefined,
  req: ChatRequest,
  transport: Transport
): AsyncGenerator<ProviderEvent> {
  let res: Response;
  try {
    res = await postStream(cfg, preset, transport, auth, 'chat/completions', buildChatBody(preset, req), req.signal, [standardTier]);
  } catch (e) {
    yield { type: 'error', error: failureOf(e, preset.corsHint) };
    return;
  }
  if (!res.body) {
    yield { type: 'error', error: { kind: 'server', message: tp('stream.emptyBody') } };
    return;
  }

  yield { type: 'start' };
  if (preset.readHeaders) for (const ev of preset.readHeaders(res.headers)) yield ev;
  const state = new StreamState();
  const seenSources = new Set<string>();
  let finishReason: ProviderEvent & { type: 'done' } = { type: 'done', reason: 'stop' };
  let gotFinish = false;
  // The tier that served the answer, as the response says (priced lower when it was flex)
  let tier: string | undefined;

  try {
    for await (const msg of parseSSE(res.body, req.signal)) {
      const data = msg.data.trim();
      if (data === '[DONE]') break;
      let chunk: any;
      try {
        chunk = JSON.parse(data);
      } catch {
        continue; // ignore broken chunks
      }
      if (chunk?.error) {
        yield* state.closeAll();
        // Sent after the answer started (OpenRouter, NanoGPT, LiteLLM): the status, when given, is in the error's code or status
        const e = chunk.error;
        yield { type: 'error', error: classifyError(numberOf(e?.code) ?? numberOf(e?.status), chunk) };
        return;
      }
      if (preset.parseExtra) {
        for (const ev of preset.parseExtra(chunk, seenSources)) yield ev;
      }
      if (typeof chunk?.service_tier === 'string') tier = chunk.service_tier;
      const choice = Array.isArray(chunk?.choices) ? chunk.choices[0] : undefined;
      if (choice) {
        const delta = choice.delta ?? choice.message ?? {};
        const reasoning = delta.reasoning_content ?? delta.reasoning;
        if (typeof reasoning === 'string' && reasoning) yield* state.reasoning(reasoning);
        if (typeof delta.content === 'string' && delta.content) yield* state.content(delta.content);
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) yield* state.toolCall(tc);
        }
        if (choice.finish_reason) {
          gotFinish = true;
          finishReason = { type: 'done', reason: mapFinish(choice.finish_reason) };
        }
      }
      const usage = chunk?.usage ?? chunk?.x_groq?.usage;
      if (usage) {
        const u = usage;
        const cost = chunk.cost?.usd ?? u.cost?.usd ?? (typeof u.cost === 'number' ? u.cost : undefined);
        yield {
          type: 'usage',
          usage: {
            inputTokens: u.prompt_tokens,
            cachedInputTokens: u.prompt_tokens_details?.cached_tokens ?? u.cache_read_input_tokens ?? u.prompt_cache_hit_tokens ?? undefined,
            cacheWriteTokens: u.prompt_tokens_details?.cache_write_tokens ?? u.prompt_tokens_details?.cache_creation_input_tokens ?? u.cache_creation_input_tokens ?? undefined,
            outputTokens: u.completion_tokens,
            reasoningTokens: u.completion_tokens_details?.reasoning_tokens,
            ...(tier === 'flex' && preset.flex ? { priceFactor: preset.flex.priceFactor } : {})
          },
          costUsd: typeof cost === 'number' ? cost : undefined
        };
      }
    }
  } catch (e) {
    yield* state.closeAll();
    if (isAbort(e) || req.signal.aborted) {
      yield { type: 'error', error: { kind: 'aborted', message: tp('stream.stopped') } };
    } else {
      yield { type: 'error', error: { kind: 'network-or-cors', message: tp('stream.disconnected') } };
    }
    return;
  }
  if (req.signal.aborted) {
    yield* state.closeAll();
    yield { type: 'error', error: { kind: 'aborted', message: tp('stream.stopped') } };
    return;
  }
  yield* state.closeAll();
  if (!gotFinish && state.toolIndexMap.size > 0) finishReason = { type: 'done', reason: 'tool-calls' };
  yield finishReason;
}

function mapFinish(r: string): 'stop' | 'length' | 'tool-calls' | 'content-filter' {
  if (r === 'length') return 'length';
  if (r === 'tool_calls' || r === 'function_call') return 'tool-calls';
  if (r === 'content_filter') return 'content-filter';
  return 'stop';
}

/** State for converting chunks into block-level events */
class StreamState {
  private nextIndex = 0;
  private open: { kind: 'text' | 'reasoning'; index: number } | null = null;
  private splitter = new ThinkSplitter();
  toolIndexMap = new Map<number, { index: number; args: string; id: string; name: string }>();

  *reasoning(delta: string): Generator<ProviderEvent> {
    yield* this.emit('reasoning', delta);
  }

  *content(delta: string): Generator<ProviderEvent> {
    for (const seg of this.splitter.push(delta)) yield* this.emit(seg.kind, seg.text);
  }

  *toolCall(tc: any): Generator<ProviderEvent> {
    const key = typeof tc.index === 'number' ? tc.index : this.toolIndexMap.size;
    let entry = this.toolIndexMap.get(key);
    if (!entry) {
      yield* this.closeOpen();
      entry = { index: this.nextIndex++, args: '', id: tc.id ?? `call_${key}_${Date.now()}`, name: tc.function?.name ?? '' };
      this.toolIndexMap.set(key, entry);
      yield { type: 'tool-call-start', index: entry.index, toolCallId: entry.id, name: entry.name };
    }
    const args = tc.function?.arguments;
    if (typeof args === 'string' && args) {
      entry.args += args;
      yield { type: 'tool-call-delta', index: entry.index, argsDelta: args };
    }
  }

  private *emit(kind: 'text' | 'reasoning', text: string): Generator<ProviderEvent> {
    if (!text) return;
    if (!this.open || this.open.kind !== kind) {
      yield* this.closeOpen();
      this.open = { kind, index: this.nextIndex++ };
      yield { type: kind === 'text' ? 'text-start' : 'reasoning-start', index: this.open.index };
    }
    yield { type: kind === 'text' ? 'text-delta' : 'reasoning-delta', index: this.open.index, delta: text };
  }

  private *closeOpen(): Generator<ProviderEvent> {
    if (this.open) {
      yield { type: this.open.kind === 'text' ? 'text-end' : 'reasoning-end', index: this.open.index };
      this.open = null;
    }
  }

  *closeAll(): Generator<ProviderEvent> {
    for (const seg of this.splitter.flush()) yield* this.emit(seg.kind, seg.text);
    yield* this.closeOpen();
    for (const t of this.toolIndexMap.values()) {
      let input: unknown = {};
      let parseError: string | undefined;
      if (t.args) {
        try {
          input = JSON.parse(t.args);
        } catch (e) {
          parseError = String(e);
        }
      }
      yield { type: 'tool-call-end', index: t.index, input, parseError };
    }
    this.toolIndexMap.clear();
  }
}
