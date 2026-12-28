import type { ModelInfo, ParamList, ProviderEvent } from '../types';
import { CHAT_COMPLETIONS_PARAMS } from '../apis';
import type { ChatBody } from '../openai-compatible';
import { builtin, definePreset, openWeightReasoning } from './define';
import { timeOf } from './hosts';
import { t as tp } from './messages';
import { fieldsOf, isRecord, listOf, numberOf, stringOf, stringsOf } from '../../parse';

/** Search results per search (OpenRouter bills per search request) */
const MAX_RESULTS = 5;
/** Quantizations of 6 bits or more, and providers that do not say (the noLowBits setting) */
const ENOUGH_BITS = ['fp6', 'int8', 'fp8', 'fp16', 'bf16', 'fp32', 'unknown'];

/**
 * The connection's choices of where a request may go (OpenRouter's provider object), for chat, image and video
 * requests alike: never to endpoints that store or train on prompts, only to those that keep no data when the
 * connection says so (videos too: no video endpoint does, so OpenRouter refuses them rather than the setting being
 * dropped), and the routing settings where that API takes them (quantization is a choice of text models' endpoints;
 * video endpoints cannot be sorted)
 */
export function openrouterRouting(settings: Record<string, boolean>, kind: 'chat' | 'image' | 'video'): Record<string, unknown> {
  return {
    data_collection: 'deny',
    ...(settings.zdr ? { zdr: true } : {}),
    ...(kind === 'chat' && settings.noLowBits ? { quantizations: ENOUGH_BITS } : {}),
    ...(kind !== 'video' && settings.cheapest ? { sort: 'price' } : {})
  };
}

/** The routing parameters of every OpenRouter request (provider), and what the app does with each */
export const OPENROUTER_ROUTING_PARAMS: ParamList = {
  'provider.data_collection': { auto: 'deny: no endpoint that stores or trains on prompts' },
  'provider.zdr': { offered: "the connection's setting to use only endpoints that keep no data" }
};

/**
 * Sources, images and search counts out of a chunk (streaming delta or a whole message).
 * OpenRouter documents annotations and images on the message; deltas are read the same way in case they carry them.
 */
export function openrouterExtras(chunk: unknown, seen: Set<string>): ProviderEvent[] {
  const out: ProviderEvent[] = [];
  const { parts, searches } = parseExtras(chunk);
  for (const { citations, images } of parts) {
    for (const c of citations) {
      if (seen.has(c.url)) continue;
      seen.add(c.url);
      if (!seen.has('search')) {
        seen.add('search');
        out.push({ type: 'server-tool', id: 'openrouter-search', name: 'web_search', state: 'done' });
      }
      out.push({ type: 'source', ...c });
    }
    for (const url of images) {
      const key = 'img:' + url.length + url.slice(-64);
      if (seen.has(key)) continue;
      seen.add(key);
      const mime = /^data:(image\/[a-z+.-]+)/.exec(url)?.[1] ?? 'image/png';
      out.push({ type: 'image', data: url, mimeType: mime });
    }
  }
  if (searches !== undefined && searches > 0) out.push({ type: 'usage', usage: { webSearches: searches } });
  return out;
}

/** What OpenRouter adds to a chunk: per part (the delta, the message) its citations and images (data URLs), and its count of searches */
interface Extras {
  parts: { citations: { url: string; title?: string; snippet?: string }[]; images: string[] }[];
  searches?: number;
}

function parseExtras(chunk: unknown): Extras {
  const c = fieldsOf(chunk);
  const choice = fieldsOf(listOf(c.choices)[0]);
  return {
    parts: [choice.delta, choice.message].filter(isRecord).map((src) => ({
      citations: listOf(src.annotations).flatMap((a) => {
        const f = fieldsOf(a);
        const cite = f.type === 'url_citation' ? fieldsOf(f.url_citation) : {};
        return typeof cite.url === 'string' ? [{ url: cite.url, title: stringOf(cite.title), snippet: stringOf(cite.content)?.slice(0, 300) }] : [];
      }),
      images: listOf(src.images).flatMap((img) => {
        const url = fieldsOf(fieldsOf(img).image_url).url;
        return typeof url === 'string' && url.startsWith('data:image/') ? [url] : [];
      })
    })),
    searches: numberOf(fieldsOf(fieldsOf(c.usage).server_tool_use_details).web_search_requests)
  };
}

