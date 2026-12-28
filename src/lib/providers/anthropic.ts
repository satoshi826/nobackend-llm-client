// Adapter for the Anthropic Messages API (not OpenAI-compatible, so a separate implementation).
// - the vault attaches the key in the x-api-key header (preset.keyHeader)
// - calling directly from the browser needs the anthropic-dangerous-direct-browser-access header (the connection's headers)
// - thinking follows the chat's level (claudeThinking): left to the model when none is chosen, turned off with
//   'none', and adaptive with output_config.effort at a level, as a readable summary (display "summarized": the
//   default of Claude 4.7 and later, "omitted", streams thinking blocks with no text).
//   Each thinking block that arrived whole is kept with its signature (a reasoning part) and sent back unchanged, in
//   its place in its step, on every later request: within the turn, in later turns (unless the user turned resending
//   reasoning off) and after a switch to another model, whose API drops the blocks it cannot read. Blocks whose
//   conversation changed since (the tools of the turn, the history) are dropped too (drop_block), not refused
// - web search is Anthropic's server tool, with max_uses MAX_SEARCHES. Claude 4.6 and later get web_search_20260209
//   (filtersSearch): the model runs the searches from code execution and filters their results there before reading
//   them (dynamic filtering), so a step also holds the code runs (server_tool_use "code_execution" and their
//   *_tool_result blocks), each search's blocks carry a `caller` naming its run, and the response names the container
//   the code ran in. Older models get web_search_20250305: 20260209 is called only from
//   code, which a model without programmatic tool calling refuses (400). Code execution costs nothing in a request
//   that carries 20260209; each search costs $10 per 1,000 with either version. The container's data is kept up to
//   30 days, so 20260209 is not eligible for zero data retention (an organization with ZDR cannot call the API from
//   a browser at all). Docs read 2026-12-09:
//   https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool (versions, models, blocks, pricing)
//   https://platform.claude.com/docs/en/agents-and-tools/tool-use/server-tools (allowed_callers, ZDR, pause_turn)
//   https://platform.claude.com/docs/en/agents-and-tools/tool-use/code-execution-tool (free with 20260209, retention)
//   https://platform.claude.com/docs/en/manage-claude/api-and-data-retention (eligibility; ZDR and browsers)
//   The user sees the searches (a line each, with its query) and their results as sources, not the code runs.
//   A step that used server tools is kept verbatim (provider-content, with its container) and sent back as is while
//   the turn runs, naming the container (required after pause_turn); later turns send only the answer text.
import type { ChatMessage, ChatRequest, MediaPart, ModelInfo, ProviderAdapter, ProviderEvent, Part } from './types';
import { classifyError } from './errors';
import { keptStepOf, mediaOf, sentInput, textOf, toolResultText } from './openai-compatible';
import { send } from './send';
import { claudeThinking } from './apis';
import { parseArgs, streamAnswer } from './stream';
import { assertNever, fieldsOf, isRecord, listOf, numberOf, stringOf } from '../parse';

type ToolPart = Extract<Part, { type: 'tool' }>;
/** The answer length sent when neither the chat nor the model list gives one (the API requires a length) */
export const ANTHROPIC_DEFAULT_MAX_TOKENS = 8192;
/** Searches at most (each one is billed): in a turn, and in each request for searches from code (docs: "Max uses") */
const MAX_SEARCHES = 5;
/**
 * Whether the model takes web_search_20260209 (dynamic filtering): Claude 4.6 and later, and Mythos Preview (docs: web
 * search tool, "Dynamic filtering"). It needs code that calls tools, which the model list reports as
 * capabilities.code_execution: a request carries no model list, so it goes by the name, checked against the list for
 * the default models
 */
export function filtersSearch(model: string): boolean {
  return claudeThinking(model).adaptive || /^claude-mythos-preview(\b|-)/.test(model);
}

const THINKING_BINDING_BETA = 'thinking-binding-controls-2026-08-01';
/** The instruction for an answer asked for as any JSON object */
const JSON_ONLY = 'Answer with one JSON object only, with no text before or after it.';
/**
 * What the code tools that come with web_search_20260209 are, said in the system prompt where it is sent: models took
 * them for the app's own shell and files. appTools: the app's own tools are sent too
 */
