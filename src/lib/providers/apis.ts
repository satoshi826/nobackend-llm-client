// The four APIs the adapters speak, as the presets read them: the parameters each body builder sends or leaves out
// (checked against the bodies in params.test.ts), and what a model does by its name where its model list does not say.
// Apart from the adapters (the request code), which load when a request first needs them: the presets are on the
// first screen
import type { AdapterKind, ParamList } from './types';

// ---- Chat Completions (openai-compatible.ts) ----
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

// ---- Responses (openai-responses.ts) ----
/**
 * The effort levels of a model and its default, by its name (the model list says nothing of what a model can do), as
 * the model pages list them (read 2026-12-28): of GPT-6 and later, 'none' on gpt-6-sol, gpt-6-luna and gpt-6.1-terra
 * only, the default medium where a page says so (GPT-6.2 and Astra say none); GPT-5.x by its table; the o-series and
 * other GPT-5 models the three common ones. A model with none does not reason
 */
const GPT5_EFFORTS: [RegExp, string[], string?][] = [
  [/^gpt-5\.6/, ['none', 'low', 'medium', 'high', 'xhigh', 'max'], 'medium'],
  [/^gpt-5\.5-pro/, ['medium', 'high', 'xhigh'], 'high'],
  [/^gpt-5\.5/, ['none', 'low', 'medium', 'high', 'xhigh'], 'medium'],
  [/^gpt-5\.4-pro/, ['medium', 'high', 'xhigh'], 'medium'],
  [/^gpt-5\.2-pro/, ['medium', 'high', 'xhigh']],
  [/^gpt-5\.(4|2)(?!-codex)/, ['none', 'low', 'medium', 'high', 'xhigh'], 'none'],
  [/^gpt-5\.3-codex/, ['low', 'medium', 'high', 'xhigh']],
  [/^gpt-5\.1(?!-codex)/, ['none', 'low', 'medium', 'high'], 'none']
];
export function openaiEfforts(id: string): { levels: string[]; default?: string } | undefined {
  if (/^gpt-([6-9]|\d{2})/.test(id))
    return { levels: [...(/^gpt-6-(sol|luna)|^gpt-6\.1-terra/.test(id) ? ['none'] : []), 'low', 'medium', 'high', 'xhigh', 'max'], ...(/^gpt-6(\.1)?-(sol|luna|terra)/.test(id) ? { default: 'medium' } : {}) };
  const row = GPT5_EFFORTS.find(([match]) => match.test(id));
  if (row) return { levels: row[1], ...(row[2] ? { default: row[2] } : {}) };
  if (/^o\d|^gpt-5/.test(id)) return { levels: ['low', 'medium', 'high'], default: 'medium' };
  return undefined;
}

/**
 * The highest temperature the body builders send for a model as it was asked, by its API and the model's name:
 * undefined where they send none (OpenAI's reasoning models and Claude 4.7 and later refuse it), 1 where they lower a
 * higher one to 1 (Anthropic's highest), else 2
 */
export function temperatureMax(kind: AdapterKind, model: string): number | undefined {
  if (kind === 'openai-responses') return openaiEfforts(model) ? undefined : 2;
  if (kind === 'anthropic') return claudeThinking(model).temperature ? 1 : undefined;
  return 2;
}

