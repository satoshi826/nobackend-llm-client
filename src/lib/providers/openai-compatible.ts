// OpenAI-compatible Chat Completions adapter (every provider but Anthropic and Gemini, the custom ones added at build time included)
import type {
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
  Transport,
  Usage
} from './types';
import { Blocks, parseArgs, streamAnswer } from './stream';
import { ThinkSplitter } from './think-splitter';
import { classifyError, ProviderFailure } from './errors';
import { t as tp } from './messages';
import { send } from './send';
import { fieldsOf, isRecord, listOf, numberOf, stringOf } from '../parse';

/** A call's arguments as they go back to the model: as it sent them, never as the app prepared them to run */
export const sentArgs = (t: Extract<Part, { type: 'tool' }>): string => t.argsText || '{}';

/** sentArgs as an object, for an API that takes them so ({} when they do not parse) */
export const sentInput = (t: Extract<Part, { type: 'tool' }>): Record<string, unknown> => fieldsOf(parseArgs(sentArgs(t)).input);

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

/** A Chat Completions content part as the app sends it */
type ContentPart =
  | { type: 'text'; text: string; cache_control?: { type: 'ephemeral'; ttl?: '1h' } }
  | { type: 'image_url'; image_url: { url: string } }
  | { type: 'file'; file: { filename: string; file_data: string } };

/** A Chat Completions message as the app sends it */
export type OpenAIMessage =
  | { role: 'system' | 'user'; content: string | ContentPart[] }
  | { role: 'assistant'; content: string; reasoning_content?: string; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[] }
  | { role: 'tool'; tool_call_id: string; content: string };

/** A Chat Completions request body as buildChatBody makes it; a preset's transformRequest adds its provider's own fields */
export interface ChatBody {
  model: string;
  messages: OpenAIMessage[];
  stream: true;
  stream_options: { include_usage: true };
  temperature?: number;
  max_completion_tokens?: number;
  reasoning_effort?: string;
  tools?: unknown[];
  tool_choice?: string | { type: 'function'; function: { name: string } };
  response_format?: { type: 'json_object' } | { type: 'json_schema'; json_schema: { name: string; schema: Record<string, unknown>; strict?: boolean } };
  service_tier?: 'flex';
  [field: string]: unknown;
}

/** A body to send instead of one the provider refused with this error (undefined: the refusal stands) */
export type Fallback<B> = (body: B, error: ProviderError) => B | undefined;

/** The flex tier can refuse a request (busy, or not offered for this model): once more in the standard tier */
export function standardTier<B extends { service_tier?: 'flex' }>(body: B, e: ProviderError): B | undefined {
  if (body.service_tier !== 'flex' || e.status === undefined || e.status === 401 || e.status === 403) return undefined;
  const standard = { ...body };
  delete standard.service_tier;
  return standard;
}

/**
 * A request refused because of its tools, once more without them. Only for a connection whose model list says nothing of
 * capabilities (defaultMapModel offers its models tools): the server may run a model that has none (Ollama), or not be
 * set up for them (vLLM, llama.cpp's server). Its status alone does not tell (400, 404 or 500), so its words do
 */
export function withoutTools(body: ChatBody, e: ProviderError): ChatBody | undefined {
  const refusal = e.kind === 'bad-request' || e.kind === 'server' || e.kind === 'model-unavailable';
  if (!body.tools || !refusal || !/\btools?\b|tool_|function.?call/i.test(e.detail ?? '')) return undefined;
  const { tools: _tools, tool_choice: _choice, ...rest } = body;
  return rest;
}

/** Whether a request asks for the flex tier: the connection has one that takes the model, and its setting is on */
export const asksFlex = (preset: ProviderPreset, req: ChatRequest) => !!preset.flex && (preset.flex.serves?.(req.model) ?? true) && req.providerOptions?.[preset.id]?.service_tier === 'flex';

/** POST a streaming request; a refused one is sent again as the first fallback that takes it says, each fallback once */
export async function postStream<B>(cfg: ProviderConfig, preset: ProviderPreset, transport: Transport, auth: AuthRef | undefined, path: string, body: B, signal: AbortSignal, fallbacks: Fallback<B>[] = []): Promise<Response> {
  const left = [...fallbacks];
  for (;;) {
    try {
      return await send(cfg, preset, transport, auth, path, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body: JSON.stringify(body), signal });
    } catch (e) {
      if (!(e instanceof ProviderFailure)) throw e;
      const next = firstFallback(left, body, e.error);
      if (!next) throw e;
      left.splice(left.indexOf(next.fallback), 1);
      body = next.body;
    }
  }
}