const searchCodeNote = (appTools: boolean) =>
  `Web search comes with code tools (code_execution, bash_code_execution, text_editor_code_execution) that run on Anthropic's servers only to filter search results: they cannot reach the user's files, and nothing they write is kept.${appTools ? " For files and running code, use this app's own tools." : ''}`;

/** A message as the app sends it: its content blocks, the app's own or those of a step kept as received */
type AnthropicMessage = { role: 'user' | 'assistant'; content: unknown[] };

/** A Messages request body as the app sends it */
export interface AnthropicBody {
  model: string;
  max_tokens: number;
  messages: AnthropicMessage[];
  stream: true;
  container?: string;
  output_config?: { format?: { type: 'json_schema'; schema: Record<string, unknown> }; effort?: string };
  system?: { type: 'text'; text: string; cache_control: typeof FOR_AN_HOUR }[];
  thinking?: { type: 'disabled' | 'between_tools' } | { type: 'adaptive'; display: 'summarized'; block_binding?: { prefix_mismatch_behavior: 'drop_block' } };
  temperature?: number;
  tools?: (({ name: string; description: string; input_schema: Record<string, unknown> } | { type: string; name: 'web_search'; max_uses: number }) & { cache_control?: typeof FOR_AN_HOUR })[];
  tool_choice?: { type: 'any' | 'auto' | 'none' } | { type: 'tool'; name: string };
}

/** A media part as a content block: an image, or a PDF as a document */
const anthropicMedia = (m: MediaPart) => ({ type: m.mimeType === 'application/pdf' ? 'document' : 'image', source: { type: 'base64', media_type: m.mimeType, data: m.data } });

/** A tool's result: its text, and the files it shows (a tool_result holds images and documents too) */
function toolResultContent(t: ToolPart): string | unknown[] {
  const text = toolResultText(t);
  const media = mediaOf(t.modelMedia ?? []);
  return media.length ? [{ type: 'text', text }, ...media.map(anthropicMedia)] : text;
}

