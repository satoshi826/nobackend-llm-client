// OpenAI's Chat Completions for pages (nbl.chat.completions.create): what a page sends, checked and turned into the
// app's messages for any provider's adapter, and the adapter's events turned back into a completion or its chunks.
// A subset: text messages (no images), tools the page runs itself, JSON answers, streaming. Anything else is refused
// with a TypeError that names it, never dropped.
import { fieldsOf, isRecord, listOf, messageOf } from '../parse';
import type { ChatMessage, ChatParams, Part, ProviderError, ProviderErrorKind, ProviderEvent, ResponseFormat, ToolChoice, ToolDefinition, Usage } from '../providers/types';

/** A request as checked: model is an id of nbl.models(), absent for the model of a new chat */
export interface CompletionRequest {
  model?: string;
  messages: ChatMessage[];
  params: ChatParams;
  tools?: ToolDefinition[];
  toolChoice?: ToolChoice;
  responseFormat?: ResponseFormat;
  stream: boolean;
  /** With stream: a last chunk gives the usage (stream_options.include_usage) */
  streamUsage: boolean;
}

export type FinishReason = 'stop' | 'length' | 'tool_calls' | 'content_filter';
export interface CompletionToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}
export interface CompletionUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  /** What the answer cost, reported by the provider or worked out from the model's prices; absent when not known */
  cost_usd?: number;
}
export interface Completion {
  id: string;
  object: 'chat.completion';
  created: number;
  model: string;
  choices: { index: 0; message: { role: 'assistant'; content: string | null; tool_calls?: CompletionToolCall[] }; finish_reason: FinishReason }[];
  usage: CompletionUsage;
}
export interface CompletionChunk {
  id: string;
  object: 'chat.completion.chunk';
  created: number;
  model: string;
  choices: {
    index: 0;
    delta: { role?: 'assistant'; content?: string; tool_calls?: { index: number; id?: string; type?: 'function'; function: { name?: string; arguments: string } }[] };
    finish_reason: FinishReason | null;
  }[];
  usage?: CompletionUsage;
}

/**
 * What the app keeps of an answer that called tools, by the calls' ids, for when the page sends it back: its reasoning
 * (with the provider's seal) and the provider's own blocks, which some APIs want back with the calls
 */
export interface KeptAnswer {
  reasoning: Part[];
  vendorState?: Record<string, unknown>;
}

const CALL = 'nbl.chat.completions.create';
const fail = (what: string): never => {
  throw new TypeError(`${CALL}: ${what}`);
};
type Obj = Record<string, unknown>;
/** Its keys that have a value (a key set to undefined counts as not given), refusing any not in `known` */
function given(o: Obj, where: string, known: string[]): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined) continue;
    if (!known.includes(k)) fail(`${where}${where ? '.' : ''}${k} is not supported.`);
    out[k] = v;
  }
  return out;
}
const str = (v: unknown, where: string) => (typeof v === 'string' ? v : fail(`${where} must be a string.`));

/** A message's content as text: a string, or text parts (null for an assistant message with tool calls) */
function contentText(v: unknown, where: string, nullable: boolean): string {
  if (typeof v === 'string') return v;
  if (v === null && nullable) return '';
  if (!Array.isArray(v)) return fail(`${where} must be a string or an array of text parts.`);
  return v
    .map((p, i) => {
      const at = `${where}[${i}]`;
      if (!isRecord(p)) return fail(`${at} must be a text part.`);
      if (p.type === 'image_url') return fail(`${at} is an image: image input is not supported.`);
      if (p.type !== 'text') return fail(`${at} has type ${JSON.stringify(p.type)}: only text parts are supported.`);
      return str(given(p, at, ['type', 'text']).text, `${at}.text`);
    })
    .join('');
}

const text = (t: string): Part[] => (t ? [{ type: 'text', text: t }] : []);
type ToolPart = Extract<Part, { type: 'tool' }>;

/**
 * The page's messages as the app's: an assistant message with tool calls becomes one with tool parts, which the tool
 * messages after it answer (each call must be answered, as the providers require). recall gives what the app kept
 * of an answer it gave, by a call's id
 */