/** The Responses parameters buildResponsesBody sends or leaves out (the preset adds the flex tier's) */
export const RESPONSES_PARAMS: ParamList = {
  model: { auto: "the chat's model" },
  input: { auto: 'the conversation, with images and PDFs as input parts and earlier reasoning as its encrypted items' },
  instructions: { auto: 'the instructions' },
  store: { auto: 'false: OpenAI keeps no response, so nothing of a conversation stays there to be read back' },
  stream: { auto: 'the answer shows as it is written' },
  include: { auto: "reasoning.encrypted_content, on models that reason: their reasoning comes back to be sent again (store is false). Search sources are the answer's citations, which have titles" },
  max_output_tokens: { offered: "the chat's answer length (the model list gives no longest)" },
  'reasoning.effort': { offered: "the levels of the model's page, by its name ('none' turns thinking off where the page lists it): the model list gives none" },
  'reasoning.summary': { auto: 'auto, on models that reason: the summary is the reasoning shown; asked again without it for an organization not verified for summaries' },
  'reasoning.context': { out: 'its default keeps what the conversation sends back, which the chat chooses' },
  'reasoning.mode': { out: 'not yet offered' },
  temperature: { offered: 'Settings → Chat, on models that do not reason (reasoning models refuse it)' },
  tools: { auto: "the app's tools the chat has on (strict where their schema is already strict-ready, else not, so the API does not reshape it), and web_search when it is on" },
  'web_search.search_context_size': { out: 'not yet offered' },
  'web_search.filters': { out: 'not yet offered' },
  'web_search.user_location': { out: 'not yet offered' },
  'web_search.external_web_access': { out: 'left at its default' },
  'web_search.return_token_budget': { out: 'not yet offered' },
  web_search_preview: { out: 'the legacy search tool; web_search replaces it' },
  image_generation: { out: 'images are made by the images feature with the same key (images/generations)' },
  max_tool_calls: { auto: 'with web search: at most 5 searches an answer (each is billed)' },
  tool_choice: { auto: 'what a side job or a page asks for' },
  parallel_tool_calls: { out: 'its default (true): several calls in one step, which the app runs' },
  'text.format': { auto: 'JSON a side job or a page asks for' },
  'text.verbosity': { out: 'not yet offered' },
  prompt_cache_key: { auto: "the conversation's id: its requests reach the machine that holds its cache" },
  prompt_cache_options: { out: 'the default (implicit caching) serves the start a request shares with the one before' },
  prompt_cache_retention: { out: 'deprecated' },
  previous_response_id: { out: 'it needs stored responses: the conversation is sent whole instead' },
  conversation: { out: 'it keeps the conversation at OpenAI: sent whole instead' },
  context_management: { out: 'the app compacts the conversation itself' },
  truncation: { out: 'the app fits the conversation to the context itself' },
  background: { out: 'answers stream as they are written' },
  background_options: { out: 'answers stream as they are written' },
  'image.context_compression': { out: 'not yet offered' },
  access_programs: { out: 'not yet offered' },
  moderation: { out: 'not yet offered' },
  storage_routing: { out: 'nothing is stored' },
  metadata: { out: 'nothing to tag: no response is stored' },
  safety_identifier: { out: 'it would identify the user' },
  user: { out: 'it would identify the user' },
  top_p: { out: 'not yet offered' },
  top_logprobs: { out: 'not yet offered' },
  stream_options: { out: 'its default pads the deltas (include_obfuscation), against reading the text from their sizes' }
};

// ---- Messages (anthropic.ts) ----
/** Claude models whose thinking is turned off only before their first tool call (between_tools), not altogether */
const OFF_BETWEEN_TOOLS = /^claude-sonnet-5-5(\b|-)/;

/**
 * How a model thinks, by its name (claude-<line>-<major>[-<minor>]): a request carries no model list, so the adapter
 * goes by the name, and the preset's mapping, which reads the list, is checked against it for the default models.
 * byDefault: it thinks when the request says nothing (Claude 5 and later); adaptive: it takes adaptive thinking
 * (Claude 4.6 and later); off: the type that turns it off; defaultEffort: the level it takes when none is named
 * (docs: effort, "Default effort"), 'none' for a model that thinks only when asked; temperature: it takes one while
 * it does not think (Claude 4.6 and earlier; later ones refuse any but 1)
 */
export function claudeThinking(model: string): { byDefault: boolean; adaptive: boolean; off: 'disabled' | 'between_tools'; defaultEffort: string; temperature: boolean } {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2})(?!\d))?/.exec(model);
  const major = Number(m?.[2] ?? 0);
  const minor = Number(m?.[3] ?? 0);
  const byDefault = major >= 5;
  const adaptive = byDefault || (major === 4 && minor >= 6);
  const temperature = !byDefault && !(major === 4 && minor >= 7) && !/^claude-mythos-preview(\b|-)/.test(model);
  const defaultEffort = byDefault ? (/^claude-((opus|haiku)-5-5|(opus|sonnet)-5-6)(\b|-)/.test(model) ? 'medium' : 'high') : adaptive ? 'none' : 'high';
  return { byDefault, adaptive, off: OFF_BETWEEN_TOOLS.test(model) ? 'between_tools' : 'disabled', defaultEffort, temperature };
}

