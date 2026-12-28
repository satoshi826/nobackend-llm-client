// Built-in providers other than Venice / OpenRouter and the open-model hosts, and OpenAI-compatible providers added
// at build time.
import type { ModelInfo, ProviderEvent, ProviderPreset } from '../types';
import { ANTHROPIC_PARAMS, CHAT_COMPLETIONS_PARAMS, claudeThinking, GEMINI_PARAMS, geminiLevels, openaiEfforts, RESPONSES_PARAMS } from '../apis';
import type { Endpoint } from '../endpoints';
import { asMaxTokens, builtin, definePreset, FLEX_PARAMS, flexTier, MAX_TOKENS_PARAMS } from './define';
import { t as tp } from './messages';
import { timeOf } from './hosts';
import { fieldsOf, isRecord, listOf, numberOf, stringOf, stringsOf } from '../../parse';

function model(providerId: string, id: string, name: string, extra: Partial<ModelInfo> = {}): ModelInfo {
  return { providerId, id, name, capabilities: {}, privacy: 'unknown', source: 'fetched', ...extra };
}

// ---- Anthropic (native Messages API) ----
export const anthropicPreset = definePreset(builtin('anthropic'), {
  pdfInput: true,
  keyUrl: 'https://console.anthropic.com/settings/keys',
  creditUrl: 'https://console.anthropic.com/settings/billing',
  defaultModels: ['claude-sonnet-5-5', 'claude-sonnet-5', 'claude-sonnet-4-6'],
  // Claude 4.6 and later read earlier thinking (older models' API drops it, free); a tool step's thinking went with it
  // while the turn ran, so sending it again keeps the start the cache holds
  earlierReasoning: () => 'helps',
  params: ANTHROPIC_PARAMS,
  // Anthropic's web search server tool (added by the adapter when ChatRequest.webSearch is set)
  nativeWebSearch: {
    supports: () => true,
    get note() {
      return tp('anthropic.searchNote');
    }
  },
  mapModel(raw, providerId) {
    const m = fieldsOf(raw);
    const id = stringOf(m.id);
    if (!id) return null;
    // Each capability is { supported }; a list without them (older API) keeps what every current model has
    const listed = isRecord(m.capabilities);
    const cap = fieldsOf(m.capabilities);
    const supported = (c: unknown) => fieldsOf(c).supported === true;
    const has = (c: unknown) => (listed ? supported(c) : true);
    const ends = stringOf(m.retires_at)?.slice(0, 10);
    // The effort levels the model takes (output_config.effort), as the list names them, after 'none' where it says
    // thinking can be turned off and turned on as the level asks (adaptive); its default level, the list does not say
    const effort = fieldsOf(cap.effort);
    const efforts = supported(effort) ? Object.keys(effort).filter((k) => k !== 'supported' && supported(effort[k])) : [];
    const types = fieldsOf(fieldsOf(cap.thinking).types);
    const off = supported(types.adaptive) && (supported(types.disabled) || supported(types.between_tools));
    const levels = off && efforts.length ? ['none', ...efforts] : efforts;
    return model(providerId, id, stringOf(m.display_name) ?? id, {
      releasedAt: timeOf(m.created_at),
      contextLength: numberOf(m.max_input_tokens),
      maxOutputTokens: numberOf(m.max_tokens),
      capabilities: {
        tools: true,
        vision: has(cap.image_input),
        reasoning: listed ? supported(cap.thinking) : undefined,
        reasoningEffort: levels.length ? levels : undefined,
        defaultEffort: levels.length ? claudeThinking(id).defaultEffort : undefined,
        webSearch: has(fieldsOf(cap.server_tools).web_search),
        jsonSchema: listed ? supported(cap.structured_outputs) : undefined
      },
      deprecated: m.lifecycle === 'deprecated' || ends ? { date: ends } : undefined
    });
  }
});

