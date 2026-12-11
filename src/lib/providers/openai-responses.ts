// Adapter for OpenAI's Responses API, OpenAI's own chat (its reasoning models call tools while they think only here;
// other OpenAI-compatible providers keep Chat Completions).
// - stateless: store false and no previous_response_id, so OpenAI keeps no response; every request sends the
//   conversation whole
// - reasoning: each reasoning item comes with its encrypted content, kept as a reasoning part signed 'openai' (its
//   item id and content) whose text is its summary (reasoning.summary auto; an organization not verified for summaries
//   is asked again without one). It goes back as that item, in its place: within the turn always (the API wants it
//   with the calls' outputs), in later turns while the chat sends reasoning back. Reasoning no item follows is left out
// - web search is OpenAI's web_search tool; the citations in the answer become its sources
import type { ChatMessage, ChatRequest, MediaPart, Part, ProviderAdapter, ProviderEvent, ProviderPreset, ReasoningSignature, Usage } from './types';
import { classifyError } from './errors';
import { openaiEfforts } from './apis';
import { asksFlex, mediaOf, openAICompatibleAdapter, postStream, sentArgs, standardTier, stepsOf, textOf, toolResultText, type Fallback } from './openai-compatible';
import { parseArgs, streamAnswer } from './stream';
import { assertNever, fieldsOf, isRecord, listOf, numberOf, stringOf } from '../parse';

type ToolPart = Extract<Part, { type: 'tool' }>;
/** Web searches per answer at most (each one is billed) */
const MAX_SEARCHES = 5;

/** An input part as the app sends it */
type InputPart = { type: 'input_text'; text: string } | { type: 'input_image'; image_url: string } | { type: 'input_file'; filename: string; file_data: string };

/** An input item as the app sends it */
type InputItem =
  | { role: 'user'; content: InputPart[] }
  | { role: 'assistant'; content: string }
  | { type: 'reasoning'; id: string; encrypted_content: string; summary: { type: 'summary_text'; text: string }[] }
  | { type: 'function_call'; call_id: string; name: string; arguments: string }
  | { type: 'function_call_output'; call_id: string; output: string | InputPart[] };

/** A Responses request body as the app sends it */
export interface ResponsesBody {
  model: string;
  input: InputItem[];
  store: false;
  stream: true;
  instructions?: string;
  max_output_tokens?: number;
  reasoning?: { effort?: string; summary?: 'auto' };
  include?: string[];
  temperature?: number;
  tools?: ({ type: 'function'; name: string; description: string; parameters: Record<string, unknown>; strict: boolean } | { type: 'web_search' })[];
  max_tool_calls?: number;
  tool_choice?: string | { type: 'function'; name: string };
  text?: { format: { type: 'json_object' } | { type: 'json_schema'; name: string; schema: Record<string, unknown>; strict?: boolean } };
  service_tier?: 'flex';
  prompt_cache_key?: string;
}

/** A media part as an input part: an image, or a PDF as a file */
const inputMedia = (m: MediaPart): InputPart =>
  m.mimeType === 'application/pdf' ? { type: 'input_file', filename: m.name, file_data: `data:${m.mimeType};base64,${m.data}` } : { type: 'input_image', image_url: `data:${m.mimeType};base64,${m.data}` };

/** A call's output: its text, and the files it shows (an output takes images and files too) */
function callOutput(t: ToolPart): string | InputPart[] {
  const text = toolResultText(t);
  const media = mediaOf(t.modelMedia ?? []);
  return media.length ? [{ type: 'input_text', text }, ...media.map(inputMedia)] : text;
}

const isReasoning = (it: InputItem | undefined) => !!it && 'type' in it && it.type === 'reasoning';

