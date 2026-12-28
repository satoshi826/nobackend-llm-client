// OpenAI-compatible hosts of open models: NanoGPT, DeepInfra, Cerebras, Novita, Chutes, Together.
// All take a Bearer key, stream SSE with usage at the end, and allow requests from a browser (checked 2026-11-26).
// Their model lists carry prices, context and capabilities; each has its own shape, read here.
// Reasoning comes as `reasoning` / `reasoning_content` or inline <think> (all handled by the adapter); it is never sent back.
import type { ModelInfo, ProviderPreset } from '../types';
import { CHAT_COMPLETIONS_PARAMS } from '../apis';
import { fieldsOf, isRecord, listOf, numberOf, stringsOf } from '../../parse';
import { asMaxTokens, builtin, definePreset, FLEX_PARAMS, flexTier, MAX_TOKENS_PARAMS, ownText } from './define';

const str = (x: unknown): string | undefined => (typeof x === 'string' && x ? x : undefined);

/** A date from a model list (unix seconds, or an ISO 8601 string) in ms; undefined when missing, 0 or unreadable */
export function timeOf(x: unknown): number | undefined {
  const ms = typeof x === 'number' ? x * 1000 : typeof x === 'string' ? Date.parse(x) : NaN;
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

function model(providerId: string, id: string, name: string | undefined, extra: Partial<ModelInfo>): ModelInfo {
  return { providerId, id, name: name ?? id, capabilities: {}, privacy: 'unknown', source: 'fetched', ...extra };
}

function pricing(input: number | undefined, output: number | undefined, cached?: number): ModelInfo['pricing'] {
  if (input === undefined && output === undefined) return undefined;
  return { inputPerMTok: input, outputPerMTok: output, ...(cached !== undefined ? { cachedInputPerMTok: cached } : {}), currency: 'USD' };
}

/** A model's levels and default from a table of the provider's docs, by its id (for lists that say nothing of them) */
function effortsOf(table: [RegExp, string[], string?][], id: string): Pick<ModelInfo['capabilities'], 'reasoningEffort' | 'defaultEffort'> {
  const row = table.find(([match]) => match.test(id));
  return row ? { reasoningEffort: row[1], ...(row[2] ? { defaultEffort: row[2] } : {}) } : {};
}

/** The shared parts of these presets: OpenAI-compatible, reasoning never sent back. params: what differs from Chat Completions' */
function host(
  id: string,
  o: Pick<ProviderPreset, 'mapModel' | 'modelsPath' | 'balanceApi' | 'keyUrl' | 'creditUrl' | 'defaultModels' | 'transformRequest'> & {
    hasPrivateModels?: boolean;
    /** Its cheaper flex tier, as the part of the list price it costs */
    flexPriceFactor?: number;
    params?: ProviderPreset['params'];
  }
): ProviderPreset {
  return definePreset(builtin(id), {
    reasoningResend: 'never',
    params: { ...CHAT_COMPLETIONS_PARAMS, ...(o.flexPriceFactor !== undefined ? FLEX_PARAMS : {}), ...o.params },
    modelsPath: o.modelsPath,
    mapModel: o.mapModel,
    keyUrl: o.keyUrl,
    creditUrl: o.creditUrl,
    defaultModels: o.defaultModels,
    ...(o.transformRequest ? { transformRequest: o.transformRequest } : {}),
    ...(o.hasPrivateModels
      ? {
          copy: {
            get private() {
              return ownText(id, 'private');
            }
          }
        }
      : {}),
    ...(o.balanceApi ? { balanceApi: o.balanceApi } : {}),
    ...(o.flexPriceFactor !== undefined ? flexTier(o.flexPriceFactor) : {})
  });
}

// ---- NanoGPT: many models behind one key; per-key spend limits; zero-data-retention routes on some models ----
export const nanogptPreset = host('nanogpt', {
  keyUrl: 'https://nano-gpt.com/api',
  defaultModels: ['deepseek/deepseek-v4.1-flash-1017', 'deepseek/deepseek-v4.1-flash', 'openai/gpt-oss-120b'],
  modelsPath: 'models?detailed=true',
  hasPrivateModels: true,
  params: {
    reasoning_effort: { offered: 'the levels the model list gives (reasoning_efforts)' },
    'provider.zdr': { out: 'not yet offered: only routes that keep no data' },
    prompt_caching: { out: "not yet offered: Claude's cache marks, which a subscription does not cover" },
    web_search: { out: 'not yet offered' },
    service_tier: { out: 'not yet offered' }
  },
  balanceApi: { path: '../check-balance', method: 'POST', read: (j) => numberOf(fieldsOf(j).usd_balance) },
  mapModel(raw, providerId) {
    const m = fieldsOf(raw);
    const id = str(m.id);
    const outputs = fieldsOf(m.architecture).output_modalities;
    if (!id || m.available === false || (Array.isArray(outputs) && !stringsOf(outputs).includes('text'))) return null;
    const c = fieldsOf(m.capabilities);
    // zero_data_retention is "unknown" on every model; whether data is kept is told per route it relays to
    const privacy = fieldsOf(m.privacy);
    const routes = listOf(privacy.providers);
    const zdr = privacy.zero_data_retention === true || (routes.length > 0 && routes.every((r) => fieldsOf(r).zdr_policy_eligible === true));
    const p = fieldsOf(m.pricing);
    const cachePer1k = numberOf(p.cacheReadInputPer1kTokens);
    const efforts = listOf(m.reasoning_efforts).map(String);
    return model(providerId, id, str(m.name), {
      description: str(m.description),
      releasedAt: timeOf(m.created),
      contextLength: numberOf(m.context_length),
      maxOutputTokens: numberOf(m.max_output_tokens),
      capabilities: { tools: !!c.tool_calling, vision: !!c.vision, reasoning: !!c.reasoning, reasoningEffort: efforts.length ? efforts : undefined },
      pricing: pricing(numberOf(p.prompt), numberOf(p.completion), cachePer1k === undefined ? undefined : cachePer1k * 1000),
      privacy: zdr ? 'private' : 'unknown'
    });
  }
});

// ---- DeepInfra: open models; per-key monthly spend limits; prompts kept in memory only ----
export const deepinfraPreset = host('deepinfra', {
  keyUrl: 'https://deepinfra.com/dash/keys',
  creditUrl: 'https://deepinfra.com/dash/billing',
  defaultModels: ['deepseek-ai/DeepSeek-V4.1-Flash-1017', 'deepseek-ai/DeepSeek-V4.1-Flash', 'openai/gpt-oss-120b'],
  // Flex is billed at 0.8 of the standard price, on the models that offer it
  flexPriceFactor: 0.8,
  transformRequest: asMaxTokens,
  params: {
    ...MAX_TOKENS_PARAMS,
    reasoning_effort: {
      offered: "the models the list tags reasoning_effort (a tag the docs do not explain), with the reasoning guide's levels and default (high); 'none' turns thinking off, but on gpt-oss, which always thinks"
    },
    'reasoning.enabled': { out: "reasoning_effort 'none' does the same" },
    prompt_cache_key: { out: 'not yet offered' },
    chat_template_kwargs: { out: "a model's own template options; reasoning_effort turns thinking off" }
  },
  mapModel(raw, providerId) {
    const id = str(fieldsOf(raw).id);
    const m = fieldsOf(fieldsOf(raw).metadata);
    const tags = stringsOf(m.tags);
    if (!id || !tags.includes('chat')) return null;
    const p = fieldsOf(m.pricing);
    // Its `created` is always 0
    return model(providerId, id, undefined, {
      description: str(m.description),
      contextLength: numberOf(m.context_length),
      maxOutputTokens: numberOf(m.max_tokens),
      capabilities: {
        tools: true,
        vision: tags.includes('vision') || tags.includes('vlm'),
        reasoning: tags.includes('reasoning'),
        ...(tags.includes('reasoning_effort') ? { reasoningEffort: [...(/gpt-oss/.test(id) ? [] : ['none']), 'low', 'medium', 'high'], defaultEffort: 'high' } : {})
      },
      pricing: pricing(numberOf(p.input_tokens), numberOf(p.output_tokens), numberOf(p.cache_read_tokens))
    });
  }
});

// ---- Cerebras: very fast inference; its public model list sits outside /v1 ----
/** Levels and defaults of the chat API's reasoning_effort table (read 2026-12-28); the list says only that a model reasons */
const CEREBRAS_EFFORTS: [RegExp, string[], string][] = [
  [/^gpt-oss-120b$/, ['low', 'medium', 'high'], 'medium'],
  [/^qwen-3\.8-27b$/, ['none', 'low', 'medium', 'high'], 'high'],
  [/^gemma-4-31b$/, ['none', 'low', 'medium', 'high'], 'none'],
  [/^kimi-k3$/, ['low', 'high', 'max'], 'max'],
  [/^kimi-k3\.1-pro$/, ['low', 'medium', 'high', 'max'], 'max'],
  [/^zai-glm-5\.3-flash$/, ['low', 'high', 'max'], 'max'],
  [/^inkling-2-small$/, ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], 'high']
];
export const cerebrasPreset = host('cerebras', {
  // The console; keys are under API Keys in its menu
  keyUrl: 'https://cloud.cerebras.ai',
  creditUrl: 'https://cloud.cerebras.ai',
  defaultModels: ['gpt-oss-120b'],
  modelsPath: '../public/v1/models',
  params: {
    reasoning_effort: { offered: "the levels of the chat API's table, by model (the model list gives none)" },
    clear_thinking: { out: 'reasoning is never sent back to these models' }
  },
  mapModel(raw, providerId) {
    const m = fieldsOf(raw);
    const id = str(m.id);
    if (!id) return null;
    const c = fieldsOf(m.capabilities);
    const limits = fieldsOf(m.limits);
    const p = fieldsOf(m.pricing);
    // Prices are per token, as strings
    const perM = (x: unknown) => {
      const n = numberOf(x);
      return n === undefined ? undefined : n * 1_000_000;
    };
    return model(providerId, id, str(m.name), {
      description: str(m.description),
      releasedAt: timeOf(m.created),
      contextLength: numberOf(limits.max_context_length),
      maxOutputTokens: numberOf(limits.max_completion_tokens),
      capabilities: { tools: !!(c.tools ?? c.function_calling), vision: !!c.vision, reasoning: !!c.reasoning, ...effortsOf(CEREBRAS_EFFORTS, id) },
      pricing: pricing(perM(p.prompt), perM(p.completion)),
      deprecated: m.deprecated ? {} : undefined
    });
  }
});