/** The first fallback that takes a refused body, and the body it sends instead (the ones after it are not asked) */
function firstFallback<B>(fallbacks: Fallback<B>[], body: B, error: ProviderError): { fallback: Fallback<B>; body: B } | undefined {
  for (const fallback of fallbacks) {
    const next = fallback(body, error);
    if (next !== undefined) return { fallback, body: next };
  }
  return undefined;
}

/** A message's text: its text parts, and the text of media parts that go without their file */
export function textOf(parts: Part[]): string {
  return parts.map((p) => (p.type === 'text' ? p.text : p.type === 'media' && !p.data ? (p.text ?? '') : '')).join('');
}

/**
 * The step a message keeps as the provider sent it (vendorState.providerContent), when that provider made it: its
 * blocks, and the container its code ran in
 */
export function keptStepOf(m: ChatMessage, provider: string): { content: unknown[]; container?: string } | undefined {
  const kept = fieldsOf(m.vendorState?.providerContent);
  const content = listOf(kept.content);
  return kept.provider === provider && content.length ? { content: [...content], container: stringOf(kept.container) } : undefined;
}

/** Media parts that go as themselves (filled for the request) */
export const mediaOf = (parts: Part[]): MediaPart[] => parts.filter((p): p is MediaPart => p.type === 'media' && !!p.data);

/** A media part as a Chat Completions content part: an image, or a PDF as a file (where the provider reads them) */
const openAIMedia = (m: MediaPart): ContentPart =>
  m.mimeType === 'application/pdf'
    ? { type: 'file', file: { filename: m.name, file_data: `data:${m.mimeType};base64,${m.data}` } }
    : { type: 'image_url', image_url: { url: `data:${m.mimeType};base64,${m.data}` } };

/**
 * An answer's steps (split at step-start), each with its parts in order: an earlier answer is sent step by step, as
 * its steps were sent while it was written, so a request starts as the one before it did (prompt cache)
 */
export function stepsOf(parts: Part[]): Part[][] {
  let step: Part[] = [];
  const out = [step];
  for (const p of parts) {
    if (p.type === 'step-start') out.push((step = []));
    else step.push(p);
  }
  return out.filter((s) => s.length);
}

