// Built-in providers other than Venice / OpenRouter and the open-model hosts, and OpenAI-compatible providers added
// at build time.
import type { ModelInfo, ProviderEvent, ProviderPreset } from '../types';
import { CHAT_COMPLETIONS_PARAMS, numberOf } from '../openai-compatible';
import { ANTHROPIC_PARAMS } from '../anthropic';
import { GEMINI_PARAMS } from '../gemini';
import { ENDPOINTS, type Endpoint } from '../endpoints';
import { definePreset, FLEX_PARAMS, flexTier } from './define';
import { t as tp } from './messages';
import { timeOf } from './hosts';

function model(providerId: string, id: string, name: string, extra: Partial<ModelInfo> = {}): ModelInfo {
  return { providerId, id, name, capabilities: {}, privacy: 'unknown', source: 'fetched', ...extra };
}

// ---- Anthropic (native Messages API) ----
export const anthropicPreset = definePreset(ENDPOINTS.anthropic, {
  pdfInput: true,
  keyUrl: 'https://console.anthropic.com/settings/keys',
  creditUrl: 'https://console.anthropic.com/settings/billing',
  defaultModels: ['claude-sonnet-5-5', 'claude-sonnet-5', 'claude-sonnet-4-6'],
  // Claude 4.6 and later read earlier thinking (older models' API drops it, free); a tool step's thinking went with it
  // while the turn ran, so sending it again keeps the start the cache holds
  earlierReasoning: () => 'helps',
  modelsPath: 'models?limit=100',
  params: ANTHROPIC_PARAMS,
  // Anthropic's web search server tool (added by the adapter when ChatRequest.webSearch is set)
  nativeWebSearch: {
    supports: () => true,
    get note() {
      return tp('anthropic.searchNote');
    }
  },
  mapModel(raw, providerId) {
    if (!raw?.id) return null;
    // Each capability is { supported }; a list without them (older API) keeps what every current model has
    const cap = raw.capabilities;
    const has = (c: any) => (cap ? c?.supported === true : true);
    const ends = typeof raw.retires_at === 'string' ? raw.retires_at.slice(0, 10) : undefined;
    // The effort levels the model takes (output_config.effort), as the list names them
    const efforts = cap?.effort?.supported === true ? Object.keys(cap.effort).filter((k) => k !== 'supported' && cap.effort[k]?.supported === true) : [];
    return model(providerId, String(raw.id), String(raw.display_name ?? raw.id), {
      releasedAt: timeOf(raw.created_at),
      contextLength: typeof raw.max_input_tokens === 'number' ? raw.max_input_tokens : undefined,
      maxOutputTokens: typeof raw.max_tokens === 'number' ? raw.max_tokens : undefined,
      capabilities: {
        tools: true,
        vision: has(cap?.image_input),
        reasoning: cap ? cap.thinking?.supported === true : undefined,
        reasoningEffort: efforts.length ? efforts : undefined,
        webSearch: has(cap?.server_tools?.web_search),
        jsonSchema: cap ? has(cap.structured_outputs) : undefined
      },
      deprecated: raw.lifecycle === 'deprecated' || ends ? { date: ends } : undefined
    });
  }
});