/** The Messages API parameters buildAnthropicBody sends or leaves out */
export const ANTHROPIC_PARAMS: ParamList = {
  model: { auto: "the chat's model" },
  messages: { auto: 'the conversation, marked for the prompt cache' },
  system: { auto: 'the instructions, marked for the prompt cache' },
  stream: { auto: 'the answer shows as it is written' },
  max_tokens: { offered: "the chat's answer length; else the model list's longest (the API needs one)" },
  temperature: { offered: 'Settings → Chat, at most 1, on Claude 4.6 and earlier while they do not think (refused elsewhere)' },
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
  cache_control: { out: 'the marks on the blocks themselves say what is kept, and for how long' },
  speed: { out: "not yet offered: 'fast', at twice the price, on a few models" },
  inference_geo: { out: 'not yet offered' },
  metadata: { out: 'it would identify the user' },
  diagnostics: { out: 'not used' },
  top_p: { out: 'not yet offered' },
  top_k: { out: 'not yet offered' },
  stop_sequences: { out: 'not yet offered' },
  service_tier: { out: 'not yet offered' }
};

// ---- generateContent (gemini.ts) ----
/** The generateContent parameters buildGeminiBody sends or leaves out */
export const GEMINI_PARAMS: ParamList = {
  contents: { auto: 'the conversation' },
  systemInstruction: { auto: 'the instructions' },
  'generationConfig.temperature': { offered: 'Settings → Chat; Gemini 3.6 Flash and newer ignore it without saying so' },
  'generationConfig.maxOutputTokens': { offered: "the chat's answer length, up to the model list's longest" },
  'generationConfig.thinkingConfig.includeThoughts': { auto: 'thinking models: their thought summaries are shown' },
  'generationConfig.thinkingConfig.thinkingLevel': { offered: "the levels of the thinking guide's table, by the model's name (the model list says only that a model thinks); no model can turn thinking off" },
  'generationConfig.thinkingConfig.thinkingBudget': { out: 'Gemini 2.5 only, retired but Flash-Lite (off by default); refused together with thinkingLevel' },
  'generationConfig.responseModalities': { auto: 'TEXT and IMAGE for the models whose name says they make images' },
  'generationConfig.responseMimeType': { auto: 'JSON a side job or a page asks for' },
  'generationConfig.responseJsonSchema': { auto: 'a JSON Schema a side job or a page asks for' },
  'generationConfig.topP': { out: 'not yet offered' },
  'generationConfig.topK': { out: 'not yet offered' },
  'generationConfig.stopSequences': { out: 'not yet offered' },
  'generationConfig.seed': { out: 'not yet offered' },
  tools: { auto: "the app's tools the chat has on, and Google Search when web search is on" },
  toolConfig: { auto: 'what a side job or a page asks for' },
  store: { auto: "false: the request is not logged, whatever the project's logging setting says" },
  serviceTier: { out: 'not yet offered: flex, at half the price' },
  cacheControl: { out: 'the default (implicit caching) serves the start a request shares with the one before' },
  continuationToken: { out: 'the conversation is sent whole instead' },
  safetySettings: { out: 'not yet offered' }
};

/**
 * The thinking levels a model takes (thinkingLevel), with its default, from the thinking guide's table (read
 * 2026-12-28): the model list says only that a model thinks. None for a model the table does not list (an alias such
 * as gemini-flash-latest, whose target is not documented); a level outside a model's set is refused
 */
const GEMINI_LEVELS: [RegExp, string[], string][] = [
  [/^gemini-helium/, ['minimal', 'low', 'medium', 'high', 'xhigh'], 'high'],
  [/^gemini-4-(neon|hydrogen)/, ['low', 'medium', 'high', 'xhigh'], 'high'],
  [/^gemini-4-/, ['low', 'medium', 'high'], 'medium'],
  [/^gemini-3\.8-flash/, ['low', 'medium', 'high'], 'medium'],
  [/^gemini-3\.6-flash/, ['minimal', 'low', 'medium', 'high'], 'medium'],
  [/^gemini-3\.(5|1)-flash-lite/, ['minimal', 'low', 'medium', 'high'], 'minimal'],
  [/^gemini-3\.1-pro/, ['low', 'medium', 'high'], 'high'],
  [/^gemini-3-flash/, ['minimal', 'low', 'medium', 'high'], 'high']
];
export function geminiLevels(model: string): { levels: string[]; default: string } | undefined {
  const row = GEMINI_LEVELS.find(([match]) => match.test(model));
  return row && { levels: row[1], default: row[2] };
}