export function toChatMessages(raw: unknown, recall: (toolCallId: string) => KeptAnswer | undefined = () => undefined): ChatMessage[] {
  if (!Array.isArray(raw) || !raw.length) return fail('messages must be a non-empty array.');
  const out: ChatMessage[] = [];
  raw.forEach((m, i) => {
    const at = `messages[${i}]`;
    if (!isRecord(m)) return fail(`${at} must be an object.`);
    const id = `m${i}`;
    if (m.role === 'system' || m.role === 'developer' || m.role === 'user') {
      const o = given(m, at, ['role', 'content']);
      out.push({ id, role: m.role === 'user' ? 'user' : 'system', parts: text(contentText(o.content, `${at}.content`, false)) });
    } else if (m.role === 'assistant') {
      const o = given(m, at, ['role', 'content', 'tool_calls']);
      const calls = o.tool_calls === undefined ? [] : Array.isArray(o.tool_calls) ? o.tool_calls : fail(`${at}.tool_calls must be an array.`);
      const tools: ToolPart[] = calls.map((c, j) => {
        const cat = `${at}.tool_calls[${j}]`;
        if (!isRecord(c)) return fail(`${cat} must be an object.`);
        const call = given(c, cat, ['id', 'type', 'function']);
        if (call.type !== 'function') fail(`${cat}.type must be "function".`);
        const fn = isRecord(call.function) ? given(call.function, `${cat}.function`, ['name', 'arguments']) : fail(`${cat}.function must be an object.`);
        const args = str(fn.arguments, `${cat}.function.arguments`);
        let input: unknown;
        try {
          input = JSON.parse(args || '{}');
        } catch {
          input = undefined;
        }
        return { type: 'tool', toolCallId: str(call.id, `${cat}.id`), name: str(fn.name, `${cat}.function.name`), argsText: args, input, state: 'input-available' };
      });
      const said = text(contentText(o.content ?? null, `${at}.content`, calls.length > 0));
      const [first] = tools;
      const kept = first ? recall(first.toolCallId) : undefined;
      out.push({ id, role: 'assistant', parts: [...(kept?.reasoning ?? []), ...said, ...tools], ...(kept?.vendorState ? { vendorState: kept.vendorState } : {}) });
    } else if (m.role === 'tool') {
      const o = given(m, at, ['role', 'content', 'tool_call_id']);
      const callId = str(o.tool_call_id, `${at}.tool_call_id`);
      const answered = [...out].reverse().find((x) => x.role === 'assistant');
      const part = answered?.parts.find((p): p is ToolPart => p.type === 'tool' && p.toolCallId === callId);
      if (!part) return fail(`${at}.tool_call_id ${JSON.stringify(callId)} answers no tool call of the assistant message before it.`);
      part.state = 'output-available';
      part.modelOutput = contentText(o.content, `${at}.content`, false);
    } else fail(`${at}.role must be "system", "developer", "user", "assistant" or "tool".`);
  });
  for (const m of out)
    for (const p of m.parts)
      if (p.type === 'tool' && p.state !== 'output-available') fail(`the tool call ${JSON.stringify(p.toolCallId)} has no tool message answering it.`);
  return out;
}

const NAME = /^[\w-]{1,64}$/;

function toolsOf(raw: unknown): ToolDefinition[] {
  if (!Array.isArray(raw)) return fail('tools must be an array.');
  return raw.map((t, i) => {
    const at = `tools[${i}]`;
    const o = isRecord(t) ? given(t, at, ['type', 'function']) : fail(`${at} must be an object.`);
    if (o.type !== 'function') fail(`${at}.type must be "function".`);
    const fn = isRecord(o.function) ? given(o.function, `${at}.function`, ['name', 'description', 'parameters']) : fail(`${at}.function must be an object.`);
    const name = str(fn.name, `${at}.function.name`);
    if (!NAME.test(name)) fail(`${at}.function.name must be 1 to 64 letters, digits, _ or -.`);
    const parameters = fn.parameters === undefined ? { type: 'object', properties: {} } : isRecord(fn.parameters) ? fn.parameters : fail(`${at}.function.parameters must be a JSON Schema object.`);
    return { name, description: fn.description === undefined ? '' : str(fn.description, `${at}.function.description`), parameters };
  });
}

