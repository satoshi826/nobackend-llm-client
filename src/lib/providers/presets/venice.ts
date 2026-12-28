import type { ModelInfo, ProviderEvent } from '../types';
import { CHAT_COMPLETIONS_PARAMS } from '../apis';
import type { ChatBody } from '../openai-compatible';
import { builtin, definePreset, openWeightReasoning } from './define';
import { timeOf } from './hosts';
import { t as tp } from './messages';
import { fieldsOf, isRecord, listOf, numberOf, stringOf } from '../../parse';

/** Venice's web citations in a chunk; where they appear varies across the docs, so they are looked for in each place */
function citationsOf(chunk: unknown): { url: string; title?: string; snippet?: string }[] {
  const c = fieldsOf(chunk);
  const delta = fieldsOf(fieldsOf(listOf(c.choices)[0]).delta);
  return [fieldsOf(c.venice_parameters).web_search_citations, c.web_search_citations, fieldsOf(delta.venice_parameters).web_search_citations].flatMap((list) =>
    listOf(list).flatMap((x) => {
      const f = fieldsOf(x);
      const url = stringOf(f.url);
      return url && /^https?:\/\//i.test(url) ? [{ url, title: stringOf(f.title), snippet: stringOf(f.content)?.slice(0, 300) }] : [];
    })
  );
}