/** Claude models, which cache only what a request marks (other makers' models cache by themselves) */
const CLAUDE = /^anthropic\/claude-/;

/**
 * Claude's prompt cache marks, as the Anthropic adapter puts them: the top-level mark makes OpenRouter mark the last
 * block, moved forward as the conversation grows; the system prompt is marked too, for an hour, so its cache is still
 * read when what follows it changes (compaction, old results left out) or after a wait for the user
 */
function markForCache(body: ChatBody): ChatBody {
  const [first, ...rest] = body.messages;
  const messages =
    first?.role === 'system' && typeof first.content === 'string'
      ? [{ ...first, content: [{ type: 'text' as const, text: first.content, cache_control: { type: 'ephemeral' as const, ttl: '1h' as const } }] }, ...rest]
      : body.messages;
  return { ...body, messages, cache_control: { type: 'ephemeral' } };
}

/** The levels of OpenRouter's reasoning.effort, which a model whose supported_efforts is null takes all of */
const EVERY_EFFORT = ['max', 'xhigh', 'high', 'medium', 'low', 'minimal'];

/**
 * The levels a model takes, from its reasoning object: its supported_efforts (left out: no level to choose), with 'none'
 * where reasoning is not mandatory and taken out where it is; a list without the object (older) gets the usual three
 */
function reasoningLevels(r: unknown, params: string[]): string[] | undefined {
  if (!params.includes('reasoning')) return undefined;
  if (!isRecord(r)) return ['low', 'medium', 'high'];
  const listed = (r.supported_efforts === null ? EVERY_EFFORT : listOf(r.supported_efforts))
    .map(String)
    .filter((e) => e !== 'none');
  const levels = r.mandatory === true ? listed : ['none', ...listed];
  return levels.length ? levels : undefined;
}

/** Per-token price string → USD per million tokens */
function perMTok(v: unknown): number | undefined {
  const n = typeof v === 'string' ? parseFloat(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) && n >= 0 ? n * 1_000_000 : undefined;
}