/** The items of one step of an answer, in its order: its reasoning, text and calls, then the calls' outputs */
function stepItems(step: Part[]): InputItem[] {
  const items: InputItem[] = [];
  let text = '';
  const flush = () => {
    if (text.trim()) items.push({ role: 'assistant', content: text });
    text = '';
  };
  for (const p of step) {
    if (p.type === 'reasoning') {
      flush();
      // Only what OpenAI signed: it reads its own encrypted reasoning alone
      const s = p.signature;
      if (s?.provider === 'openai' && s.id) items.push({ type: 'reasoning', id: s.id, encrypted_content: s.value, summary: p.text ? [{ type: 'summary_text', text: p.text }] : [] });
    } else if (p.type === 'tool') {
      flush();
      items.push({ type: 'function_call', call_id: p.toolCallId, name: p.name, arguments: sentArgs(p) });
    } else text += textOf([p]);
  }
  flush();
  // A reasoning item must be followed by what it led to (an answer stopped while it thought has none)
  const kept = items.filter((it, i) => !isReasoning(it) || (i + 1 < items.length && !isReasoning(items[i + 1])));
  // Every call gets its output (one a stopped answer left unfinished says so): a call without one is refused
  for (const p of step) if (p.type === 'tool') kept.push({ type: 'function_call_output', call_id: p.toolCallId, output: callOutput(p) });
  return kept;
}

/** Normalized messages → instructions and input items */
export function toResponsesInput(messages: ChatMessage[]): { instructions: string; input: InputItem[] } {
  const system: string[] = [];
  const input: InputItem[] = [];
  for (const m of messages) {
    if (m.role === 'system') {
      const text = textOf(m.parts);
      if (text.trim()) system.push(text);
    } else if (m.role === 'user') {
      const text = textOf(m.parts);
      const content = [...mediaOf(m.parts).map(inputMedia), ...(text.trim() ? [{ type: 'input_text' as const, text }] : [])];
      if (content.length) input.push({ role: 'user', content });
    } else for (const step of stepsOf(m.parts)) input.push(...stepItems(step));
  }
  return { instructions: system.join('\n\n'), input };
}

/**
 * Whether a JSON Schema is strict-ready as it is (every object closed, with all its properties required): such a tool
 * is sent strict; any other is sent not strict, as the API would otherwise reshape it to fit
 */
export function strictReady(o: unknown): boolean {
  if (!isRecord(o)) return true;
  const props = fieldsOf(o.properties);
  if (o.type === 'object' || o.properties) {
    const required = listOf(o.required);
    if (o.additionalProperties !== false || Object.keys(props).some((k) => !required.includes(k))) return false;
  }
  const subs = [...Object.values(props), o.items, ...listOf(o.anyOf), ...Object.values(fieldsOf(o.$defs)), ...Object.values(fieldsOf(o.definitions))];
  return subs.every(strictReady);
}

export function buildResponsesBody(preset: ProviderPreset, req: ChatRequest): ResponsesBody {
  const { instructions, input } = toResponsesInput(req.messages);
  const p = req.params ?? {};
  const reasons = !!openaiEfforts(req.model);
  const body: ResponsesBody = { model: req.model, input, store: false, stream: true };
  if (instructions) body.instructions = instructions;
  if (p.maxTokens !== undefined) body.max_output_tokens = p.maxTokens;
  if (reasons) {
    body.reasoning = { ...(p.reasoningEffort ? { effort: p.reasoningEffort } : {}), ...(p.reasoningEffort !== 'none' ? { summary: 'auto' } : {}) };
    body.include = ['reasoning.encrypted_content'];
  } else if (p.temperature !== undefined) body.temperature = p.temperature;
  const tools: NonNullable<ResponsesBody['tools']> = (req.tools ?? []).map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters, strict: strictReady(t.parameters) }));
  if (req.webSearch) {
    tools.push({ type: 'web_search' });
    body.max_tool_calls = MAX_SEARCHES;
  }
  if (tools.length) body.tools = tools;
  const choice = req.toolChoice;
  if (choice && tools.length) body.tool_choice = typeof choice === 'string' ? choice : { type: 'function', name: choice.name };
  const format = req.responseFormat;
  if (format?.type === 'json') body.text = { format: { type: 'json_object' } };
  else if (format) body.text = { format: { type: 'json_schema', name: format.name, schema: format.schema, ...(format.strict !== undefined ? { strict: format.strict } : {}) } };
  if (asksFlex(preset, req)) body.service_tier = 'flex';
  if (req.cacheKey) body.prompt_cache_key = req.cacheKey;
  return body;
}