function toolChoiceOf(raw: unknown, tools: ToolDefinition[] | undefined): ToolChoice {
  if (!tools?.length) return fail('tool_choice needs tools.');
  if (raw === 'auto' || raw === 'none' || raw === 'required') return raw;
  if (!isRecord(raw)) return fail('tool_choice must be "auto", "none", "required" or { type: "function", function: { name } }.');
  const o = given(raw, 'tool_choice', ['type', 'function']);
  if (o.type !== 'function') fail('tool_choice.type must be "function".');
  const fn = isRecord(o.function) ? given(o.function, 'tool_choice.function', ['name']) : fail('tool_choice.function must be an object.');
  const name = str(fn.name, 'tool_choice.function.name');
  if (!tools.some((t) => t.name === name)) fail(`tool_choice names ${JSON.stringify(name)}, which is not one of tools.`);
  return { name };
}

/** undefined for { type: 'text' }, the default */
function responseFormatOf(raw: unknown): ResponseFormat | undefined {
  const o = isRecord(raw) ? given(raw, 'response_format', ['type', 'json_schema']) : fail('response_format must be an object.');
  if (o.type === 'text' || o.type === 'json_object') {
    if (o.json_schema !== undefined) fail(`response_format.json_schema goes with type "json_schema".`);
    return o.type === 'text' ? undefined : { type: 'json' };
  }
  if (o.type !== 'json_schema') return fail('response_format.type must be "text", "json_object" or "json_schema".');
  const js = isRecord(o.json_schema) ? given(o.json_schema, 'response_format.json_schema', ['name', 'schema', 'strict']) : fail('response_format.json_schema must be an object.');
  const name = str(js.name, 'response_format.json_schema.name');
  if (!NAME.test(name)) fail('response_format.json_schema.name must be 1 to 64 letters, digits, _ or -.');
  const schema = isRecord(js.schema) ? js.schema : fail('response_format.json_schema.schema must be a JSON Schema object.');
  const strict = js.strict === undefined || typeof js.strict === 'boolean' ? js.strict : fail('response_format.json_schema.strict must be a boolean.');
  return { type: 'json-schema', name, schema, ...(strict !== undefined ? { strict } : {}) };
}

/** A whole number from 1 */
const count = (v: unknown, where: string) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : fail(`${where} must be a whole number from 1.`));

/** What a page sent to create, checked: a TypeError names what is not supported or not in its shape */
export function parseCompletionRequest(raw: unknown, recall?: (toolCallId: string) => KeptAnswer | undefined): CompletionRequest {
  if (!isRecord(raw)) return fail('its first argument must be an object of parameters.');
  const o = given(raw, '', ['model', 'messages', 'temperature', 'max_tokens', 'max_completion_tokens', 'tools', 'tool_choice', 'response_format', 'stream', 'stream_options']);
  const params: ChatParams = {};
  if (o.temperature !== undefined) params.temperature = typeof o.temperature === 'number' && o.temperature >= 0 && o.temperature <= 2 ? o.temperature : fail('temperature must be a number from 0 to 2.');
  if (o.max_tokens !== undefined && o.max_completion_tokens !== undefined) fail('give max_tokens or max_completion_tokens, not both.');
  if (o.max_tokens !== undefined) params.maxTokens = count(o.max_tokens, 'max_tokens');
  if (o.max_completion_tokens !== undefined) params.maxTokens = count(o.max_completion_tokens, 'max_completion_tokens');
  if (o.stream !== undefined && typeof o.stream !== 'boolean') fail('stream must be a boolean.');
  const stream = o.stream === true;
  let streamUsage = false;
  if (o.stream_options !== undefined) {
    if (!stream) fail('stream_options goes with stream: true.');
    const so = isRecord(o.stream_options) ? given(o.stream_options, 'stream_options', ['include_usage']) : fail('stream_options must be an object.');
    if (so.include_usage !== undefined && typeof so.include_usage !== 'boolean') fail('stream_options.include_usage must be a boolean.');
    streamUsage = so.include_usage === true;
  }
  const tools = o.tools === undefined ? undefined : toolsOf(o.tools);
  const responseFormat = o.response_format === undefined ? undefined : responseFormatOf(o.response_format);
  return {
    ...(o.model !== undefined ? { model: str(o.model, 'model') } : {}),
    messages: toChatMessages(o.messages, recall),
    params,
    ...(tools?.length ? { tools } : {}),
    ...(o.tool_choice !== undefined ? { toolChoice: toolChoiceOf(o.tool_choice, tools) } : {}),
    ...(responseFormat ? { responseFormat } : {}),
    stream,
    streamUsage
  };
}

