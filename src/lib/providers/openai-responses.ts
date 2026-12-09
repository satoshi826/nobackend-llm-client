// Adapter for OpenAI's Responses API, OpenAI's own chat (its reasoning models call tools while they think only here;
// other OpenAI-compatible providers keep Chat Completions).
// - stateless: store false and no previous_response_id, so OpenAI keeps no response; every request sends the
//   conversation whole
// - reasoning: each reasoning item comes with its encrypted content, kept as a reasoning part signed 'openai' (its
//   item id and content) whose text is its summary (reasoning.summary auto; an organization not verified for summaries
//   is asked again without one). It goes back as that item, in its place: within the turn always (the API wants it
//   with the calls' outputs), in later turns while the chat sends reasoning back. Reasoning no item follows is left out
// - web search is OpenAI's web_search tool; the citations in the answer become its sources
import type { ChatMessage, ChatRequest, MediaPart, Part, ProviderAdapter, ProviderEvent, ProviderPreset, ReasoningSignature } from './types';
import { classifyError } from './errors';
import { openaiEfforts } from './apis';
import { asksFlex, mediaOf, openAICompatibleAdapter, postStream, standardTier, stepsOf, textOf, toolResultText, type Fallback } from './openai-compatible';
import { parseArgs, streamAnswer } from './stream';

type ToolPart = Extract<Part, { type: 'tool' }>;
/** Web searches per answer at most (each one is billed) */
const MAX_SEARCHES = 5;

/** A media part as an input part: an image, or a PDF as a file */
const inputMedia = (m: MediaPart) =>
  m.mimeType === 'application/pdf' ? { type: 'input_file', filename: m.name, file_data: `data:${m.mimeType};base64,${m.data}` } : { type: 'input_image', image_url: `data:${m.mimeType};base64,${m.data}` };

/** A call's output: its text, and the files it shows (an output takes images and files too) */
function callOutput(t: ToolPart): string | unknown[] {
  const text = toolResultText(t);
  const media = mediaOf(t.modelMedia ?? []);
  return media.length ? [{ type: 'input_text', text }, ...media.map(inputMedia)] : text;
}

/** The items of one step of an answer, in its order: its reasoning, text and calls, then the calls' outputs */
function stepItems(step: Part[]): any[] {
  const items: any[] = [];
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
      items.push({ type: 'function_call', call_id: p.toolCallId, name: p.name, arguments: p.argsText || JSON.stringify(p.input ?? {}) });
    } else text += textOf([p]);
  }
  flush();
  // A reasoning item must be followed by what it led to (an answer stopped while it thought has none)
  const kept = items.filter((it, i) => it.type !== 'reasoning' || (items[i + 1] && items[i + 1].type !== 'reasoning'));
  // Every call gets its output (one a stopped answer left unfinished says so): a call without one is refused
  for (const p of step) if (p.type === 'tool') kept.push({ type: 'function_call_output', call_id: p.toolCallId, output: callOutput(p) });
  return kept;
}

/** Normalized messages → instructions and input items */
export function toResponsesInput(messages: ChatMessage[]): { instructions: string; input: any[] } {
  const system: string[] = [];
  const input: any[] = [];
  for (const m of messages) {
    if (m.role === 'system') {
      const text = textOf(m.parts);
      if (text.trim()) system.push(text);
    } else if (m.role === 'user') {
      const text = textOf(m.parts);
      const content = [...mediaOf(m.parts).map(inputMedia), ...(text.trim() ? [{ type: 'input_text', text }] : [])];
      if (content.length) input.push({ role: 'user', content });
    } else for (const step of stepsOf(m.parts)) input.push(...stepItems(step));
  }
  return { instructions: system.join('\n\n'), input };
}

/**
 * Whether a JSON Schema is strict-ready as it is (every object closed, with all its properties required): such a tool
 * is sent strict; any other is sent not strict, as the API would otherwise reshape it to fit
 */
export function strictReady(s: unknown): boolean {
  if (!s || typeof s !== 'object') return true;
  const o = s as Record<string, any>;
  const props: Record<string, unknown> = o.properties && typeof o.properties === 'object' ? o.properties : {};
  if (o.type === 'object' || o.properties) {
    const required: unknown[] = Array.isArray(o.required) ? o.required : [];
    if (o.additionalProperties !== false || Object.keys(props).some((k) => !required.includes(k))) return false;
  }
  const subs = [...Object.values(props), o.items, ...(Array.isArray(o.anyOf) ? o.anyOf : []), ...Object.values(o.$defs ?? {}), ...Object.values(o.definitions ?? {})];
  return subs.every(strictReady);
}

export function buildResponsesBody(preset: ProviderPreset, req: ChatRequest): Record<string, any> {
  const { instructions, input } = toResponsesInput(req.messages);
  const p = req.params ?? {};
  const reasons = !!openaiEfforts(req.model);
  const body: Record<string, any> = { model: req.model, input, store: false, stream: true };
  if (instructions) body.instructions = instructions;
  if (p.maxTokens !== undefined) body.max_output_tokens = p.maxTokens;
  if (reasons) {
    body.reasoning = { ...(p.reasoningEffort ? { effort: p.reasoningEffort } : {}), ...(p.reasoningEffort !== 'none' ? { summary: 'auto' } : {}) };
    body.include = ['reasoning.encrypted_content'];
  } else if (p.temperature !== undefined) body.temperature = p.temperature;
  const tools: any[] = (req.tools ?? []).map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters, strict: strictReady(t.parameters) }));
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
  (id: string): Fallback =>
  (body, e) => {
    if (e.status !== 400 || !body.reasoning?.summary || !/summar/i.test(e.detail ?? '')) return undefined;
    noSummaries.add(id);
    return dropSummary(body);
  };