/** Normalized messages → Anthropic system and messages */
export function toAnthropic(messages: ChatMessage[]): { system: string; messages: AnthropicMessage[]; container?: string } {
  const system: string[] = [];
  const out: AnthropicMessage[] = [];
  /** The container the turn's code ran in (the latest step's that names one) */
  let container: string | undefined;
  const push = (role: 'user' | 'assistant', blocks: unknown[]) => {
    if (!blocks.length) return;
    const last = out.at(-1);
    // Merge consecutive messages with the same role
    if (last?.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  // Every call gets its result (one a stopped answer left unfinished says so): a call without one is refused
  const pushResults = (parts: Part[]) =>
    push(
      'user',
      parts
        .filter((p): p is ToolPart => p.type === 'tool')
        .map((t) => ({ type: 'tool_result', tool_use_id: t.toolCallId, content: toolResultContent(t), ...(t.state !== 'output-available' ? { is_error: true } : {}) }))
    );
  for (const m of messages) {
    const text = textOf(m.parts);
    if (m.role === 'system') {
      if (text.trim()) system.push(text);
      continue;
    }
    if (m.role === 'user') {
      push('user', [...mediaOf(m.parts).map(anthropicMedia), ...(text.trim() ? [{ type: 'text', text }] : [])]);
      continue;
    }
    // A step that used server tools goes back exactly as received, in the container its code ran in
    const kept = keptStepOf(m, 'anthropic');
    if (kept) {
      push('assistant', structuredClone(kept.content));
      pushResults(m.parts);
      container = kept.container ?? container;
      continue;
    }
    // Step by step, as the model answered: its thinking (signed by Anthropic), text and calls in their order, then the
    // calls' results
    let step: Part[] = [];
    const flush = () => {
      const blocks: unknown[] = [];
      for (const p of step) {
        if (p.type === 'reasoning') {
          if (p.signature?.provider === 'anthropic')
            blocks.push(p.signature.redacted ? { type: 'redacted_thinking', data: p.signature.value } : { type: 'thinking', thinking: p.text, signature: p.signature.value });
        } else if (p.type === 'tool') blocks.push({ type: 'tool_use', id: p.toolCallId, name: p.name, input: sentInput(p) });
        else {
          const text = textOf([p]);
          if (text.trim()) blocks.push({ type: 'text', text });
        }
      }
      push('assistant', blocks);
      pushResults(step);
      step = [];
    };
    for (const p of m.parts) {
      if (p.type === 'step-start') flush();
      else step.push(p);
    }
    flush();
  }
  return { system: system.join('\n\n'), messages: out, container };
}

/**
 * The breakpoint after the tools and the system prompt, kept an hour (writing it costs 2× the input price, not 1.25×):
 * a wait for the user (an approval, a pause) past 5 minutes would otherwise lose them
 */
const FOR_AN_HOUR = { type: 'ephemeral', ttl: '1h' } as const;

/** Block types a cache breakpoint may be put on */
const CACHEABLE = new Set(['text', 'tool_use', 'tool_result', 'image', 'document']);

/** A cache breakpoint on a message's last block, where one may go (a block of a kept step too) */
function markEnd(m: AnthropicMessage | undefined) {
  const block = m?.content.at(-1);
  if (m && isRecord(block) && typeof block.type === 'string' && CACHEABLE.has(block.type)) m.content[m.content.length - 1] = { ...block, cache_control: { type: 'ephemeral' } };
}

export function buildAnthropicBody(req: ChatRequest): AnthropicBody {
  const { system, messages, container } = toAnthropic(req.messages);
  const p = req.params ?? {};
  // Prompt cache: breakpoints after the tools and the system prompt (FOR_AN_HOUR, below), at the end of the request before this one (the block before the
  // newest step of the answer), and at the end. A read looks back only 20 blocks from a breakpoint, and a long step or
  // message (many images, a PDF's pages) would hide the start the request before wrote
  const newest = messages.findLastIndex((m) => m.role === 'assistant');
  for (const m of new Set([messages[newest - 1], messages.at(-1)])) markEnd(m);
  const body: AnthropicBody = {
    model: req.model,
    // The model's longest answer by default: thinking comes out of the same length, and a short one cuts long work off
    max_tokens: p.maxTokens ?? req.maxOutputTokens ?? ANTHROPIC_DEFAULT_MAX_TOKENS,
    messages,
    stream: true
  };
  // Without it a continued turn runs in a new container, without what its code had (docs: server tools, pause_turn)
  if (container) body.container = container;
  // A JSON Schema goes as structured output; any JSON object, which the API has no setting for, as an instruction
  const format = req.responseFormat;
  const output: NonNullable<AnthropicBody['output_config']> = {};
  if (format?.type === 'json-schema') output.format = { type: 'json_schema', schema: format.schema };
  const how = claudeThinking(req.model);
  const off = p.reasoningEffort === 'none';
  if (p.reasoningEffort && !off) output.effort = p.reasoningEffort;
  if (Object.keys(output).length) body.output_config = output;
  const filters = !!req.webSearch && filtersSearch(req.model);
  const instructions = [system, filters ? searchCodeNote(!!req.tools?.length) : '', format?.type === 'json' ? JSON_ONLY : ''].filter(Boolean).join('\n\n');
  if (instructions) body.system = [{ type: 'text', text: instructions, cache_control: FOR_AN_HOUR }];
  // Turned off (with nothing else: display and block_binding are refused with it); else adaptive where the model
  // thinks by default or a level was chosen (a model with no adaptive thinking takes the level as its effort alone),
  // with its summary shown instead of an empty block. On Claude 5, a thinking block sent back after what came before
  // it changed is dropped, not refused (accounts made since 2026-08-31 are refused by default): a turn's tools change
  // when it loads some, and older answers are sent in a shape of their own
  if (off) body.thinking = { type: how.off };
  else if (how.byDefault || (p.reasoningEffort && how.adaptive))
    body.thinking = { type: 'adaptive', display: 'summarized', ...(how.byDefault ? { block_binding: { prefix_mismatch_behavior: 'drop_block' } } : {}) };
  if (p.temperature !== undefined && how.temperature && body.thinking?.type !== 'adaptive') body.temperature = Math.min(1, p.temperature);
  const tools: NonNullable<AnthropicBody['tools']> = (req.tools ?? []).map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
  if (req.webSearch) tools.push({ type: filters ? 'web_search_20260209' : 'web_search_20250305', name: 'web_search', max_uses: MAX_SEARCHES });
  // With no system prompt, the tools' breakpoint goes on the last of them
  const lastTool = tools.at(-1);
  if (!body.system && lastTool) tools[tools.length - 1] = { ...lastTool, cache_control: FOR_AN_HOUR };
  if (tools.length) body.tools = tools;
  const choice = req.toolChoice;
  if (choice && tools.length) body.tool_choice = choice === 'required' ? { type: 'any' } : typeof choice === 'string' ? { type: choice } : { type: 'tool', name: choice.name };
  return body;
}

function mapStop(r: string | undefined): 'stop' | 'length' | 'tool-calls' | 'content-filter' | 'pause' {
  // Cut short: by the answer's length, by the model's context, or with JSON that did not come to fit its schema
  if (r === 'max_tokens' || r === 'model_context_window_exceeded' || r === 'schema_enforcement_failed') return 'length';
  if (r === 'tool_use') return 'tool-calls';
  if (r === 'refusal') return 'content-filter';
  if (r === 'pause_turn') return 'pause';
  return 'stop';
}

/** The search query out of a server_tool_use input */
const queryOf = (input: unknown): string | undefined => stringOf(fieldsOf(input).query);

/** A content block as it starts, with what the reader takes from it */
type StartBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string; signature: string }
  /** Thinking encrypted whole (data), which goes back as it came */
  | { type: 'redacted_thinking'; data: string }
  | { type: 'tool_use'; id: string; name: string }
  | { type: 'server_tool_use'; id: string; name: string; query?: string }
  | { type: 'web_search_tool_result'; id: string; results: { sources: { url: string; title?: string }[]; count: number } | { error: string } }
  /** A code run's result (code_execution_, bash_code_execution_, text_editor_code_execution_tool_result) */
  | { type: 'code_result' }
  | { type: 'other' };

/** A piece of a content block */
type Delta =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string }
  | { type: 'signature'; signature: string }
  /** citation: as received, kept in its block */
  | { type: 'citation'; citation: unknown; source?: { url: string; title?: string; snippet?: string } }
  | { type: 'input_json'; json: string };