// ---- Novita: open models; per-key budgets; no data kept by default ----
export const novitaPreset = host('novita', {
  keyUrl: 'https://novita.ai/settings/key-management',
  creditUrl: 'https://novita.ai/billing',
  defaultModels: ['deepseek/deepseek-v4.1-flash-1017', 'deepseek/deepseek-v4.1-flash'],
  transformRequest: asMaxTokens,
  params: {
    ...MAX_TOKENS_PARAMS,
    reasoning_effort: { out: "Novita's chat API does not take it" },
    enable_thinking: { out: "not offered: the model list cannot tell the models that turn thinking off (its 'reasoning' feature is on always-on models too)" },
    separate_reasoning: { out: 'not used: reasoning inside the answer (<think>) is told apart by the app' }
  },
  mapModel(raw, providerId) {
    const m = fieldsOf(raw);
    const id = str(m.id);
    if (!id || m.model_type !== 'chat' || (m.status !== undefined && m.status !== 1)) return null;
    const features = stringsOf(m.features);
    const p = fieldsOf(m.pricing);
    const perM = (x: unknown) => numberOf(fieldsOf(x).price_per_m_decimal);
    return model(providerId, id, str(m.display_name) ?? str(m.title), {
      description: str(m.description),
      releasedAt: timeOf(m.created),
      contextLength: numberOf(m.context_size),
      maxOutputTokens: numberOf(m.max_output_tokens),
      capabilities: { tools: features.includes('function-calling'), vision: stringsOf(m.input_modalities).includes('image'), reasoning: features.includes('reasoning') },
      pricing: pricing(perM(p.prompt), perM(p.completion), perM(p.input_cache_read))
    });
  }
});