const FINISH: Record<Extract<ProviderEvent, { type: 'done' }>['reason'], FinishReason> = { stop: 'stop', length: 'length', 'tool-calls': 'tool_calls', 'content-filter': 'content_filter', pause: 'stop' };

/** An error the page gets with fields of its own besides its message (the sandbox puts each on the page's Error) */
export class PageError extends Error {
  readonly fields: Record<string, string | number>;
  constructor(message: string, fields: Record<string, string | number>) {
    super(message);
    this.fields = fields;
  }
}

/** An answer asked for as JSON that is not JSON: its text goes with the error */
export class NotJsonError extends PageError {
  readonly text: string;
  constructor(reason: string, text: string) {
    super(`The answer is not valid JSON (${reason}). Its text is in this error's text.`, { text });
    this.text = text;
  }
}

/** A provider's failure as a page reads it (its error's code), by kind */
export const FAILURE_CODES: Record<Exclude<ProviderErrorKind, 'aborted'>, string> = {
  'bad-request': 'bad_request',
  'rate-limit': 'rate_limit',
  auth: 'auth',
  'insufficient-balance': 'insufficient_balance',
  'model-unavailable': 'model_unavailable',
  'context-length': 'context_length',
  'content-policy': 'content_policy',
  overloaded: 'overloaded',
  timeout: 'timeout',
  server: 'server',
  'network-or-cors': 'network',
  'host-mismatch': 'network'
};

/**
 * A provider's failure as the page gets it: status, code, param (only where the provider names one), providerMessage
 * (its own words) and retryAfterMs, with a message in English whatever the UI language, which holds the provider's words
 */
export function failedCall(e: ProviderError): PageError {
  const code = e.kind === 'aborted' ? 'server' : FAILURE_CODES[e.kind];
  const wait = e.retryAfterMs !== undefined ? ` Retry after ${Math.ceil(e.retryAfterMs / 1000)} s.` : '';
  return new PageError(`The model call failed (${code}${e.status ? `, HTTP ${e.status}` : ''})${e.detail ? `: ${e.detail}` : '.'}${wait}`, {
    ...(e.status ? { status: e.status } : {}),
    code,
    ...(e.param ? { param: e.param } : {}),
    ...(e.detail ? { providerMessage: e.detail } : {}),
    ...(e.retryAfterMs !== undefined ? { retryAfterMs: e.retryAfterMs } : {})
  });
}

export interface CompletionRun {
  /** The completion's id, when (s) and model id, as the page reads them */
  id: string;
  created: number;
  model: string;
  /** Checked as JSON at the end (when it called no tool) */
  responseFormat?: ResponseFormat;
  /** Streaming: each chunk as it comes, then the last one with finish_reason (and, with usage, one with the usage) */
  onChunk?(chunk: CompletionChunk): void;
  usage?: boolean;
}

/**
 * Read an adapter's events into a completion, sending the chunks of it as they come with onChunk. A provider's error
 * throws as failedCall gives it (an AbortError when it was stopped); an answer asked for as JSON that does not parse
 * throws NotJsonError. onUsage gets the usage as it comes and gives the answer's cost when it knows it. kept: what the
 * app keeps of an answer that called tools (KeptAnswer)
 */