/** What the reader takes from a stream's event (index: Anthropic's block number) */
type AnthropicEvent =
  | { type: 'message_start'; usage: { input: number; cached: number; written: number; writtenForAnHour: number; output: number }; container?: string }
  /** raw: the block as received, kept for provider-content */
  | { type: 'block_start'; index: number; block: StartBlock; raw: Record<string, unknown> }
  | { type: 'block_delta'; index: number; delta: Delta }
  | { type: 'block_stop'; index: number }
  | { type: 'message_delta'; stop?: string; outputTokens?: number; webSearches?: number; container?: string }
  /** An error sent inside the stream: the status its type goes with, and the event as its body */
  | { type: 'error'; status: number; body: unknown };

function parseEvent(raw: unknown): AnthropicEvent | undefined {
  const d = fieldsOf(raw);
  const index = numberOf(d.index);
  switch (d.type) {
    case 'message_start': {
      const message = fieldsOf(d.message);
      const u = fieldsOf(message.usage);
      const count = (x: unknown) => numberOf(x) ?? 0;
      return {
        type: 'message_start',
        usage: {
          input: count(u.input_tokens),
          cached: count(u.cache_read_input_tokens),
          written: count(u.cache_creation_input_tokens),
          writtenForAnHour: count(fieldsOf(u.cache_creation).ephemeral_1h_input_tokens),
          output: count(u.output_tokens)
        },
        container: stringOf(fieldsOf(message.container).id)
      };
    }
    case 'content_block_start': {
      const block = fieldsOf(d.content_block);
      return index === undefined ? undefined : { type: 'block_start', index, block: parseStartBlock(block), raw: block };
    }
    case 'content_block_delta': {
      const delta = parseDelta(fieldsOf(d.delta));
      return index === undefined || !delta ? undefined : { type: 'block_delta', index, delta };
    }
    case 'content_block_stop':
      return index === undefined ? undefined : { type: 'block_stop', index };
    case 'message_delta': {
      const delta = fieldsOf(d.delta);
      const u = fieldsOf(d.usage);
      return {
        type: 'message_delta',
        stop: stringOf(delta.stop_reason),
        outputTokens: numberOf(u.output_tokens),
        // Searches from code count as searches; its code_execution_requests are free next to 20260209
        webSearches: numberOf(fieldsOf(u.server_tool_use).web_search_requests),
        container: stringOf(fieldsOf(delta.container).id)
      };
    }
    case 'error': {
      const type = stringOf(fieldsOf(d.error).type) ?? '';
      return { type: 'error', status: STATUS_OF_ERROR.get(type) ?? 500, body: d };
    }
  }
  return undefined;
}