function dropSummary(body: Record<string, any>): Record<string, any> {
  const { summary: _s, ...reasoning } = body.reasoning ?? {};
  const { reasoning: _r, ...rest } = body;
  return Object.keys(reasoning).length ? { ...rest, reasoning } : rest;
}

/** A citation's source, when it is one */
function sourceOf(a: any): ProviderEvent | undefined {
  return a?.type === 'url_citation' && typeof a.url === 'string' ? { type: 'source', url: a.url, title: typeof a.title === 'string' ? a.title : undefined } : undefined;
}

type Open = { kind: 'text'; started: boolean } | { kind: 'reasoning'; parts: number } | { kind: 'tool'; args: string };

/** An output item's end; item: the item as done, when it arrived whole */
function* itemEnd(index: number, b: Open, item?: any): Generator<ProviderEvent> {
  if (b.kind === 'text') {
    if (b.started) yield { type: 'text-end', index };
  } else if (b.kind === 'reasoning') {
    const signature: ReasoningSignature | undefined = typeof item?.encrypted_content === 'string' && item.encrypted_content ? { provider: 'openai', value: item.encrypted_content, id: String(item.id) } : undefined;
    yield { type: 'reasoning-end', index, ...(signature ? { signature } : {}) };
  } else yield { type: 'tool-call-end', index, ...parseArgs(typeof item?.arguments === 'string' ? item.arguments : b.args) };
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

    async function* read(data: AsyncIterable<any>): AsyncGenerator<ProviderEvent> {
      let calls = 0;
      let searches = 0;
      let refused = false;
      let final: any;
      for await (const d of data) {
        const index = Number(d?.output_index);
        const b = open.get(index);
        switch (d?.type) {
          case 'response.output_item.added': {
            const item = d.item ?? {};
            if (item.type === 'message') open.set(index, { kind: 'text', started: false });
            else if (item.type === 'reasoning') {
              open.set(index, { kind: 'reasoning', parts: 0 });
              yield { type: 'reasoning-start', index };
            } else if (item.type === 'function_call') {
              open.set(index, { kind: 'tool', args: '' });
              calls++;
              yield { type: 'tool-call-start', index, toolCallId: String(item.call_id), name: String(item.name) };
            } else if (item.type === 'web_search_call') yield { type: 'server-tool', id: String(item.id), name: 'web_search', state: 'running' };
            break;
          }
          case 'response.output_text.delta':
          case 'response.refusal.delta': {
            if (b?.kind !== 'text' || typeof d.delta !== 'string' || !d.delta) break;
            if (d.type === 'response.refusal.delta') refused = true;
            if (!b.started) {
              b.started = true;
              yield { type: 'text-start', index };
            }
            yield { type: 'text-delta', index, delta: d.delta };
            break;
          }
          case 'response.reasoning_summary_part.added':
            if (b?.kind === 'reasoning' && b.parts++ > 0) yield { type: 'reasoning-delta', index, delta: '\n\n' };
            break;
          case 'response.reasoning_summary_text.delta':
            if (b?.kind === 'reasoning' && typeof d.delta === 'string' && d.delta) yield { type: 'reasoning-delta', index, delta: d.delta };
            break;
          case 'response.function_call_arguments.delta':
            if (b?.kind === 'tool' && typeof d.delta === 'string' && d.delta) {
              b.args += d.delta;
              yield { type: 'tool-call-delta', index, argsDelta: d.delta };
            }
            break;
          case 'response.output_item.done': {
            const item = d.item ?? {};
            if (b) {
              open.delete(index);
              yield* itemEnd(index, b, item);
            }
            if (item.type === 'message')
              for (const c of Array.isArray(item.content) ? item.content : [])
                for (const a of Array.isArray(c?.annotations) ? c.annotations : []) {
                  const source = sourceOf(a);
                  if (source) yield source;
                }
            if (item.type === 'web_search_call') {
              const action = item.action ?? {};
              if (action.type === 'search') searches++;
              const query = typeof action.query === 'string' ? action.query : Array.isArray(action.queries) && typeof action.queries[0] === 'string' ? action.queries[0] : undefined;
              yield { type: 'server-tool', id: String(item.id), name: 'web_search', query, state: item.status === 'failed' ? 'error' : 'done' };
            }
            break;
          }
          case 'response.completed':
          case 'response.incomplete':
            final = d.response ?? {};
            break;
          case 'response.failed':
          case 'error': {
            yield* closeAll();
            // An error sent after the answer started: its code says what it was (rate_limit_exceeded, server_error...)
            yield { type: 'error', error: classifyError(undefined, { error: d.type === 'error' ? d : (d.response?.error ?? {}) }) };
            return;
          }
        }
      }
      yield* closeAll();
      const u = final?.usage;
      if (u)
        yield {
          type: 'usage',
          usage: {
            inputTokens: u.input_tokens,
            cachedInputTokens: u.input_tokens_details?.cached_tokens || undefined,
            cacheWriteTokens: u.input_tokens_details?.cache_write_tokens || undefined,
            outputTokens: u.output_tokens,
            reasoningTokens: u.output_tokens_details?.reasoning_tokens || undefined,
            webSearches: searches || undefined,
            // The tier that served the answer, as the response says (priced lower when it was flex)
            ...(final.service_tier === 'flex' && preset.flex ? { priceFactor: preset.flex.priceFactor } : {})
          }
        };
      const cut = final?.status === 'incomplete' ? final.incomplete_details?.reason : undefined;
      yield { type: 'done', reason: cut === 'max_output_tokens' ? 'length' : cut === 'content_filter' || refused ? 'content-filter' : calls ? 'tool-calls' : 'stop' };
    }
  }
};