/** Normalized messages → OpenAI format */
export function toOpenAIMessages(messages: ChatMessage[]): OpenAIMessage[] {
  const out: OpenAIMessage[] = [];
  for (const m of messages) {
    if (m.role !== 'assistant') {
      const text = textOf(m.parts);
      const media = m.role === 'user' ? mediaOf(m.parts) : [];
      out.push({ role: m.role, content: media.length ? [...media.map(openAIMedia), ...(text ? [{ type: 'text' as const, text }] : [])] : text });
      continue;
    }
    const steps = stepsOf(m.parts);
    steps.forEach((step) => {
      const toolParts = step.filter((p) => p.type === 'tool');
      const msg: OpenAIMessage = { role: 'assistant', content: textOf(step) };
      // The step's own reasoning (reasoning another provider signed is not this one's to read)
      const reasoning = step.map((p) => (p.type === 'reasoning' && !p.signature ? p.text : '')).join('');
      if (reasoning) msg.reasoning_content = reasoning;
      if (toolParts.length > 0) {
        msg.tool_calls = toolParts.map((t) => ({
          id: t.toolCallId,
          type: 'function',
          function: { name: t.name, arguments: sentArgs(t) }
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
function limitReasoning(msgs: OpenAIMessage[], mode: 'always' | 'tool-turns' | 'never'): OpenAIMessage[] {
  if (mode === 'always') return msgs;
  return msgs.map((m) => {
    if (m.role !== 'assistant' || m.reasoning_content === undefined) return m;
    if (mode === 'tool-turns' && m.tool_calls?.length) return m;
    const { reasoning_content: _r, ...rest } = m;
    return rest;
  });
}

export function buildChatBody(preset: ProviderPreset, req: ChatRequest): ChatBody {
  const p = req.params ?? {};
  const body: ChatBody = {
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
  return preset.transformRequest ? preset.transformRequest(body, req) : body;
}

export const openAICompatibleAdapter: ProviderAdapter = {
  async listModels(cfg, preset, transport, auth): Promise<ModelInfo[]> {
    const get = async (path: string, auth?: AuthRef): Promise<unknown> => (await send(cfg, preset, transport, auth, path, { method: 'GET', headers: { Accept: 'application/json' } })).json();
    const own = await preset.ownModels?.((path) => get(path), cfg);
    if (own) return own;
    const json = await get(preset.modelsPath ?? 'models', auth);
    const mapped: ModelInfo[] = [];
    for (const raw of listOf(isRecord(json) ? json.data : json)) {
      const m = preset.mapModel ? preset.mapModel(raw, cfg.id) : defaultMapModel(raw, cfg.id, !!preset.ownModels);
      if (m) mapped.push(m);
    }
    return mapped;
  },

  chat: streamChat
};

/**
 * A model of a list that says nothing of capabilities. It is offered tools, as most open-weight models can call them; a
 * server that refuses them is asked again without (withoutTools). local: of a server on the user's machine; vLLM's
 * list is known by its owner, and another may be one that passes requests on, so nothing is said of where it runs
 */
function defaultMapModel(raw: unknown, providerId: string, local: boolean): ModelInfo | null {
  const m = fieldsOf(raw);
  const id = stringOf(m.id);
  if (!id) return null;
  const vllm = m.owned_by === 'vllm';
  const contextLength = numberOf(m.max_model_len);
  return {
    providerId,
    id,
    name: stringOf(m.name) ?? id,
    ...(contextLength ? { contextLength } : {}),
    capabilities: { tools: true },
    privacy: local && vllm ? 'device' : 'unknown',
    ...(local ? { local: vllm ? { server: 'vllm' as const, loaded: true } : {} } : {}),
    source: 'fetched'
  };
}

/** A piece of a tool call, by the call's number in the stream */
interface ToolCallDelta {
  index?: number;
  id?: string;
  name?: string;
  args?: string;
}

/** What the reader takes from a Chat Completions chunk: an error sent after the answer started, or a piece of the answer */
type Chunk =
  | { type: 'error'; status?: number }
  | { type: 'delta'; tier?: string; reasoning?: string; content?: string; toolCalls: ToolCallDelta[]; finish?: string; usage?: Usage; costUsd?: number };

function parseChunk(raw: unknown): Chunk {
  const c = fieldsOf(raw);
  if (c.error || c.type === 'error') {
    // Sent after the answer started (OpenRouter, NanoGPT, LiteLLM): the status, when given, is in the error's code or status
    const e = fieldsOf(c.error);
    return { type: 'error', status: numberOf(e.code) ?? numberOf(e.status) };
  }
  const choice = fieldsOf(listOf(c.choices)[0]);
  const delta = fieldsOf(choice.delta ?? choice.message);
  const u = c.usage ?? fieldsOf(c.x_groq).usage;
  return {
    type: 'delta',
    tier: stringOf(c.service_tier),
    reasoning: stringOf(delta.reasoning_content ?? delta.reasoning),
    content: stringOf(delta.content),
    toolCalls: listOf(delta.tool_calls).filter(isRecord).map((tc) => {
      const f = fieldsOf(tc.function);
      return { index: typeof tc.index === 'number' ? tc.index : undefined, id: stringOf(tc.id), name: stringOf(f.name), args: stringOf(f.arguments) };
    }),
    finish: stringOf(choice.finish_reason),
    ...(isRecord(u) ? { usage: usageOf(u), costUsd: numberOf(fieldsOf(c.cost).usd) ?? numberOf(fieldsOf(u.cost).usd) ?? numberOf(u.cost) } : {})
  };
}

/** A Chat Completions usage object, with the fields each provider puts its cache counts in */
function usageOf(u: Record<string, unknown>): Usage {
  const prompt = fieldsOf(u.prompt_tokens_details);
  return {
    inputTokens: numberOf(u.prompt_tokens),
    cachedInputTokens: numberOf(prompt.cached_tokens) ?? numberOf(u.cache_read_input_tokens) ?? numberOf(u.prompt_cache_hit_tokens),
    cacheWriteTokens: numberOf(prompt.cache_write_tokens) ?? numberOf(prompt.cache_creation_input_tokens) ?? numberOf(u.cache_creation_input_tokens),
    outputTokens: numberOf(u.completion_tokens),
    reasoningTokens: numberOf(fieldsOf(u.completion_tokens_details).reasoning_tokens)
  };
}

function streamChat(cfg: ProviderConfig, preset: ProviderPreset, auth: AuthRef | undefined, req: ChatRequest, transport: Transport): AsyncIterable<ProviderEvent> {
  const state = new StreamState();
  let toolsRefused = false;
  const untooled: Fallback<ChatBody> = (body, e) => {
    const without = withoutTools(body, e);
    if (without) toolsRefused = true;
    return without;
  };
  const request = () => postStream(cfg, preset, transport, auth, 'chat/completions', buildChatBody(preset, req), req.signal, preset.mapModel ? [standardTier] : [standardTier, untooled]);
  return streamAnswer(req.signal, request, read, () => state.closeAll());

  async function* read(data: AsyncIterable<unknown>, res: Response): AsyncGenerator<ProviderEvent> {
    if (toolsRefused) yield { type: 'tools-refused' };
    if (preset.readHeaders) yield* preset.readHeaders(res.headers);
    const seenSources = new Set<string>();
    let finish: ProviderEvent | undefined;
    // The tier that served the answer, as the response says (priced lower when it was flex)
    let tier: string | undefined;
    for await (const raw of data) {
      const chunk = parseChunk(raw);
      if (chunk.type === 'error') {
        yield* state.closeAll();
        yield { type: 'error', error: classifyError(chunk.status, raw) };
        return;
      }
      if (preset.parseExtra) yield* preset.parseExtra(raw, seenSources);
      if (chunk.tier !== undefined) tier = chunk.tier;
      if (chunk.reasoning !== undefined) yield* state.blocks.add('reasoning', chunk.reasoning);
      if (chunk.content) yield* state.content(chunk.content);
      for (const tc of chunk.toolCalls) yield* state.toolCall(tc);
      if (chunk.finish) finish = { type: 'done', reason: mapFinish(chunk.finish) };
      if (chunk.usage)
        yield {
          type: 'usage',
          usage: { ...chunk.usage, ...(tier === 'flex' && preset.flex ? { priceFactor: preset.flex.priceFactor } : {}) },
          costUsd: chunk.costUsd
        };
    }
    yield* state.closeAll();
    // A stream that ends with neither an answer nor why it ended: the server failed without saying so
    yield finish ?? (state.empty ? { type: 'error', error: { kind: 'server', message: tp('stream.emptyBody') } } : { type: 'done', reason: 'stop' });
  }
}

function mapFinish(r: string): 'stop' | 'length' | 'tool-calls' | 'content-filter' {
  if (r === 'length') return 'length';
  if (r === 'tool_calls' || r === 'function_call') return 'tool-calls';
  if (r === 'content_filter') return 'content-filter';
  return 'stop';
}

/** State for converting chunks into block-level events */
class StreamState {
  readonly blocks = new Blocks();
  private splitter = new ThinkSplitter();
  /** The calls by their number in the stream */
  private tools = new Map<number, { index: number; args: string }>();

  /** Nothing of an answer came: no text, no reasoning, no call */
  get empty(): boolean {
    return this.blocks.empty;
  }

  *content(delta: string): Generator<ProviderEvent> {
    for (const seg of this.splitter.push(delta)) yield* this.blocks.add(seg.kind, seg.text);
  }

  *toolCall(tc: ToolCallDelta): Generator<ProviderEvent> {
    const key = tc.index ?? this.tools.size;
    let entry = this.tools.get(key);
    if (!entry) {
      entry = { index: yield* this.blocks.next(), args: '' };
      this.tools.set(key, entry);
      yield { type: 'tool-call-start', index: entry.index, toolCallId: tc.id ?? `call_${key}_${Date.now()}`, name: tc.name ?? '' };
    }
    if (tc.args) {
      entry.args += tc.args;
      yield { type: 'tool-call-delta', index: entry.index, argsDelta: tc.args };
    }
  }

  *closeAll(): Generator<ProviderEvent> {
    for (const seg of this.splitter.flush()) yield* this.blocks.add(seg.kind, seg.text);
    yield* this.blocks.close();
    for (const t of this.tools.values()) yield { type: 'tool-call-end', index: t.index, ...parseArgs(t.args) };
    this.tools.clear();
  }
}