/** A block that names a call without its id or name is kept as an unknown one: nothing could answer it */
function parseStartBlock(cb: Record<string, unknown>): StartBlock {
  const id = stringOf(cb.id);
  const name = stringOf(cb.name);
  switch (cb.type) {
    case 'text':
      return { type: 'text', text: stringOf(cb.text) ?? '' };
    case 'thinking':
      return { type: 'thinking', thinking: stringOf(cb.thinking) ?? '', signature: stringOf(cb.signature) ?? '' };
    case 'redacted_thinking': {
      const data = stringOf(cb.data);
      return data ? { type: 'redacted_thinking', data } : { type: 'other' };
    }
    case 'tool_use':
      return id && name ? { type: 'tool_use', id, name } : { type: 'other' };
    case 'server_tool_use':
      return id && name ? { type: 'server_tool_use', id, name, query: queryOf(cb.input) } : { type: 'other' };
    case 'web_search_tool_result': {
      const id = stringOf(cb.tool_use_id);
      if (!id) return { type: 'other' };
      if (!Array.isArray(cb.content)) return { type: 'web_search_tool_result', id, results: { error: stringOf(fieldsOf(cb.content).error_code) ?? 'error' } };
      const results = listOf(cb.content);
      const sources = results.map(fieldsOf).flatMap((r) => (r.type === 'web_search_result' && typeof r.url === 'string' ? [{ url: r.url, title: stringOf(r.title) }] : []));
      return { type: 'web_search_tool_result', id, results: { sources, count: results.length } };
    }
  }
  // A code run's result: it may come in the response after its call, which then goes back verbatim too
  return typeof cb.type === 'string' && cb.type.endsWith('_tool_result') ? { type: 'code_result' } : { type: 'other' };
}

function parseDelta(d: Record<string, unknown>): Delta | undefined {
  switch (d.type) {
    case 'text_delta': {
      const text = stringOf(d.text);
      return text ? { type: 'text', text } : undefined;
    }
    case 'thinking_delta': {
      const thinking = stringOf(d.thinking);
      return thinking ? { type: 'thinking', thinking } : undefined;
    }
    case 'signature_delta': {
      const signature = stringOf(d.signature);
      return signature ? { type: 'signature', signature } : undefined;
    }
    case 'citations_delta': {
      if (!d.citation) return undefined;
      const c = fieldsOf(d.citation);
      return { type: 'citation', citation: d.citation, ...(typeof c.url === 'string' ? { source: { url: c.url, title: stringOf(c.title), snippet: stringOf(c.cited_text) } } : {}) };
    }
    case 'input_json_delta': {
      const json = stringOf(d.partial_json);
      return json === undefined ? undefined : { type: 'input_json', json };
    }
  }
  return undefined;
}

/** A block while it streams: raw is the block as received, its pieces added as they come (for provider-content) */
type Block = { raw: Record<string, unknown> } & (
  | { kind: 'text'; text: string; citations: unknown[] }
  | { kind: 'reasoning'; thinking: string; signature: string; redacted?: true }
  | { kind: 'tool'; args: string }
  | { kind: 'server-tool'; id: string; name: string; query?: string; args: string }
  | { kind: 'other' }
);