export async function runCompletion(
  events: AsyncIterable<ProviderEvent>,
  run: CompletionRun,
  onUsage?: (usage: Usage, costUsd?: number) => number | undefined
): Promise<{ completion: Completion; kept?: KeptAnswer }> {
  const head = { id: run.id, object: 'chat.completion.chunk' as const, created: run.created, model: run.model };
  let started = false;
  const send = (delta: CompletionChunk['choices'][number]['delta']) => {
    if (!run.onChunk) return;
    run.onChunk({ ...head, choices: [{ index: 0, delta: started ? delta : { role: 'assistant', ...delta }, finish_reason: null }] });
    started = true;
  };
  let content = '';
  const calls: CompletionToolCall[] = [];
  /** The adapter's index of a call → the call and its index in calls */
  const callAt = new Map<number, { call: CompletionToolCall; at: number }>();
  const reasoning: Part[] = [];
  const thinking = new Map<number, Extract<Part, { type: 'reasoning' }>>();
  let vendorState: Record<string, unknown> | undefined;
  let usage: Usage = {};
  let cost: number | undefined;
  let finish: FinishReason = 'stop';
  for await (const ev of events) {
    if (ev.type === 'text-delta') {
      content += ev.delta;
      send({ content: ev.delta });
    } else if (ev.type === 'tool-call-start') {
      const call: CompletionToolCall = { id: ev.toolCallId, type: 'function', function: { name: ev.name, arguments: '' } };
      callAt.set(ev.index, { call, at: calls.length });
      calls.push(call);
      send({ tool_calls: [{ index: calls.length - 1, id: ev.toolCallId, type: 'function', function: { name: ev.name, arguments: '' } }] });
    } else if (ev.type === 'tool-call-delta') {
      const open = callAt.get(ev.index);
      if (!open) continue;
      open.call.function.arguments += ev.argsDelta;
      send({ tool_calls: [{ index: open.at, function: { arguments: ev.argsDelta } }] });
    } else if (ev.type === 'reasoning-start') {
      const part = { type: 'reasoning' as const, text: '' };
      thinking.set(ev.index, part);
      reasoning.push(part);
    } else if (ev.type === 'reasoning-delta') {
      const part = thinking.get(ev.index);
      if (part) part.text += ev.delta;
    } else if (ev.type === 'reasoning-end') {
      const part = thinking.get(ev.index);
      if (part && ev.signature) part.signature = ev.signature;
    } else if (ev.type === 'provider-content') vendorState = { providerContent: ev };
    else if (ev.type === 'usage') {
      usage = ev.usage;
      cost = onUsage?.(ev.usage, ev.costUsd);
    } else if (ev.type === 'done') finish = FINISH[ev.reason];
    else if (ev.type === 'error') {
      if (ev.error.kind === 'aborted') throw new DOMException(ev.error.message, 'AbortError');
      throw failedCall(ev.error);
    }
  }
  if (calls.length) finish = 'tool_calls';
  else if (run.responseFormat) {
    try {
      JSON.parse(content);
    } catch (e) {
      throw new NotJsonError(messageOf(e), content);
    }
  }
  const prompt = usage.inputTokens ?? 0;
  const completionTokens = usage.outputTokens ?? 0;
  const tokens: CompletionUsage = { prompt_tokens: prompt, completion_tokens: completionTokens, total_tokens: prompt + completionTokens, ...(cost !== undefined ? { cost_usd: cost } : {}) };
  if (run.onChunk) {
    run.onChunk({ ...head, choices: [{ index: 0, delta: started ? {} : { role: 'assistant', content: '' }, finish_reason: finish }] });
    if (run.usage) run.onChunk({ ...head, choices: [], usage: tokens });
  }
  return {
    completion: {
      id: run.id,
      object: 'chat.completion',
      created: run.created,
      model: run.model,
      choices: [{ index: 0, message: { role: 'assistant', content: calls.length && !content ? null : content, ...(calls.length ? { tool_calls: calls } : {}) }, finish_reason: finish }],
      usage: tokens
    },
    ...(calls.length ? { kept: { reasoning, ...(vendorState ? { vendorState } : {}) } } : {})
  };
}

// ---- the stand-in of a page a model tries (preview_page's nbl_replies) ----
/**
 * What a tried page's create answers with in place of a model: an assistant message, or a provider's failure with the
 * fields the page's error gets; for: the call it answers (a json_schema's name, 'json_object', or 'text' for a call
 * with no response_format), none for any call
 */
export type StandInReply = (
  | { content: string; toolCalls: CompletionToolCall[] }
  | { error: { code: string; status?: number; param?: string; providerMessage?: string; retryAfterMs?: number } }
) & { for?: string };