/** Connections whose organization is not verified for reasoning summaries (asked without them until the app reloads) */
const noSummaries = new Set<string>();

/** Without the reasoning summary, for an organization OpenAI has not verified for summaries (400, which names them) */
const withoutSummary =
  (id: string): Fallback<ResponsesBody> =>
  (body, e) => {
    if (e.status !== 400 || !body.reasoning?.summary || !/summar/i.test(e.detail ?? '')) return undefined;
    noSummaries.add(id);
    return dropSummary(body);
  };

function dropSummary(body: ResponsesBody): ResponsesBody {
  const { summary: _s, ...reasoning } = body.reasoning ?? {};
  const { reasoning: _r, ...rest } = body;
  return Object.keys(reasoning).length ? { ...rest, reasoning } : rest;
}

type Source = Extract<ProviderEvent, { type: 'source' }>;

/** An output item as it starts: the kinds the reader shows */
type AddedItem = { kind: 'message' } | { kind: 'reasoning' } | { kind: 'function_call'; callId: string; name: string } | { kind: 'web_search_call'; id: string };

/** An output item as it ends, with what the reader takes from it whole */
type DoneItem =
  | { kind: 'message'; sources: Source[] }
  | { kind: 'reasoning'; signature?: ReasoningSignature }
  | { kind: 'function_call'; args?: string }
  | { kind: 'web_search_call'; id: string; query?: string; searched: boolean; failed: boolean }
  | { kind: 'other' };

/** The response as it ended: its usage, the tier that served it, and why it was cut short */
interface Final {
  usage?: Usage;
  flex: boolean;
  cut?: string;
}

/** What the reader takes from a stream's event (index: the output item's place in the output) */
type ResponsesEvent =
  | { type: 'item-added'; index: number; item: AddedItem }
  | { type: 'text-delta'; index: number; delta: string; refusal: boolean }
  | { type: 'summary-part'; index: number }
  | { type: 'summary-delta' | 'args-delta'; index: number; delta: string }
  | { type: 'item-done'; index: number; item: DoneItem }
  | { type: 'final'; final: Final }
  /** An error sent after the answer started, as the error body */
  | { type: 'error'; error: unknown };

function parseEvent(raw: unknown): ResponsesEvent | undefined {
  const d = fieldsOf(raw);
  switch (d.type) {
    case 'response.completed':
    case 'response.incomplete':
      return { type: 'final', final: parseFinal(fieldsOf(d.response)) };
    case 'response.failed':
      return { type: 'error', error: fieldsOf(d.response).error ?? {} };
    case 'error':
      return { type: 'error', error: d };
  }
  const index = numberOf(d.output_index);
  if (index === undefined) return undefined;
  const delta = stringOf(d.delta);
  switch (d.type) {
    case 'response.output_item.added': {
      const item = parseAddedItem(fieldsOf(d.item));
      return item && { type: 'item-added', index, item };
    }
    case 'response.output_text.delta':
    case 'response.refusal.delta':
      return delta ? { type: 'text-delta', index, delta, refusal: d.type === 'response.refusal.delta' } : undefined;
    case 'response.reasoning_summary_part.added':
      return { type: 'summary-part', index };
    case 'response.reasoning_summary_text.delta':
      return delta ? { type: 'summary-delta', index, delta } : undefined;
    case 'response.function_call_arguments.delta':
      return delta ? { type: 'args-delta', index, delta } : undefined;
    case 'response.output_item.done':
      return { type: 'item-done', index, item: parseDoneItem(fieldsOf(d.item)) };
  }
  return undefined;
}