export const openrouterPreset = definePreset(builtin('openrouter'), {
  pdfInput: true,
  keyUrl: 'https://openrouter.ai/keys',
  creditUrl: 'https://openrouter.ai/credits',
  defaultModels: ['deepseek/deepseek-v4.1-flash-1017', 'deepseek/deepseek-v4.1-flash', 'openai/gpt-6-luna'],
  // The account's credits need a management key; a normal key sees only its own limit (none when unlimited)
  balanceApi: { path: 'key', scope: 'key', read: (j) => numberOf(fieldsOf(fieldsOf(j).data).limit_remaining) },
  // Texts are getters so they follow the current language
  copy: {
    get pickerNote() {
      return tp('openrouter.pickerNote');
    },
    get destinationNote() {
      return tp('openrouter.destinationNote');
    }
  },
  // All output kinds, so models that also output images are listed (image-only models are skipped in mapModel)
  modelsPath: 'models?output_modalities=all',
  get corsHint() {
    return tp('cors.direct', { name: 'OpenRouter', host: 'openrouter.ai' });
  },
  // OpenRouter's web search server tool (openrouter:web_search); the model decides when to search
  nativeWebSearch: {
    supports: (_id, m) => !!m?.capabilities.tools,
    get note() {
      return tp('openrouter.searchNote');
    }
  },
  parseExtra: openrouterExtras,
  earlierReasoning: openWeightReasoning,
  params: {
    ...CHAT_COMPLETIONS_PARAMS,
    ...OPENROUTER_ROUTING_PARAMS,
    'provider.quantizations': { offered: "the connection's setting to leave out low-bit endpoints" },
    'provider.sort': { offered: "the connection's setting to take the cheapest endpoint" },
    reasoning_effort: { out: 'sent as reasoning.effort' },
    'reasoning.effort': { offered: "the levels the model list gives (reasoning.supported_efforts), and 'none' where it says reasoning is not mandatory" },
    'reasoning.enabled': { out: "effort 'none' turns reasoning off, as the docs say to" },
    'reasoning.max_tokens': { out: 'a budget instead of a level, on the few models the list says take one (supports_max_tokens): their levels are offered' },
    'reasoning.exclude': { out: 'the reasoning is shown' },
    'reasoning.mode': { out: 'not yet offered: pro, on GPT-5.6 and newer' },
    'reasoning.context': { out: 'its default (auto): what the model does by itself' },
    usage: { auto: 'include: the cost of each answer' },
    session_id: { auto: "the conversation's id: its requests reach the endpoint that holds its cache" },
    cache_control: { auto: 'Claude models: the prompt cache, marked as the Anthropic adapter marks it' },
    prompt_cache_options: { out: 'the default (implicit caching) serves the start a request shares with the one before' },
    modalities: { auto: 'image and text for the models the list says make images' },
    image_config: { out: 'not yet offered: the size of an image made in a chat' },
    service_tier: { out: 'not yet offered: flex, whose price the model list does not give' },
    verbosity: { out: 'not yet offered' }
  },

  mapModel(raw: unknown, providerId: string): ModelInfo | null {
    const m = fieldsOf(raw);
    const id = stringOf(m.id);
    if (!id) return null;
    const params = stringsOf(m.supported_parameters);
    const arch = fieldsOf(m.architecture);
    const inputs = stringsOf(arch.input_modalities);
    const outputs = Array.isArray(arch.output_modalities) ? stringsOf(arch.output_modalities) : ['text'];
    if (!outputs.includes('text')) return null; // exclude image-generation-only models etc.
    const levels = reasoningLevels(m.reasoning, params);
    const reasoning = fieldsOf(m.reasoning);
    const top = fieldsOf(m.top_provider);
    const pricing = fieldsOf(m.pricing);
    const expires = stringOf(m.expiration_date);
    return {
      providerId,
      id,
      name: stringOf(m.name) ?? id,
      description: stringOf(m.description),
      releasedAt: timeOf(m.created),
      knowledgeCutoff: timeOf(m.knowledge_cutoff),
      contextLength: numberOf(m.context_length) ?? numberOf(top.context_length),
      maxOutputTokens: numberOf(top.max_completion_tokens),
      capabilities: {
        vision: inputs.includes('image'),
        tools: params.includes('tools'),
        reasoning: params.includes('reasoning') || params.includes('include_reasoning'),
        reasoningEffort: levels,
        defaultEffort: levels && (reasoning.default_enabled === false ? 'none' : stringOf(reasoning.default_effort)),
        webSearch: params.includes('tools'),
        jsonSchema: params.includes('structured_outputs'),
        imageOutput: outputs.includes('image')
      },
      pricing: {
        inputPerMTok: perMTok(pricing.prompt),
        outputPerMTok: perMTok(pricing.completion),
        cachedInputPerMTok: perMTok(pricing.input_cache_read),
        cacheWritePerMTok: perMTok(pricing.input_cache_write),
        currency: 'USD'
      },
      // OpenRouter relays to multiple providers. Retention policies differ per provider
      privacy: 'unknown',
      tags: id.endsWith(':free') ? ['free'] : [],
      deprecated: expires !== undefined ? { date: expires } : undefined,
      source: 'fetched'
    };
  },

  settings: [
    {
      key: 'noLowBits',
      get label() {
        return tp('openrouter.noLowBits');
      },
      get desc() {
        return tp('openrouter.noLowBitsDesc');
      },
      default: true
    },
    {
      key: 'zdr',
      get label() {
        return tp('openrouter.zdr');
      },
      get desc() {
        return tp('openrouter.zdrDesc');
      },
      default: false
    },
    {
      key: 'cheapest',
      get label() {
        return tp('openrouter.cheapest');
      },
      get desc() {
        return tp('openrouter.cheapestDesc');
      },
      default: false
    }
  ],
  // The connection's routing, as body.provider (transformRequest)
  requestOptions: ({ settings }) => openrouterRouting(settings, 'chat'),

  transformRequest(body, req) {
    // Never to endpoints that store or train on prompts, whatever the request's options say
    let out: ChatBody = { ...body, provider: { ...req.providerOptions?.openrouter, data_collection: 'deny' }, usage: { include: true } };
    // A conversation's requests go to the upstream endpoint that holds its cache from the first one on
    if (req.cacheKey) out.session_id = req.cacheKey;
    if (CLAUDE.test(req.model)) out = markForCache(out);
    if (req.webSearch) out.tools = [...(out.tools ?? []), { type: 'openrouter:web_search', parameters: { max_results: MAX_RESULTS } }];
    if (req.imageOutput) out.modalities = ['image', 'text'];
    // OpenRouter uses the reasoning: { effort } format
    if (out.reasoning_effort) {
      out.reasoning = { effort: out.reasoning_effort };
      delete out.reasoning_effort;
    }
    return out;
  }
});