// ---- Chutes: decentralized inference; some models run in confidential computing (TEE) ----
/** Levels from its guide to GLM-5.3 (read 2026-12-28), which always thinks; no other model's are documented */
const CHUTES_EFFORTS: [RegExp, string[]][] = [[/^zai-org\/GLM-5\.3$/, ['low', 'high', 'max']]];
export const chutesPreset = host('chutes', {
  keyUrl: 'https://chutes.ai/account/access/',
  defaultModels: ['deepseek-ai/DeepSeek-V4.1-Flash-1017'],
  hasPrivateModels: true,
  transformRequest: asMaxTokens,
  params: {
    ...MAX_TOKENS_PARAMS,
    reasoning_effort: { offered: "the levels of its guide to GLM-5.3 (the docs name no other model's, and the model list gives none)" },
    chat_template_kwargs: { out: "turns thinking off on 'compatible models', which neither the docs nor the model list name" }
  },
  mapModel(raw, providerId) {
    const m = fieldsOf(raw);
    const id = str(m.id);
    if (!id || (Array.isArray(m.output_modalities) && !stringsOf(m.output_modalities).includes('text'))) return null;
    const features = stringsOf(m.supported_features);
    // `pricing` may be a time-limited price: then `regular_price` applies from `regular_price_from`
    const now = fieldsOf(m.pricing);
    let p = pricing(numberOf(now.prompt), numberOf(now.completion), numberOf(now.input_cache_read));
    const regular = m.regular_price;
    const regularFrom = timeOf(m.regular_price_from);
    if (isRecord(regular) && regularFrom !== undefined) {
      const usd = (x: unknown) => numberOf(fieldsOf(x).usd);
      if (Date.now() >= regularFrom) p = pricing(usd(regular.input), usd(regular.output), usd(regular.input_cache_read));
      else if (p) p.saleEndsAt = regularFrom;
    }
    return model(providerId, id, undefined, {
      releasedAt: timeOf(m.created),
      contextLength: numberOf(m.context_length) ?? numberOf(m.max_model_len),
      maxOutputTokens: numberOf(m.max_output_length),
      capabilities: { tools: features.includes('tools'), vision: stringsOf(m.input_modalities).includes('image'), reasoning: features.includes('reasoning'), ...effortsOf(CHUTES_EFFORTS, id) },
      pricing: p,
      privacy: m.confidential_compute === true ? 'private' : 'unknown'
    });
  }
});

