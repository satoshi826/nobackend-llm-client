// Every provider's preset is made here: from its connection (endpoints.ts) and what the provider does differently
import type { ProviderPreset } from '../types';
import type { ChatBody } from '../openai-compatible';
import { ENDPOINTS, type Endpoint } from '../endpoints';
import { hasText, t as tp } from './messages';

/** The connection's own text of this kind (`<id>.<kind>`), when it has one */
export function ownText(id: string, kind: string): string | undefined {
  const key = `${id}.${kind}`;
  return hasText(key) ? tp(key) : undefined;
}

/** A built-in connection (endpoints.ts), by its id */
export function builtin(id: string): Endpoint {
  const e = ENDPOINTS[id];
  if (!e) throw new Error(`No built-in connection named ${id}`);
  return e;
}

/**
 * The preset of a connection. Its tagline is the text `<id>.tagline`, its CORS hint names its host; `own` may replace
 * them. Getters in `own` stay getters (texts follow the current language)
 */
export function definePreset(e: Endpoint, own: Partial<Omit<ProviderPreset, 'id' | 'label' | 'modelsNeedKey'>> & Pick<ProviderPreset, 'params'>): ProviderPreset {
  const id = e.id;
  const host = new URL(e.baseUrl).host;
  const preset: ProviderPreset = {
    id,
    get label() {
      return e.label;
    },
    modelsNeedKey: !e.publicModels,
    params: own.params,
    get tagline() {
      return ownText(id, 'tagline');
    },
    get corsHint() {
      return tp('cors.generic', { host });
    }
  };
  return Object.defineProperties(preset, Object.getOwnPropertyDescriptors(own));
}

/**
 * For providers that serve open-weight models: earlier reasoning helps the models whose makers ask for it in the
 * context (DeepSeek, whose own API refuses a request with tools without it; Kimi K2 and MiniMax M2, which carry it
 * across tool calls and turns; GLM 4.5 and later, which preserve it), and is not sent to the others
 */
export const openWeightReasoning = (modelId: string): 'helps' | undefined => (/deepseek|kimi-k2|minimax-m2|glm-(4\.[5-9]|[5-9])/i.test(modelId) ? 'helps' : undefined);

/** The setting of a connection that says whether its models also write reply suggestions; one without it says yes */
export const SUGGESTIONS = 'suggestions';

/** The answer's length for a chat API that documents it only as max_tokens, the older name */
export const MAX_TOKENS_PARAMS: ProviderPreset['params'] = {
  max_completion_tokens: { out: 'sent as max_tokens, the only name the docs give' },
  max_tokens: { offered: "the chat's answer length, up to the model list's longest" }
};
export function asMaxTokens({ max_completion_tokens: length, ...rest }: ChatBody): ChatBody {
  return length === undefined ? rest : { ...rest, max_tokens: length };
}

/** The parameter a connection with a flex tier (flexTier) sends */
export const FLEX_PARAMS: ProviderPreset['params'] = { service_tier: { offered: "the connection's flex setting, on the models that have the tier" } };

/**
 * A provider's cheaper, lower-priority tier as a setting of the connection (off by default). A request it refuses is
 * sent again in the standard tier (the adapter's streamChat), and an answer it served is priced at `priceFactor` of the list price.
 * serves: the models it takes, where the provider says it does not take them all
 */
export function flexTier(priceFactor: number, serves?: (modelId: string) => boolean): Pick<ProviderPreset, 'flex' | 'settings' | 'requestOptions'> {
  return {
    flex: { priceFactor, serves },
    settings: [
      {
        key: 'flex',
        get label() {
          return tp('flex.label');
        },
        get desc() {
          return tp('flex.desc', { percent: Math.round((1 - priceFactor) * 100) });
        },
        default: false
      }
    ],
    requestOptions: ({ settings }) => (settings.flex ? { service_tier: 'flex' } : undefined)
  };
}
