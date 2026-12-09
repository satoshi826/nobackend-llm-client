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
import type { ChatMessage, ChatRequest, MediaPart, ModelInfo, ParamList, ProviderAdapter, ProviderEvent, Part } from './types';
import { parseSSE } from './sse';
import { classifyError, failureOf, isAbort } from './errors';
import { mediaOf, send, textOf, toolResultText } from './openai-compatible';
import { t as tp } from './messages';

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
/** The Messages API parameters buildAnthropicBody sends or leaves out */
export const ANTHROPIC_PARAMS: ParamList = {
  model: { auto: "the chat's model" },
  messages: { auto: 'the conversation, marked for the prompt cache' },
  system: { auto: 'the instructions, marked for the prompt cache' },
  stream: { auto: 'the answer shows as it is written' },
  max_tokens: { offered: "the chat's answer length; else the model list's longest (the API needs one)" },
  temperature: { offered: 'Settings → Chat, at most 1' },
  'output_config.effort': { offered: 'the levels the model list gives (capabilities.effort)' },
  'output_config.format': { auto: 'a JSON Schema a side job or a page asks for' },
  'thinking.type': {
    offered:
      "the chat's level: off (disabled, or between_tools where only that is taken) where the model list says the model takes it and adaptive thinking; adaptive at a level, and on Claude 5 and later, which think unless told otherwise"
  },
  'thinking.display': { auto: 'summarized: the default of Claude 4.7 and later, omitted, shows no text' },
  'thinking.block_binding': { auto: 'Claude 5 and later: a thinking block sent back after what came before it changed is dropped, not refused' },
  'thinking.budget_tokens': { out: 'extended thinking (enabled) is taken only by models with no adaptive thinking (Claude 4.5), deprecated on 4.6 and refused from 4.7' },
  tools: {
    auto: "the app's tools the chat has on, and web search when it is on, at most 5 searches: web_search_20260209 (results filtered in code execution) on Claude 4.6 and later, web_search_20250305 on older models, which refuse 20260209"
  },
  container: { auto: "the container the turn's earlier steps ran their code in (dynamic filtering), while the turn runs" },
  web_search_20260318: { out: 'adds only response_inclusion, whose "excluded" drops the search results the answer lists as sources' },
  'web_search.allowed_callers': { out: 'left at its default: from code execution on 20260209 (the filtering); ["direct"] is what 20250305 does' },
  'web_search.allowed_domains': { out: 'not yet offered' },
  'web_search.blocked_domains': { out: 'not yet offered' },
  'web_search.user_location': { out: 'not yet offered' },
  web_fetch_20260209: { out: "pages are read with the app's fetch_url, through the fetch page, which asks the user; Anthropic's fetch (and web_fetch_20250910) would reach them without asking" },
  tool_choice: { auto: 'what a side job or a page asks for' },
  top_p: { out: 'not yet offered' },
  top_k: { out: 'not yet offered' },
  stop_sequences: { out: 'not yet offered' },
  service_tier: { out: 'not yet offered' }
};
/** The instruction for an answer asked for as any JSON object */
const JSON_ONLY = 'Answer with one JSON object only, with no text before or after it.';

/** A media part as a content block: an image, or a PDF as a document */
const anthropicMedia = (m: MediaPart) => ({ type: m.mimeType === 'application/pdf' ? 'document' : 'image', source: { type: 'base64', media_type: m.mimeType, data: m.data } });

/** A tool's result: its text, and the files it shows (a tool_result holds images and documents too) */
function toolResultContent(t: ToolPart): string | any[] {
  const text = toolResultText(t);
  const media = mediaOf(t.modelMedia ?? []);
  return media.length ? [{ type: 'text', text }, ...media.map(anthropicMedia)] : text;
}