// Texts are getters so they follow the current language
export const venicePreset = definePreset(builtin('venice'), {
  keyUrl: 'https://venice.ai/settings/api',
  creditUrl: 'https://venice.ai/settings/api',
  // Also sent in response headers; this reads it before the first message
  balanceApi: { path: 'api_keys/rate_limits', read: (j) => numberOf(fieldsOf(fieldsOf(fieldsOf(j).data).balances).USD) },
  earlierReasoning: openWeightReasoning,
  // Venice's own web search (venice_parameters.enable_web_search, set in requestOptions)
  nativeWebSearch: {
    supports: (_id, m) => m?.capabilities.webSearch !== false,
    get note() {
      return tp('venice.searchNote');
    }
  },
  settings: [
    {
      key: 'includeSystemPrompt',
      get label() {
        return tp('venice.systemPrompt');
      },
      get desc() {
        return tp('venice.systemPromptDesc');
      },
      default: false
    }
  ],
  requestOptions: ({ purpose, webSearch, settings }) =>
    purpose === 'summary'
      ? { include_venice_system_prompt: false, strip_thinking_response: true }
      : { include_venice_system_prompt: !!settings.includeSystemPrompt, ...(webSearch !== 'off' ? { enable_web_search: webSearch } : {}) },
  copy: {
    get private() {
      return tp('venice.private');
    },
    get relayed() {
      return tp('venice.relayed');
    },
    get relayedNote() {
      return tp('venice.relayedNote');
    },
    get extraDestinations(): [string, string][] {
      return [
        [tp('venice.searchProviders'), tp('venice.searchProvidersWhat')],
        [tp('venice.thirdParties'), tp('venice.thirdPartiesWhat')],
        ['private-share.venice.ai', tp('venice.videoShareWhat')]
      ];
    }
  },
  modelsPath: 'models?type=text',
  params: {
    ...CHAT_COMPLETIONS_PARAMS,
    reasoning_effort: { offered: "the levels the model list gives (reasoningEffortOptions, where 'none' turns thinking off) and its default" },
    prompt_cache_key: { auto: "the conversation's id: its requests reach the cache that holds it" },
    'venice_parameters.include_venice_system_prompt': { offered: "the connection's setting (off for side jobs)" },
    'venice_parameters.enable_web_search': { offered: 'web search, on the models the list says can' },
    'venice_parameters.enable_web_citations': { auto: 'with web search: its sources' },
    'venice_parameters.include_search_results_in_stream': { auto: 'with web search: its sources' },
    'venice_parameters.strip_thinking_response': { auto: 'side jobs read only the answer' },
    'venice_parameters.disable_thinking': { out: "reasoning_effort 'none' turns thinking off where the list offers it; which other models take this, neither the list nor the docs say" },
    'reasoning.enabled': { out: "false turns thinking off as reasoning_effort 'none' does where the list offers it; the list does not say which other models take it" },
    'venice_parameters.web_search_provider': { out: 'not yet offered: the default (exa) or brave' },
    'venice_parameters.enable_web_scraping': { out: "pages are read with the app's fetch_url" },
    'venice_parameters.enable_x_search': { out: 'not yet offered: the search of xAI, on the models the list says have it' },
    'venice_parameters.character_slug': { out: 'not yet offered' },
    'venice_parameters.enable_e2ee': { out: 'not yet offered: the request would have to be encrypted first' },
    prompt_cache_retention: { out: 'not yet offered: 24 hours instead of the default' },
    verbosity: { out: 'not yet offered' }
  },
  get corsHint() {
    return tp('cors.venice');
  },

  mapModel(raw: unknown, providerId: string): ModelInfo | null {
    const m = fieldsOf(raw);
    const id = stringOf(m.id);
    if (!id) return null;
    const spec = fieldsOf(m.model_spec);
    const cap = fieldsOf(spec.capabilities);
    const efforts = !!cap.supportsReasoningEffort;
    const usd = (x: unknown) => numberOf(fieldsOf(x).usd);
    const deprecation = spec.deprecation;
    return {
      providerId,
      id,
      name: stringOf(spec.name) ?? id,
      description: stringOf(spec.description),
      releasedAt: timeOf(m.created),
      contextLength: numberOf(spec.availableContextTokens) ?? numberOf(m.context_length),
      maxOutputTokens: numberOf(spec.maxCompletionTokens),
      capabilities: {
        vision: !!cap.supportsVision,
        tools: !!cap.supportsFunctionCalling,
        reasoning: !!cap.supportsReasoning,
        reasoningEffort: efforts && Array.isArray(cap.reasoningEffortOptions) ? listOf(cap.reasoningEffortOptions).map(String) : undefined,
        defaultEffort: efforts ? stringOf(cap.defaultReasoningEffort) : undefined,
        webSearch: !!cap.supportsWebSearch,
        jsonSchema: !!cap.supportsResponseSchema
      },
      pricing: isRecord(spec.pricing)
        ? { inputPerMTok: usd(spec.pricing.input), outputPerMTok: usd(spec.pricing.output), cachedInputPerMTok: usd(spec.pricing.cache_input), currency: 'USD' }
        : undefined,
      privacy: spec.privacy === 'private' ? 'private' : spec.privacy === 'anonymized' ? 'anonymized' : 'unknown',
      tags: listOf(spec.traits).map(String),
      offline: !!spec.offline,
      deprecated: isRecord(deprecation) ? { date: stringOf(deprecation.date), replacementId: stringOf(deprecation.replacementModelId) } : undefined,
      source: 'fetched'
    };
  },

  transformRequest(body, req) {
    // Venice's default system prompt is not added unless the setting asks for it (requestOptions)
    const vp: Record<string, unknown> = { include_venice_system_prompt: false, ...req.providerOptions?.venice };
    if (vp.enable_web_search && vp.enable_web_search !== 'off') {
      vp.enable_web_citations = vp.enable_web_citations ?? true;
      vp.include_search_results_in_stream = vp.include_search_results_in_stream ?? true;
    }
    const out: ChatBody = { ...body, venice_parameters: vp };
    // Route requests of the same conversation to the same cache so the resent history is cheaper and faster
    if (req.cacheKey) out.prompt_cache_key = req.cacheKey;
    return out;
  },

  parseExtra(chunk: unknown, seen: Set<string>): ProviderEvent[] {
    const out: ProviderEvent[] = [];
    for (const c of citationsOf(chunk)) {
      if (seen.has(c.url)) continue;
      seen.add(c.url);
      out.push({ type: 'source', ...c });
    }
    return out;
  },

  readHeaders(headers: Headers): ProviderEvent[] {
    const usd = parseFloat(headers.get('x-venice-balance-usd') ?? '');
    const diem = parseFloat(headers.get('x-venice-balance-diem') ?? '');
    if (!Number.isFinite(usd) && !Number.isFinite(diem)) return [];
    return [{ type: 'account', balanceUsd: Number.isFinite(usd) ? usd : undefined, balanceDiem: Number.isFinite(diem) ? diem : undefined }];
  }
});