/** A block's end; whole: its stop arrived (a thinking block's signature is complete only then) */
function* blockEnd(index: number, b: Block, whole = false): Generator<ProviderEvent> {
  switch (b.kind) {
    case 'tool': {
      const { input, parseError } = parseArgs(b.args);
      b.raw.input = input;
      yield { type: 'tool-call-end', index, input, parseError };
      break;
    }
    case 'server-tool': {
      // A call Claude makes streams its input; a search its code makes arrives whole
      let query = b.query;
      if (b.args) {
        b.raw.input = parseArgs(b.args).input;
        query = queryOf(b.raw.input);
      }
      if (b.name === 'web_search') yield { type: 'server-tool', id: b.id, name: 'web_search', query, state: 'running' };
      break;
    }
    case 'text':
      yield { type: 'text-end', index };
      break;
    case 'reasoning':
      yield { type: 'reasoning-end', index, ...(whole && b.signature ? { signature: { provider: 'anthropic', value: b.signature, ...(b.redacted ? { redacted: b.redacted } : {}) } } : {}) };
      break;
    case 'other':
      break;
    default:
      assertNever(b);
  }
}

/** The HTTP status each error type of the API goes with, for an error sent inside the stream (docs: API errors) */
const STATUS_OF_ERROR = new Map([
  ['invalid_request_error', 400],
  ['authentication_error', 401],
  ['billing_error', 402],
  ['permission_error', 403],
  ['not_found_error', 404],
  ['request_too_large', 413],
  ['rate_limit_error', 429],
  ['api_error', 500],
  ['timeout_error', 504],
  ['overloaded_error', 529]
]);