/** An item that names a call without its id or name is left out: nothing could answer it */
function parseAddedItem(item: Record<string, unknown>): AddedItem | undefined {
  const name = stringOf(item.name);
  const id = stringOf(item.id);
  switch (item.type) {
    case 'message':
      return { kind: 'message' };
    case 'reasoning':
      return { kind: 'reasoning' };
    case 'function_call': {
      const callId = stringOf(item.call_id);
      return callId && name ? { kind: 'function_call', callId, name } : undefined;
    }
    case 'web_search_call':
      return id ? { kind: 'web_search_call', id } : undefined;
  }
  return undefined;
}

function parseDoneItem(item: Record<string, unknown>): DoneItem {
  switch (item.type) {
    case 'message':
      return {
        kind: 'message',
        sources: listOf(item.content).flatMap((c) =>
          listOf(fieldsOf(c).annotations).flatMap((a): Source[] => {
            const f = fieldsOf(a);
            return f.type === 'url_citation' && typeof f.url === 'string' ? [{ type: 'source', url: f.url, title: stringOf(f.title) }] : [];
          })
        )
      };
    case 'reasoning': {
      const value = stringOf(item.encrypted_content);
      return { kind: 'reasoning', ...(value ? { signature: { provider: 'openai', value, id: stringOf(item.id) } } : {}) };
    }
    case 'function_call':
      return { kind: 'function_call', args: stringOf(item.arguments) };
    case 'web_search_call': {
      const id = stringOf(item.id);
      if (!id) return { kind: 'other' };
      const action = fieldsOf(item.action);
      return {
        kind: 'web_search_call',
        id,
        query: stringOf(action.query) ?? stringOf(listOf(action.queries)[0]),
        searched: action.type === 'search',
        failed: item.status === 'failed'
      };
    }
  }
  return { kind: 'other' };
}

function parseFinal(r: Record<string, unknown>): Final {
  const u = r.usage;
  return {
    ...(isRecord(u)
      ? {
          usage: {
            inputTokens: numberOf(u.input_tokens),
            cachedInputTokens: numberOf(fieldsOf(u.input_tokens_details).cached_tokens) || undefined,
            cacheWriteTokens: numberOf(fieldsOf(u.input_tokens_details).cache_write_tokens) || undefined,
            outputTokens: numberOf(u.output_tokens),
            reasoningTokens: numberOf(fieldsOf(u.output_tokens_details).reasoning_tokens) || undefined
          }
        }
      : {}),
    flex: r.service_tier === 'flex',
    cut: r.status === 'incomplete' ? stringOf(fieldsOf(r.incomplete_details).reason) : undefined
  };
}

type Open = { kind: 'text'; started: boolean } | { kind: 'reasoning'; parts: number } | { kind: 'tool'; args: string };

/** An output item's end; item: the item as done, when it arrived whole */
function* itemEnd(index: number, b: Open, item?: DoneItem): Generator<ProviderEvent> {
  if (b.kind === 'text') {
    if (b.started) yield { type: 'text-end', index };
  } else if (b.kind === 'reasoning') {
    const signature = item?.kind === 'reasoning' ? item.signature : undefined;
    yield { type: 'reasoning-end', index, ...(signature ? { signature } : {}) };
  } else {
    const args = (item?.kind === 'function_call' ? item.args : undefined) ?? b.args;
    // Arguments that came whole, with no delta, are the call's text as much as streamed ones
    if (!b.args && args) yield { type: 'tool-call-delta', index, argsDelta: args };
    yield { type: 'tool-call-end', index, ...parseArgs(args) };
  }
}