// ---- Together: open models; zero data retention by default; the model list needs a key ----
/**
 * Levels from the reasoning guide (read 2026-12-28; the model list says nothing of reasoning): gpt-oss's three, GLM-5.3's
 * four, and thinking turned off ('none', sent as reasoning.enabled false) on the hybrid models it names
 */
const TOGETHER_EFFORTS: [RegExp, string[], string?][] = [
  [/^openai\/gpt-oss-/, ['low', 'medium', 'high'], 'medium'],
  [/^zai-org\/GLM-5\.3$/, ['low', 'medium', 'high', 'max']],
  [/^(MiniMaxAI\/MiniMax-M3\.1-Flash|zai-org\/GLM-5\.2|moonshotai\/Kimi-K3|Qwen\/Qwen3\.6-Plus|Qwen\/Qwen3\.5-9B)$/, ['none']]
];
// Its list is a plain array (not { data }); `type` tells chat models apart and prices are per 1M tokens
export const togetherPreset = host('together', {
  keyUrl: 'https://api.together.ai/settings/projects/~current/api-keys',
  creditUrl: 'https://api.together.ai/settings/organization/~current/billing',
  defaultModels: ['deepseek-ai/DeepSeek-V4.1-Flash-1017', 'deepseek-ai/DeepSeek-V4.1-Flash'],
  params: {
    ...MAX_TOKENS_PARAMS,
    reasoning_effort: { offered: "the levels of the reasoning guide, by model (the model list gives none); 'none' goes as reasoning.enabled" },
    'reasoning.enabled': { offered: "false for 'none': thinking off, on the hybrid models the reasoning guide names" },
    chat_template_kwargs: { out: 'reasoning.enabled turns thinking off' },
    prompt_cache_key: { out: 'not yet offered' }
  },
  transformRequest(chat) {
    const body = asMaxTokens(chat);
    if (body.reasoning_effort !== 'none') return body;
    const { reasoning_effort: _none, ...rest } = body;
    return { ...rest, reasoning: { enabled: false } };
  },
  mapModel(raw, providerId) {
    const m = fieldsOf(raw);
    const id = str(m.id);
    if (!id || (m.type !== undefined && m.type !== 'chat')) return null;
    const efforts = effortsOf(TOGETHER_EFFORTS, id);
    const p = fieldsOf(m.pricing);
    return model(providerId, id, str(m.display_name), {
      contextLength: numberOf(m.context_length),
      capabilities: { tools: true, ...(efforts.reasoningEffort ? { reasoning: true, ...efforts } : {}) },
      pricing: pricing(numberOf(p.input), numberOf(p.output), numberOf(p.cached_input))
    });
  }
});

export const hostPresets = [nanogptPreset, deepinfraPreset, cerebrasPreset, novitaPreset, chutesPreset, togetherPreset];