export const anthropicAdapter: ProviderAdapter = {
  async listModels(cfg, preset, transport, auth): Promise<ModelInfo[]> {
    const res = await send(cfg, preset, transport, auth, preset.modelsPath ?? 'models?limit=100', { method: 'GET', headers: { Accept: 'application/json' } });
    const json: unknown = await res.json();
    return listOf(fieldsOf(json).data)
      .map((raw) => preset.mapModel?.(raw, cfg.id))
      .filter((m): m is ModelInfo => !!m);
  },

  chat(cfg, preset, auth, req, transport) {
    // Block number (Anthropic's index) → this app's block
    const blocks = new Map<number, Block>();
    const closeAll = function* (): Generator<ProviderEvent> {
      for (const [index, b] of blocks) yield* blockEnd(index, b);
      blocks.clear();
    };
    const request = () => {
      const body = buildAnthropicBody(req);
      return send(cfg, preset, transport, auth, 'messages', {
        method: 'POST',
        // block_binding is taken only with its beta
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...(body.thinking?.type === 'adaptive' && body.thinking.block_binding ? { 'anthropic-beta': THINKING_BINDING_BETA } : {}) },
        body: JSON.stringify(body),
        signal: req.signal
      });
    };
    return streamAnswer(req.signal, request, read, closeAll);

    async function* read(data: AsyncIterable<unknown>): AsyncGenerator<ProviderEvent> {
      // Every block as received (for provider-content)
      const content: Record<string, unknown>[] = [];
      let usedServerTools = false;
      let container: string | undefined;
      let usage = { inputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0, cacheWriteHourTokens: 0, outputTokens: 0, webSearches: 0 };
      let stop: string | undefined;
      for await (const raw of data) {
        const e = parseEvent(raw);
        if (!e) continue;
        switch (e.type) {
          case 'message_start': {
            const u = e.usage;
            usage = { ...usage, inputTokens: u.input + u.written + u.cached, cachedInputTokens: u.cached, cacheWriteTokens: u.written, cacheWriteHourTokens: u.writtenForAnHour, outputTokens: u.output };
            container = e.container ?? container;
            break;
          }
          case 'block_start': {
            const { index, block } = e;
            const raw = structuredClone(e.raw);
            content[index] = raw;
            switch (block.type) {
              case 'tool_use':
                blocks.set(index, { kind: 'tool', raw, args: '' });
                yield { type: 'tool-call-start', index, toolCallId: block.id, name: block.name };
                break;
              case 'server_tool_use':
                usedServerTools = true;
                blocks.set(index, { kind: 'server-tool', raw, id: block.id, name: block.name, query: block.query, args: '' });
                // Searches are shown; the code runs that filter their results are not
                if (block.name === 'web_search') yield { type: 'server-tool', id: block.id, name: 'web_search', query: block.query, state: 'running' };
                break;
              case 'web_search_tool_result': {
                usedServerTools = true;
                blocks.set(index, { kind: 'other', raw });
                const r = block.results;
                if ('error' in r) yield { type: 'server-tool', id: block.id, name: 'web_search', state: 'error', error: r.error };
                else {
                  for (const s of r.sources) yield { type: 'source', ...s };
                  yield { type: 'server-tool', id: block.id, name: 'web_search', state: 'done', resultCount: r.count };
                }
                break;
              }
              case 'code_result':
                usedServerTools = true;
                blocks.set(index, { kind: 'other', raw });
                break;
              case 'thinking':
                blocks.set(index, { kind: 'reasoning', raw, thinking: block.thinking, signature: block.signature });
                yield { type: 'reasoning-start', index };
                if (block.thinking) yield { type: 'reasoning-delta', index, delta: block.thinking };
                break;
              case 'redacted_thinking':
                blocks.set(index, { kind: 'reasoning', raw, thinking: '', signature: block.data, redacted: true });
                yield { type: 'reasoning-start', index };
                break;
              case 'text':
                blocks.set(index, { kind: 'text', raw, text: block.text, citations: [...listOf(raw.citations)] });
                yield { type: 'text-start', index };
                if (block.text) yield { type: 'text-delta', index, delta: block.text };
                break;
              case 'other':
                blocks.set(index, { kind: 'other', raw });
                break;
              default:
                assertNever(block);
            }
            break;
          }
          case 'block_delta': {
            const { index, delta } = e;
            const b = blocks.get(index);
            if (!b) break;
            if (delta.type === 'text' && b.kind === 'text') {
              b.raw.text = b.text += delta.text;
              yield { type: 'text-delta', index, delta: delta.text };
            } else if (delta.type === 'thinking' && b.kind === 'reasoning') {
              b.raw.thinking = b.thinking += delta.thinking;
              yield { type: 'reasoning-delta', index, delta: delta.thinking };
            } else if (delta.type === 'signature' && b.kind === 'reasoning') b.raw.signature = b.signature += delta.signature;
            else if (delta.type === 'citation' && b.kind === 'text') {
              b.citations.push(delta.citation);
              b.raw.citations = b.citations;
              if (delta.source) yield { type: 'source', ...delta.source };
            } else if (delta.type === 'input_json' && (b.kind === 'tool' || b.kind === 'server-tool')) {
              b.args += delta.json;
              if (b.kind === 'tool') yield { type: 'tool-call-delta', index, argsDelta: delta.json };
            }
            break;
          }
          case 'block_stop': {
            const b = blocks.get(e.index);
            if (!b) break;
            blocks.delete(e.index);
            yield* blockEnd(e.index, b, true);
            break;
          }
          case 'message_delta':
            stop = e.stop ?? stop;
            if (e.outputTokens !== undefined) usage.outputTokens = e.outputTokens;
            if (e.webSearches !== undefined) usage.webSearches = e.webSearches;
            container = e.container ?? container;
            break;
          case 'error':
            yield* closeAll();
            yield { type: 'error', error: classifyError(e.status, e.body) };
            return;
          default:
            assertNever(e);
        }
      }
      yield* closeAll();
      // A step with server tools is sent back exactly as received while the turn runs
      if (usedServerTools) yield { type: 'provider-content', provider: 'anthropic', content: content.filter(Boolean), ...(container ? { container } : {}) };
      yield {
        type: 'usage',
        usage: {
          inputTokens: usage.inputTokens,
          cachedInputTokens: usage.cachedInputTokens || undefined,
          cacheWriteTokens: usage.cacheWriteTokens || undefined,
          cacheWriteHourTokens: usage.cacheWriteHourTokens || undefined,
          outputTokens: usage.outputTokens,
          webSearches: usage.webSearches || undefined
        }
      };
      yield { type: 'done', reason: mapStop(stop) };
    }
  }
};