/** What a call asks for, as a stand-in reply's for names it */
export const replyKind = (format: ResponseFormat | undefined) => (!format ? 'text' : format.type === 'json' ? 'json_object' : format.name);

const isFailureKind = (kind: string): kind is keyof typeof FAILURE_CODES => Object.hasOwn(FAILURE_CODES, kind);
/** The kind a page's error code reads back as (of two kinds with one code, the last) */
const KIND_OF_CODE = new Map(Object.entries(FAILURE_CODES).flatMap(([kind, code]) => (isFailureKind(kind) ? [[code, kind] as const] : [])));

/**
 * A reply as a model gave it: the content as a string, an assistant message ({ content, tool_calls } as a completion
 * has it; arguments as a string or an object), or { error: { code, status?, param?, providerMessage?, retryAfterMs? } }
 * (code: one of FAILURE_CODES), an object with for if it names what it answers (replyKind). undefined when it is none
 * of these
 */
export function standInReply(raw: unknown): StandInReply | undefined {
  if (typeof raw === 'string') return { content: raw, toolCalls: [] };
  if (!isRecord(raw)) return undefined;
  if (raw.for !== undefined && (typeof raw.for !== 'string' || !NAME.test(raw.for))) return undefined;
  const kind = typeof raw.for === 'string' ? { for: raw.for } : {};
  if (raw.error !== undefined) {
    const e = raw.error;
    if (!isRecord(e) || typeof e.code !== 'string' || !KIND_OF_CODE.has(e.code)) return undefined;
    const { status, retryAfterMs, param, providerMessage } = e;
    const num = (v: unknown) => v === undefined || (typeof v === 'number' && Number.isFinite(v) && v >= 0);
    if (!num(status) || !num(retryAfterMs)) return undefined;
    if ((param !== undefined && typeof param !== 'string') || (providerMessage !== undefined && typeof providerMessage !== 'string')) return undefined;
    return { error: { code: e.code, ...(typeof status === 'number' ? { status } : {}), ...(param ? { param } : {}), ...(providerMessage ? { providerMessage } : {}), ...(typeof retryAfterMs === 'number' ? { retryAfterMs } : {}) }, ...kind };
  }
  if ((raw.role !== undefined && raw.role !== 'assistant') || (raw.content != null && typeof raw.content !== 'string')) return undefined;
  if (raw.tool_calls != null && !Array.isArray(raw.tool_calls)) return undefined;
  // An answer under another key ('text', say) is told, not taken as an empty one
  if (raw.content == null && raw.tool_calls == null) return undefined;
  const toolCalls: CompletionToolCall[] = [];
  for (const [i, c] of listOf(raw.tool_calls).entries()) {
    const call = fieldsOf(c);
    const fn = isRecord(call.function) ? call.function : undefined;
    if (!fn || typeof fn.name !== 'string' || !NAME.test(fn.name)) return undefined;
    const args = typeof fn.arguments === 'string' ? fn.arguments : fn.arguments === undefined ? '{}' : JSON.stringify(fn.arguments);
    toolCalls.push({ id: typeof call.id === 'string' && call.id ? call.id : `call_${i + 1}`, type: 'function', function: { name: fn.name, arguments: args } });
  }
  return { content: raw.content ?? '', toolCalls, ...kind };
}

/** A reply as an adapter's events, its text in a few pieces as a stream brings it */
export async function* standInEvents(r: StandInReply): AsyncIterable<ProviderEvent> {
  if ('error' in r) {
    const { code, providerMessage, ...e } = r.error;
    yield { type: 'error', error: { kind: KIND_OF_CODE.get(code) ?? 'server', message: '', ...e, ...(providerMessage ? { detail: providerMessage } : {}) } };
    return;
  }
  for (const delta of r.content.match(/\S+\s*|^\s+/g) ?? []) yield { type: 'text-delta', index: 0, delta };
  for (const [index, c] of r.toolCalls.entries()) {
    yield { type: 'tool-call-start', index, toolCallId: c.id, name: c.function.name };
    yield { type: 'tool-call-delta', index, argsDelta: c.function.arguments };
  }
  yield { type: 'done', reason: r.toolCalls.length ? 'tool-calls' : 'stop' };
}