/** Normalized messages → Anthropic system and messages */
export function toAnthropic(messages: ChatMessage[]): { system: string; messages: any[]; container?: string } {
  const system: string[] = [];
  const out: any[] = [];
  /** The container the turn's code ran in (the latest step's that names one) */
  let container: string | undefined;
  const push = (role: 'user' | 'assistant', blocks: any[]) => {
    if (!blocks.length) return;
    const last = out[out.length - 1];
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
    const pc = m.vendorState?.providerContent as { provider?: string; content?: unknown[]; container?: string } | undefined;
    if (pc?.provider === 'anthropic' && Array.isArray(pc.content) && pc.content.length) {
      push('assistant', structuredClone(pc.content));
      pushResults(m.parts);
      container = pc.container ?? container;
      continue;
    }
    // Step by step, as the model answered: its thinking (signed by Anthropic), text and calls in their order, then the
    // calls' results
    let step: Part[] = [];
    const flush = () => {
      const blocks: any[] = [];
      for (const p of step) {
        if (p.type === 'reasoning') {
          if (p.signature?.provider === 'anthropic') blocks.push({ type: 'thinking', thinking: p.text, signature: p.signature.value });
        } else if (p.type === 'tool') blocks.push({ type: 'tool_use', id: p.toolCallId, name: p.name, input: p.input && typeof p.input === 'object' ? p.input : {} });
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

/** Claude models whose thinking is turned off only before their first tool call (between_tools), not altogether */
const OFF_BETWEEN_TOOLS = /^claude-sonnet-5-5(\b|-)/;

/**
 * How a model thinks, by its name (claude-<line>-<major>[-<minor>]): a request carries no model list, so the adapter
 * goes by the name, and the preset's mapping, which reads the list, is checked against it for the default models.
 * byDefault: it thinks when the request says nothing (Claude 5 and later); adaptive: it takes adaptive thinking
 * (Claude 4.6 and later); off: the type that turns it off; defaultEffort: the level it takes when none is named
 * (docs: effort, "Default effort"), 'none' for a model that thinks only when asked
 */
export function claudeThinking(model: string): { byDefault: boolean; adaptive: boolean; off: 'disabled' | 'between_tools'; defaultEffort: string } {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2})(?!\d))?/.exec(model);
  const major = Number(m?.[2] ?? 0);
  const minor = Number(m?.[3] ?? 0);
  const byDefault = major >= 5;
  const adaptive = byDefault || (major === 4 && minor >= 6);
  const defaultEffort = byDefault ? (/^claude-(opus|haiku)-5-5(\b|-)/.test(model) ? 'medium' : 'high') : adaptive ? 'none' : 'high';
  return { byDefault, adaptive, off: OFF_BETWEEN_TOOLS.test(model) ? 'between_tools' : 'disabled', defaultEffort };
}

/** Block types a cache breakpoint may be put on */
const CACHEABLE = new Set(['text', 'tool_use', 'tool_result', 'image', 'document']);

export function buildAnthropicBody(req: ChatRequest): Record<string, any> {
  const { system, messages, container } = toAnthropic(req.messages);
  const p = req.params ?? {};
  // Prompt cache: put breakpoints after the system prompt and at the end of the last message
  const last = messages[messages.length - 1];
  const lastBlock = last?.content?.[last.content.length - 1];
  if (lastBlock && CACHEABLE.has(lastBlock.type)) last.content[last.content.length - 1] = { ...lastBlock, cache_control: { type: 'ephemeral' } };
  const body: Record<string, any> = {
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
  const output: Record<string, unknown> = {};
  if (format?.type === 'json-schema') output.format = { type: 'json_schema', schema: format.schema };
  const how = claudeThinking(req.model);
  const off = p.reasoningEffort === 'none';
  if (p.reasoningEffort && !off) output.effort = p.reasoningEffort;
  if (Object.keys(output).length) body.output_config = output;
  const instructions = format?.type === 'json' ? [system, JSON_ONLY].filter(Boolean).join('\n\n') : system;
  if (instructions) body.system = [{ type: 'text', text: instructions, cache_control: { type: 'ephemeral' } }];
  // Turned off (with nothing else: display and block_binding are refused with it); else adaptive where the model
  // thinks by default or a level was chosen (a model with no adaptive thinking takes the level as its effort alone),
  // with its summary shown instead of an empty block. On Claude 5, a thinking block sent back after what came before
  // it changed is dropped, not refused (accounts made since 2026-08-31 are refused by default): a turn's tools change
  // when it loads some, and older answers are sent in a shape of their own
  if (off) body.thinking = { type: how.off };
  else if (how.byDefault || (p.reasoningEffort && how.adaptive))
    body.thinking = { type: 'adaptive', display: 'summarized', ...(how.byDefault ? { block_binding: { prefix_mismatch_behavior: 'drop_block' } } : {}) };
  if (p.temperature !== undefined) body.temperature = Math.min(1, p.temperature);
  const tools: any[] = (req.tools ?? []).map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
  if (req.webSearch) tools.push({ type: filtersSearch(req.model) ? 'web_search_20260209' : 'web_search_20250305', name: 'web_search', max_uses: MAX_SEARCHES });
  if (tools.length) body.tools = tools;
  const choice = req.toolChoice;
  if (choice && tools.length) body.tool_choice = choice === 'required' ? { type: 'any' } : typeof choice === 'string' ? { type: choice } : { type: 'tool', name: choice.name };
  return body;
}

function mapStop(r: string | undefined): 'stop' | 'length' | 'tool-calls' | 'content-filter' | 'pause' {
  if (r === 'max_tokens') return 'length';
  if (r === 'tool_use') return 'tool-calls';
  if (r === 'refusal') return 'content-filter';
  if (r === 'pause_turn') return 'pause';
  return 'stop';
}

/** The search query out of a server_tool_use input */
function queryOf(input: unknown): string | undefined {
  const q = (input as { query?: unknown } | null)?.query;
  return typeof q === 'string' ? q : undefined;
}

type Block =
  | { kind: 'text' | 'reasoning'; raw: any }
  | { kind: 'tool'; args: string; raw: any }
  | { kind: 'server-tool'; args: string; raw: any }
  | { kind: 'other'; raw: any };

/** The HTTP status each error type of the API goes with, for an error sent inside the stream (docs: API errors) */
const STATUS_OF_ERROR: Record<string, number> = {
  invalid_request_error: 400,
  authentication_error: 401,
  billing_error: 402,
  permission_error: 403,
  not_found_error: 404,
  request_too_large: 413,
  rate_limit_error: 429,
  api_error: 500,
  timeout_error: 504,
  overloaded_error: 529
};

export const anthropicAdapter: ProviderAdapter = {
  async listModels(cfg, preset, transport, auth): Promise<ModelInfo[]> {
    const res = await send(cfg, preset, transport, auth, preset.modelsPath ?? 'models?limit=100', { method: 'GET', headers: { Accept: 'application/json' } });
    const json = await res.json();
    const list: any[] = Array.isArray(json?.data) ? json.data : [];
    return list.map((raw) => preset.mapModel?.(raw, cfg.id)).filter((m): m is ModelInfo => !!m);
  },

  async *chat(cfg, preset, auth, req, transport): AsyncGenerator<ProviderEvent> {
    let res: Response;
    try {
      const body = buildAnthropicBody(req);
      res = await send(cfg, preset, transport, auth, 'messages', {
        method: 'POST',
        // block_binding is taken only with its beta
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...(body.thinking?.block_binding ? { 'anthropic-beta': THINKING_BINDING_BETA } : {}) },
        body: JSON.stringify(body),
        signal: req.signal
      });
    } catch (e) {
      yield { type: 'error', error: failureOf(e, preset.corsHint) };
      return;
    }
    if (!res.body) {
      yield { type: 'error', error: { kind: 'server', message: tp('stream.emptyBody') } };
      return;
    }
    yield { type: 'start' };
    // Block number (Anthropic's index) → this app's block, and every block as received (for provider-content)
    const blocks = new Map<number, Block>();
    const content: any[] = [];
    let usedServerTools = false;
    let container: string | undefined;
    let usage = { inputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 0, webSearches: 0 };
    let stop: string | undefined;
    const parseArgs = (args: string): { input: unknown; parseError?: string } => {
      try {
        return { input: args ? JSON.parse(args) : {} };
      } catch (e) {
        return { input: {}, parseError: String(e) };
      }
    };
    /** whole: the block's stop arrived (a thinking block's signature is complete only then) */
    const finish = function* (index: number, b: Block, whole = false): Generator<ProviderEvent> {
      if (b.kind === 'tool') {
        const { input, parseError } = parseArgs(b.args);
        b.raw.input = input;
        yield { type: 'tool-call-end', index, input, parseError };
      } else if (b.kind === 'server-tool') {
        // A call Claude makes streams its input; a search its code makes arrives whole
        if (b.args) b.raw.input = parseArgs(b.args).input;
        if (b.raw.name === 'web_search') yield { type: 'server-tool', id: String(b.raw.id), name: 'web_search', query: queryOf(b.raw.input), state: 'running' };
      } else if (b.kind === 'text') yield { type: 'text-end', index };
      else if (b.kind === 'reasoning')
        yield { type: 'reasoning-end', index, ...(whole && typeof b.raw.signature === 'string' && b.raw.signature ? { signature: { provider: 'anthropic', value: b.raw.signature } } : {}) };
    };
    const closeAll = function* (): Generator<ProviderEvent> {
      for (const [index, b] of blocks) yield* finish(index, b);
      blocks.clear();
    };
    try {
      for await (const msg of parseSSE(res.body, req.signal)) {
        let d: any;
        try {
          d = JSON.parse(msg.data);
        } catch {
          continue;
        }
        switch (d?.type) {
          case 'message_start': {
            const u = d.message?.usage ?? {};
            const cached = (u.cache_read_input_tokens ?? 0) as number;
            const written = (u.cache_creation_input_tokens ?? 0) as number;
            usage = { ...usage, inputTokens: (u.input_tokens ?? 0) + written + cached, cachedInputTokens: cached, cacheWriteTokens: written, outputTokens: u.output_tokens ?? 0 };
            if (typeof d.message?.container?.id === 'string') container = d.message.container.id;
            break;
          }
          case 'content_block_start': {
            const cb = structuredClone(d.content_block ?? {});
            const index = Number(d.index);
            content[index] = cb;
            if (cb.type === 'tool_use') {
              blocks.set(index, { kind: 'tool', args: '', raw: cb });
              yield { type: 'tool-call-start', index, toolCallId: String(cb.id), name: String(cb.name) };
            } else if (cb.type === 'server_tool_use') {
              usedServerTools = true;
              blocks.set(index, { kind: 'server-tool', args: '', raw: cb });
              // Searches are shown; the code runs that filter their results are not
              if (cb.name === 'web_search') yield { type: 'server-tool', id: String(cb.id), name: 'web_search', query: queryOf(cb.input), state: 'running' };
            } else if (cb.type === 'web_search_tool_result') {
              usedServerTools = true;
              blocks.set(index, { kind: 'other', raw: cb });
              const id = String(cb.tool_use_id);
              if (Array.isArray(cb.content)) {
                for (const r of cb.content) if (r?.type === 'web_search_result' && typeof r.url === 'string') yield { type: 'source', url: r.url, title: r.title };
                yield { type: 'server-tool', id, name: 'web_search', state: 'done', resultCount: cb.content.length };
              } else yield { type: 'server-tool', id, name: 'web_search', state: 'error', error: String(cb.content?.error_code ?? 'error') };
            } else if (typeof cb.type === 'string' && cb.type.endsWith('_tool_result')) {
              // A code run's result (code_execution_, bash_code_execution_, text_editor_code_execution_): it may come
              // in the response after its call, which then goes back verbatim too
              usedServerTools = true;
              blocks.set(index, { kind: 'other', raw: cb });
            } else if (cb.type === 'thinking') {
              blocks.set(index, { kind: 'reasoning', raw: cb });
              yield { type: 'reasoning-start', index };
              if (cb.thinking) yield { type: 'reasoning-delta', index, delta: cb.thinking };
            } else if (cb.type === 'text') {
              blocks.set(index, { kind: 'text', raw: cb });
              yield { type: 'text-start', index };
              if (cb.text) yield { type: 'text-delta', index, delta: cb.text };
            } else blocks.set(index, { kind: 'other', raw: cb });
            break;
          }
          case 'content_block_delta': {
            const index = Number(d.index);
            const delta = d.delta ?? {};
            const b = blocks.get(index);
            if (!b) break;
            if (delta.type === 'text_delta' && delta.text) {
              b.raw.text = (b.raw.text ?? '') + delta.text;
              yield { type: 'text-delta', index, delta: delta.text };
            } else if (delta.type === 'thinking_delta' && delta.thinking) {
              b.raw.thinking = (b.raw.thinking ?? '') + delta.thinking;
              yield { type: 'reasoning-delta', index, delta: delta.thinking };
            } else if (delta.type === 'signature_delta' && delta.signature) b.raw.signature = (b.raw.signature ?? '') + delta.signature;
            else if (delta.type === 'citations_delta' && delta.citation) {
              const c = delta.citation;
              (b.raw.citations ??= []).push(c);
              if (typeof c.url === 'string') yield { type: 'source', url: c.url, title: c.title, snippet: c.cited_text };
            } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string' && (b.kind === 'tool' || b.kind === 'server-tool')) {
              b.args += delta.partial_json;
              if (b.kind === 'tool') yield { type: 'tool-call-delta', index, argsDelta: delta.partial_json };
            }
            break;
          }
          case 'content_block_stop': {
            const index = Number(d.index);
            const b = blocks.get(index);
            if (!b) break;
            blocks.delete(index);
            yield* finish(index, b, true);
            break;
          }
          case 'message_delta': {
            stop = d.delta?.stop_reason ?? stop;
            const u = d.usage ?? {};
            if (typeof u.output_tokens === 'number') usage.outputTokens = u.output_tokens;
            // Searches from code count as searches; its code_execution_requests are free next to 20260209
            if (typeof u.server_tool_use?.web_search_requests === 'number') usage.webSearches = u.server_tool_use.web_search_requests;
            if (typeof d.delta?.container?.id === 'string') container = d.delta.container.id;
            break;
          }
          case 'error': {
            yield* closeAll();
            yield { type: 'error', error: classifyError(STATUS_OF_ERROR[d.error?.type] ?? 500, d) };
            return;
          }
        }
      }
    } catch (e) {
      yield* closeAll();
      yield isAbort(e) || req.signal.aborted
        ? { type: 'error', error: { kind: 'aborted', message: tp('stream.stopped') } }
        : { type: 'error', error: { kind: 'network-or-cors', message: tp('stream.disconnected') } };
      return;
    }
    yield* closeAll();
    if (req.signal.aborted) {
      yield { type: 'error', error: { kind: 'aborted', message: tp('stream.stopped') } };
      return;
    }
    // A step with server tools is sent back exactly as received while the turn runs
    if (usedServerTools) yield { type: 'provider-content', provider: 'anthropic', content: content.filter(Boolean), ...(container ? { container } : {}) };
    yield {
      type: 'usage',
      usage: {
        inputTokens: usage.inputTokens,
        cachedInputTokens: usage.cachedInputTokens || undefined,
        cacheWriteTokens: usage.cacheWriteTokens || undefined,
        outputTokens: usage.outputTokens,
        webSearches: usage.webSearches || undefined
      }
    };
    yield { type: 'done', reason: mapStop(stop) };
  }
};