// ---- Google Gemini (native generateContent API; lib/providers/gemini.ts) ----
const GEMINI_SKIP = /embedding|tts|transcribe|imagen|veo|live|native-audio|aqa|learnlm|robotics|computer-use/;
/** Models that output images (the models list has no field for it; their names end in -image) */
const geminiImageOut = (id: string) => /-image(-|$)|nano-banana/.test(id);
/** Google Search together with function calling: Gemini 3 and later (text models) */
const geminiSearches = (id: string) => /^gemini-([3-9]|\d{2}|helium)/.test(id) && !geminiImageOut(id);
export const geminiPreset = definePreset(builtin('gemini'), {
  pdfInput: true,
  keyUrl: 'https://aistudio.google.com/apikey',
  creditUrl: 'https://aistudio.google.com/billing',
  get freeTier() {
    return tp('gemini.freeTier');
  },
  // Models of the free tier, so a free key can answer
  defaultModels: ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-flash-latest'],
  // The adapter sends back only the current turn's signed parts (thoughtSignature): there is nothing to choose
  reasoningResend: 'never',
  // Google Search grounding (added by the adapter when ChatRequest.webSearch is set)
  nativeWebSearch: {
    supports: (id) => geminiSearches(id),
    get note() {
      return tp('gemini.searchNote');
    }
  },
  copy: {
    get destinationNote() {
      return tp('gemini.destinationNote');
    }
  },
  params: GEMINI_PARAMS,
  mapModel(raw, providerId) {
    const m = fieldsOf(raw);
    const id = (stringOf(m.name) ?? stringOf(m.id) ?? '').replace(/^models\//, '');
    if (!id || !/gemini|gemma/.test(id) || GEMINI_SKIP.test(id)) return null;
    if (Array.isArray(m.supportedGenerationMethods) && !stringsOf(m.supportedGenerationMethods).includes('generateContent')) return null;
    const imageOutput = geminiImageOut(id);
    const thinking = geminiLevels(id);
    return model(providerId, id, stringOf(m.displayName) ?? stringOf(m.display_name) ?? id, {
      description: stringOf(m.description),
      contextLength: numberOf(m.inputTokenLimit),
      maxOutputTokens: numberOf(m.outputTokenLimit),
      capabilities: {
        tools: !id.startsWith('gemma') && !imageOutput,
        vision: true,
        reasoning: m.thinking === true || /2\.5|thinking|[3-9]\./.test(id),
        reasoningEffort: thinking?.levels,
        defaultEffort: thinking?.default,
        webSearch: geminiSearches(id),
        imageOutput
      }
    });
  }
});

// ---- OpenAI (Responses API: lib/providers/openai-responses.ts; images go through the images feature with the same key) ----
/** Models that take no images (every model since GPT-4o takes them) */
const OPENAI_TEXT_ONLY = /^gpt-3\.5|^gpt-4(-\d{4})?$|^o1-mini|^o3-mini/;
const OPENAI_SKIP = /image|audio|realtime|tts|transcribe|embedding|moderation|search|instruct|dall-e|whisper|babbage|davinci|computer-use|deep-research/;
/** Models that take the web_search tool (the web search guide: GPT-4o and 4.1 but 4.1-nano, GPT-5 and later, o3 and later) */
const openaiSearches = (id: string) => /^gpt-(4o|4\.1|[5-9]|\d{2})|^o[3-9]/.test(id) && !id.startsWith('gpt-4.1-nano');
export const openaiPreset = definePreset(builtin('openai'), {
  pdfInput: true,
  keyUrl: 'https://platform.openai.com/api-keys',
  creditUrl: 'https://platform.openai.com/settings/organization/billing',
  // Not yet tried with a real key
  defaultModels: ['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-sol'],
  // A reasoning model reads its earlier reasoning (encrypted items sent back), and it keeps the start the cache holds
  earlierReasoning: (id) => (openaiEfforts(id) ? 'helps' : undefined),
  // OpenAI's web_search tool (added by the adapter when ChatRequest.webSearch is set)
  nativeWebSearch: {
    supports: (id) => openaiSearches(id),
    get note() {
      return tp('openai.searchNote');
    }
  },
  copy: {
    get destinationNote() {
      return tp('openai.destinationNote');
    }
  },
  // Flex is billed at Batch API rates, half the standard price; no model from GPT-6.2 on has it
  ...flexTier(0.5, (id) => !/^gpt-(6\.([2-9]|\d{2})|([7-9]|\d{2}))/.test(id)),
  params: { ...RESPONSES_PARAMS, ...FLEX_PARAMS },
  mapModel(raw, providerId) {
    const m = fieldsOf(raw);
    const id = stringOf(m.id) ?? '';
    if (!/^(gpt-|o\d|chatgpt-)/.test(id) || OPENAI_SKIP.test(id)) return null;
    const efforts = openaiEfforts(id);
    const shutdown = stringOf(m.shutdown_date);
    return model(providerId, id, id, {
      releasedAt: timeOf(m.created),
      capabilities: { tools: true, vision: !OPENAI_TEXT_ONLY.test(id), reasoning: !!efforts, reasoningEffort: efforts?.levels, defaultEffort: efforts?.default, webSearch: openaiSearches(id) },
      deprecated: shutdown !== undefined ? { date: shutdown } : undefined
    });
  }
});

// ---- DeepSeek ----
export const deepseekPreset = definePreset(builtin('deepseek'), {
  keyUrl: 'https://platform.deepseek.com/api_keys',
  creditUrl: 'https://platform.deepseek.com/top_up',
  defaultModels: ['deepseek-flash', 'deepseek-v4-pro'],
  // Accounts topped up in CNY have no USD entry
  balanceApi: {
    path: 'user/balance',
    read: (j) =>
      numberOf(
        listOf(fieldsOf(j).balance_infos)
          .map(fieldsOf)
          .find((b) => b.currency === 'USD')?.total_balance
      )
  },
  // With tools, every earlier answer's reasoning must come back, or the API refuses the request (400); without tools
  // it is ignored (api-docs.deepseek.com/guides/thinking_mode)
  reasoningResend: 'always',
  earlierReasoning: () => 'required',
  copy: {
    get destinationNote() {
      return tp('deepseek.destinationNote');
    }
  },
  transformRequest: asMaxTokens,
  params: {
    ...CHAT_COMPLETIONS_PARAMS,
    ...MAX_TOKENS_PARAMS,
    reasoning_effort: { offered: "the levels the model list gives (effort.supported_levels), after 'none', which turns thinking off (every model, as the docs say)" },
    temperature: { offered: 'Settings → Chat; it has no effect while the model thinks, which it does unless told not to' },
    thinking: { out: "reasoning_effort 'none' turns thinking off as thinking.type disabled does" },
    frequency_penalty: { out: 'no longer supported: it has no effect' },
    presence_penalty: { out: 'no longer supported: it has no effect' }
  },
  mapModel(raw, providerId) {
    const m = fieldsOf(raw);
    const id = stringOf(m.id);
    if (!id) return null;
    // The list leaves out 'none', which every model takes; it thinks unless told otherwise, at the default level given
    const effort = fieldsOf(m.effort);
    const levels = listOf(effort.supported_levels).map(String);
    const defaultLevel = stringOf(effort.default_level);
    return model(providerId, id, stringOf(m.name) ?? id, {
      contextLength: numberOf(m.context_window),
      maxOutputTokens: numberOf(m.max_output_tokens),
      capabilities: {
        tools: true,
        vision: stringsOf(m.input_modalities).includes('image'),
        reasoning: m.effort ? true : id.includes('reasoner'),
        reasoningEffort: levels.length ? ['none', ...levels.filter((l) => l !== 'none')] : undefined,
        defaultEffort: levels.length ? defaultLevel : undefined
      }
    });
  }
});

// ---- Groq ----
const GROQ_SKIP = /whisper|tts|guard|playai|orpheus|distil|compound/;
/**
 * Levels and default of the models Groq's reasoning docs list (read 2026-12-09; its model list says nothing of
 * reasoning): 'none' turns Qwen's thinking off, and is its default (no reasoning unless asked)
 */
const GROQ_EFFORTS: [RegExp, string[], string][] = [
  [/^openai\/gpt-oss-(20b|120b)$/, ['low', 'medium', 'high'], 'medium'],
  [/^qwen\/qwen3\.8-27b$/, ['none', 'low', 'medium', 'high'], 'none'],
  [/^meta-models\/muse-spark-open$/, ['low', 'medium', 'high', 'xhigh'], 'xhigh']
];
/** Models with Groq's built-in browser search (gpt-oss) */
const groqSearches = (id: string) => /^openai\/gpt-oss-(20b|120b)$/.test(id);

/**
 * Sources out of Groq's executed_tools (browser_search). Groq documents executed_tools on the message;
 * deltas are read the same way. Results without a URL are skipped.
 */
export function groqExtras(chunk: unknown, seen: Set<string>): ProviderEvent[] {
  const out: ProviderEvent[] = [];
  for (const search of parseGroqSearches(chunk)) {
    if (!seen.has(search.id)) {
      seen.add(search.id);
      out.push({ type: 'server-tool', id: search.id, name: 'web_search', query: search.query, state: 'done', resultCount: search.resultCount || undefined });
    }
    for (const source of search.sources) {
      if (seen.has(source.url)) continue;
      seen.add(source.url);
      out.push({ type: 'source', ...source });
    }
  }
  return out;
}

/** A search Groq ran: its results, those with a URL as sources */
interface GroqSearch {
  id: string;
  query?: string;
  resultCount: number;
  sources: { url: string; title?: string }[];
}

function parseGroqSearches(chunk: unknown): GroqSearch[] {
  const choice = fieldsOf(listOf(fieldsOf(chunk).choices)[0]);
  return [choice.delta, choice.message].flatMap((src) =>
    listOf(fieldsOf(src).executed_tools).flatMap((t, i): GroqSearch[] => {
      const tool = fieldsOf(t);
      const results = listOf(fieldsOf(tool.search_results).results).map(fieldsOf);
      if (tool.type !== 'browser_search' && !/search/.test(stringOf(tool.name) ?? '') && !results.length) return [];
      return [
        {
          id: `groq-search-${numberOf(tool.index) ?? i}`,
          query: queryOf(tool.arguments),
          resultCount: results.length,
          sources: results.flatMap((r) => (typeof r.url === 'string' ? [{ url: r.url, title: stringOf(r.title) }] : []))
        }
      ];
    })
  );
}

/** The query out of a search call's JSON arguments */
function queryOf(args: unknown): string | undefined {
  try {
    const parsed: unknown = JSON.parse(stringOf(args) ?? '{}');
    return stringOf(fieldsOf(parsed).query);
  } catch {
    return undefined;
  }
}
export const groqPreset = definePreset(builtin('groq'), {
  keyUrl: 'https://console.groq.com/keys',
  creditUrl: 'https://console.groq.com/settings/billing',
  get freeTier() {
    return tp('groq.freeTier');
  },
  defaultModels: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'],
  reasoningResend: 'never',
  params: { ...CHAT_COMPLETIONS_PARAMS, reasoning_effort: { offered: "the levels of Groq's reasoning docs, by model (its model list gives none)" } },
  // Groq's browser search on the gpt-oss models
  nativeWebSearch: {
    supports: (id) => groqSearches(id),
    get note() {
      return tp('groq.searchNote');
    }
  },
  transformRequest(body, req) {
    if (!req.webSearch || !groqSearches(req.model)) return body;
    return { ...body, tools: [...(body.tools ?? []), { type: 'browser_search' }] };
  },
  parseExtra: groqExtras,
  mapModel(raw, providerId) {
    const m = fieldsOf(raw);
    const id = stringOf(m.id);
    if (!id || m.active === false || GROQ_SKIP.test(id)) return null;
    const efforts = GROQ_EFFORTS.find(([match]) => match.test(id));
    return model(providerId, id, id, {
      releasedAt: timeOf(m.created),
      contextLength: numberOf(m.context_window),
      maxOutputTokens: numberOf(m.max_completion_tokens),
      capabilities: {
        tools: true,
        reasoning: !!efforts || /gpt-oss|qwen3|deepseek-r1|qwq/.test(id),
        reasoningEffort: efforts?.[1],
        defaultEffort: efforts?.[2],
        webSearch: groqSearches(id)
      }
    });
  }
});

// ---- OpenAI-compatible providers added at build time (VITE_CUSTOM_PROVIDERS) ----
export function customPreset(e: Endpoint): ProviderPreset {
  const host = new URL(e.baseUrl).host;
  return definePreset(e, {
    get tagline() {
      return tp('custom.tagline', { host });
    },
    reasoningResend: 'never',
    get corsHint() {
      return tp('custom.corsHint', { host });
    },
    params: CHAT_COMPLETIONS_PARAMS
  });
}
