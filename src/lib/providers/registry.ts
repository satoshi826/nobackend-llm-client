import type { ProviderAdapter, ProviderConfig, ProviderPreset } from './types';
import { ENDPOINTS } from './endpoints';
import { venicePreset } from './presets/venice';
import { openrouterPreset } from './presets/openrouter';
import { anthropicPreset, customPreset, deepseekPreset, geminiPreset, groqPreset, openaiPreset } from './presets/more';
import { hostPresets } from './presets/hosts';
import { localPreset } from './presets/local';

const BUILTIN = Object.fromEntries([venicePreset, openrouterPreset, anthropicPreset, geminiPreset, openaiPreset, deepseekPreset, groqPreset, ...hostPresets, localPreset].map((p) => [p.id, p]));

/** One preset per connection: the built-in ones, and an OpenAI-compatible one for each provider added at build time */
export const PRESETS: Record<string, ProviderPreset> = Object.fromEntries(Object.values(ENDPOINTS).map((e) => [e.id, BUILTIN[e.id] ?? customPreset(e)]));

/** Display order: alphabetical by label (no provider is privileged), including providers added at build time */
export const PRESET_ORDER: string[] = Object.values(PRESETS)
  .sort((a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base' }))
  .map((p) => p.id);

export function getPreset(id: string): ProviderPreset {
  const p = PRESETS[id];
  if (!p) throw new Error(`unknown preset: ${id}`);
  return p;
}

/** Each API's adapter, loaded when a request first needs it (a chat, a model list): the first screen shows only presets */
const ADAPTERS: Record<ProviderConfig['kind'], () => Promise<ProviderAdapter>> = {
  'openai-compatible': () => import('./openai-compatible').then((m) => m.openAICompatibleAdapter),
  'openai-responses': () => import('./openai-responses').then((m) => m.openaiResponsesAdapter),
  anthropic: () => import('./anthropic').then((m) => m.anthropicAdapter),
  gemini: () => import('./gemini').then((m) => m.geminiAdapter)
};

export function getAdapter(cfg: ProviderConfig): ProviderAdapter {
  const load = ADAPTERS[cfg.kind];
  return {
    listModels: async (...a) => (await load()).listModels(...a),
    async *chat(...a) {
      yield* (await load()).chat(...a);
    }
  };
}