export const openaiResponsesAdapter: ProviderAdapter = {
  listModels: openAICompatibleAdapter.listModels,

  chat(cfg, preset, auth, req, transport) {
    // Output items by their place in the output (the app's block index), while they are written
    const open = new Map<number, Open>();
    const closeAll = function* (): Generator<ProviderEvent> {
      for (const [index, b] of open) yield* itemEnd(index, b);
      open.clear();
    };
    const request = () => {
      const body = buildResponsesBody(preset, req);
      return postStream(cfg, preset, transport, auth, 'responses', noSummaries.has(cfg.id) ? dropSummary(body) : body, req.signal, [standardTier, withoutSummary(cfg.id)]);
    };
    return streamAnswer(req.signal, preset.corsHint, request, read, closeAll);

    async function* read(data: AsyncIterable<unknown>): AsyncGenerator<ProviderEvent> {
      let calls = 0;
      let searches = 0;
      let refused = false;
      let final: Final | undefined;
      for await (const raw of data) {
        const e = parseEvent(raw);
        if (!e) continue;
        switch (e.type) {
          case 'item-added': {
            const { index, item } = e;
            if (item.kind === 'message') open.set(index, { kind: 'text', started: false });
            else if (item.kind === 'reasoning') {
              open.set(index, { kind: 'reasoning', parts: 0 });
              yield { type: 'reasoning-start', index };
            } else if (item.kind === 'function_call') {
              open.set(index, { kind: 'tool', args: '' });
              calls++;
              yield { type: 'tool-call-start', index, toolCallId: item.callId, name: item.name };
            } else yield { type: 'server-tool', id: item.id, name: 'web_search', state: 'running' };
            break;
          }
          case 'text-delta': {
            const b = open.get(e.index);
            if (b?.kind !== 'text') break;
            if (e.refusal) refused = true;
            if (!b.started) {
              b.started = true;
              yield { type: 'text-start', index: e.index };
            }
            yield { type: 'text-delta', index: e.index, delta: e.delta };
            break;
          }
          case 'summary-part': {
            const b = open.get(e.index);
            if (b?.kind === 'reasoning' && b.parts++ > 0) yield { type: 'reasoning-delta', index: e.index, delta: '\n\n' };
            break;
          }
          case 'summary-delta':
            if (open.get(e.index)?.kind === 'reasoning') yield { type: 'reasoning-delta', index: e.index, delta: e.delta };
            break;
          case 'args-delta': {
            const b = open.get(e.index);
            if (b?.kind === 'tool') {
              b.args += e.delta;
              yield { type: 'tool-call-delta', index: e.index, argsDelta: e.delta };
            }
            break;
          }
          case 'item-done': {
            const { index, item } = e;
            const b = open.get(index);
            if (b) {
              open.delete(index);
              yield* itemEnd(index, b, item);
            }
            if (item.kind === 'message') yield* item.sources;
            if (item.kind === 'web_search_call') {
              if (item.searched) searches++;
              yield { type: 'server-tool', id: item.id, name: 'web_search', query: item.query, state: item.failed ? 'error' : 'done' };
            }
            break;
          }
          case 'final':
            final = e.final;
            break;
          case 'error':
            yield* closeAll();
            // An error sent after the answer started: its code says what it was (rate_limit_exceeded, server_error...)
            yield { type: 'error', error: classifyError(undefined, { error: e.error }) };
            return;
          default:
            assertNever(e);
        }
      }
      yield* closeAll();
      if (final?.usage)
        yield {
          type: 'usage',
          usage: {
            ...final.usage,
            webSearches: searches || undefined,
            // The tier that served the answer, as the response says (priced lower when it was flex)
            ...(final.flex && preset.flex ? { priceFactor: preset.flex.priceFactor } : {})
          }
        };
      const cut = final?.cut;
      yield { type: 'done', reason: cut === 'max_output_tokens' ? 'length' : cut === 'content_filter' || refused ? 'content-filter' : calls ? 'tool-calls' : 'stop' };
    }
  }
};