// ---- Google Gemini (native generateContent API; lib/providers/gemini.ts) ----
const GEMINI_SKIP = /embedding|tts|imagen|veo|live|native-audio|aqa|learnlm|robotics|computer-use/;
/** Models that output images (the models list has no field for it; their names end in -image) */
const geminiImageOut = (id: string) => /-image(-|$)|nano-banana/.test(id);
/** Google Search together with function calling: Gemini 3 and later (text models) */
const geminiSearches = (id: string) => /^gemini-([3-9]|\d{2})/.test(id) && !geminiImageOut(id);
export const geminiPreset = definePreset(ENDPOINTS.gemini, {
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
  modelsPath: 'models?pageSize=200',
  params: GEMINI_PARAMS,
  mapModel(raw, providerId) {
    const id = String(raw?.name ?? raw?.id ?? '').replace(/^models\//, '');
    if (!id || !/gemini|gemma/.test(id) || GEMINI_SKIP.test(id)) return null;
    const methods: string[] = Array.isArray(raw.supportedGenerationMethods) ? raw.supportedGenerationMethods : ['generateContent'];
    if (!methods.includes('generateContent')) return null;
    const imageOutput = geminiImageOut(id);
    return model(providerId, id, String(raw.displayName ?? raw.display_name ?? id), {
      description: typeof raw.description === 'string' ? raw.description : undefined,
      contextLength: typeof raw.inputTokenLimit === 'number' ? raw.inputTokenLimit : undefined,
      maxOutputTokens: typeof raw.outputTokenLimit === 'number' ? raw.outputTokenLimit : undefined,
      capabilities: {
        tools: !id.startsWith('gemma') && !imageOutput,
        vision: true,
        reasoning: raw.thinking === true || /2\.5|thinking|[3-9]\./.test(id),
        webSearch: geminiSearches(id),
        imageOutput
      }
    });
  }
});

// ---- OpenAI (Chat Completions; images go through the images feature with the same key) ----
/**
 * The effort levels of a model by its name (the model list says nothing of what a model can do): GPT-6 and later as
 * GPT-6's models page lists them ('none' on gpt-6 and gpt-6.1 only), GPT-5 and the o-series the three common ones
 */
function openaiEfforts(id: string): string[] | undefined {
  if (/^gpt-([6-9]|\d{2})/.test(id)) return [...(/^gpt-6(\.1)?-/.test(id) ? ['none'] : []), 'low', 'medium', 'high', 'xhigh', 'max'];
  if (/^o\d|^gpt-5/.test(id)) return ['low', 'medium', 'high'];
  return undefined;
}
/** Models that take no images (every model since GPT-4o takes them) */
const OPENAI_TEXT_ONLY = /^gpt-3\.5|^gpt-4(-\d{4})?$|^o1-mini|^o3-mini/;
const OPENAI_SKIP = /image|audio|realtime|tts|transcribe|embedding|moderation|search|instruct|dall-e|whisper|babbage|davinci|codex|computer-use|deep-research/;
export const openaiPreset = definePreset(ENDPOINTS.openai, {
  pdfInput: true,
  keyUrl: 'https://platform.openai.com/api-keys',
  creditUrl: 'https://platform.openai.com/settings/organization/billing',
  // Not yet tried with a real key: whether gpt-6.2-sol answers on Chat Completions
  defaultModels: ['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-sol'],
  // Chat Completions does not take earlier reasoning back
  reasoningResend: 'never',
  copy: {
    get destinationNote() {
      return tp('openai.destinationNote');
    }
  },
  // Flex is billed at Batch API rates, half the standard price
  ...flexTier(0.5),
  params: {
    ...CHAT_COMPLETIONS_PARAMS,
    ...FLEX_PARAMS,
    max_completion_tokens: { offered: "the chat's answer length (the model list gives no longest)" },
    reasoning_effort: { offered: "the levels of the model's family, by its name: the model list gives none" },
    prompt_cache_key: { auto: "the conversation's id: its requests reach the machine that holds its cache" },
    verbosity: { out: 'not yet offered' },
    web_search_options: { out: 'not yet offered: search on Chat Completions takes the search models, left out of the list' }
  },
  // A conversation's requests go to the machine that holds its cache
  transformRequest: (body, req) => (req.cacheKey ? { ...body, prompt_cache_key: req.cacheKey } : body),
  modelsPath: 'models',
  mapModel(raw, providerId) {
    const id = String(raw?.id ?? '');
    if (!/^(gpt-|o\d|chatgpt-)/.test(id) || OPENAI_SKIP.test(id)) return null;
    const efforts = openaiEfforts(id);
    return model(providerId, id, id, {
      releasedAt: timeOf(raw.created),
      capabilities: { tools: true, vision: !OPENAI_TEXT_ONLY.test(id), reasoning: !!efforts, reasoningEffort: efforts },
      deprecated: typeof raw.shutdown_date === 'string' ? { date: raw.shutdown_date } : undefined
    });
  }
});

// ---- DeepSeek ----
export const deepseekPreset = definePreset(ENDPOINTS.deepseek, {
  keyUrl: 'https://platform.deepseek.com/api_keys',
  creditUrl: 'https://platform.deepseek.com/top_up',
  defaultModels: ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-chat'],
  // Accounts topped up in CNY have no USD entry
  balanceApi: { path: 'user/balance', read: (j) => numberOf((Array.isArray(j?.balance_infos) ? j.balance_infos : []).find((b: any) => b?.currency === 'USD')?.total_balance) },
  // With tools, every earlier answer's reasoning must come back, or the API refuses the request (400); without tools
  // it is ignored (api-docs.deepseek.com/guides/thinking_mode)
  reasoningResend: 'always',
  earlierReasoning: () => 'required',
  copy: {
    get destinationNote() {
      return tp('deepseek.destinationNote');
    }
  },
  modelsPath: 'models',
  params: {
    ...CHAT_COMPLETIONS_PARAMS,
    reasoning_effort: { offered: 'the levels the model list gives (effort.supported_levels)' },
    thinking: { out: 'not yet offered: thinking turned off (thinking.type disabled)' }
  },
  mapModel(raw, providerId) {
    if (!raw?.id) return null;
    const id = String(raw.id);
    const inputs: string[] = Array.isArray(raw.input_modalities) ? raw.input_modalities : [];
    const levels: unknown[] = Array.isArray(raw.effort?.supported_levels) ? raw.effort.supported_levels : [];
    return model(providerId, id, typeof raw.name === 'string' ? raw.name : id, {
      contextLength: numberOf(raw.context_window),
      maxOutputTokens: numberOf(raw.max_output_tokens),
      capabilities: { tools: true, vision: inputs.includes('image'), reasoning: raw.effort ? true : id.includes('reasoner'), reasoningEffort: levels.length ? levels.map(String) : undefined }
    });
  }
});

// ---- Groq ----
const GROQ_SKIP = /whisper|tts|guard|playai|orpheus|distil|compound/;
/** Models with Groq's built-in browser search (gpt-oss) */
const groqSearches = (id: string) => /^openai\/gpt-oss-(20b|120b)$/.test(id);

/**
 * Sources out of Groq's executed_tools (browser_search). Groq documents executed_tools on the message;
 * deltas are read the same way. Results without a URL are skipped.
 */
export function groqExtras(chunk: any, seen: Set<string>): ProviderEvent[] {
  const out: ProviderEvent[] = [];
  const choice = Array.isArray(chunk?.choices) ? chunk.choices[0] : undefined;
  for (const src of [choice?.delta, choice?.message]) {
    for (const [i, tool] of (Array.isArray(src?.executed_tools) ? src.executed_tools : []).entries()) {
      const results: any[] = Array.isArray(tool?.search_results?.results) ? tool.search_results.results : [];
      if (tool?.type !== 'browser_search' && !/search/.test(String(tool?.name ?? '')) && !results.length) continue;
      const id = 'groq-search-' + (tool.index ?? i);
      if (!seen.has(id)) {
        seen.add(id);
        let query: string | undefined;
        try {
          query = JSON.parse(String(tool.arguments ?? '{}'))?.query;
        } catch {}
        out.push({ type: 'server-tool', id, name: 'web_search', query: typeof query === 'string' ? query : undefined, state: 'done', resultCount: results.length || undefined });
      }
      for (const r of results) {
        if (typeof r?.url !== 'string' || seen.has(r.url)) continue;
        seen.add(r.url);
        out.push({ type: 'source', url: r.url, title: typeof r.title === 'string' ? r.title : undefined });
      }
    }
  }
  return out;
}
export const groqPreset = definePreset(ENDPOINTS.groq, {
  keyUrl: 'https://console.groq.com/keys',
  creditUrl: 'https://console.groq.com/settings/billing',
  get freeTier() {
    return tp('groq.freeTier');
  },
  defaultModels: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.3-70b-versatile'],
  reasoningResend: 'never',
  modelsPath: 'models',
  params: CHAT_COMPLETIONS_PARAMS,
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
    if (!raw?.id || raw.active === false) return null;
    const id = String(raw.id);
    if (GROQ_SKIP.test(id)) return null;
    return model(providerId, id, id, {
      releasedAt: timeOf(raw.created),
      contextLength: typeof raw.context_window === 'number' ? raw.context_window : undefined,
      maxOutputTokens: typeof raw.max_completion_tokens === 'number' ? raw.max_completion_tokens : undefined,
      capabilities: { tools: true, reasoning: /gpt-oss|qwen3|deepseek-r1|qwq/.test(id), webSearch: groqSearches(id) }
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
    get keyGuide() {
      return e.keyOptional ? tp('custom.keyGuideOptional') : tp('custom.keyGuide', { name: e.label });
    },
    get corsHint() {
      return tp('custom.corsHint', { host });
    },
    modelsPath: 'models',
    params: CHAT_COMPLETIONS_PARAMS
  });
}
