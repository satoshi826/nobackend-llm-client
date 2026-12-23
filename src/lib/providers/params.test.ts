// Two of the rules of docs/principles.md §4, held against every connection's preset:
// - its parameter list covers every parameter its chat requests carry (offered or set by the app), and everything it
//   offers or sets is carried by some request the app makes
// - its default models, read from a model-list entry of the provider's shape, get the capabilities the preset expects
import { describe, expect, it } from 'vitest';
import type { ChatMessage, ChatRequest, ModelCapabilities, ModelInfo, ProviderPreset } from './types';
import { PRESETS } from './registry';
import { ENDPOINTS } from './endpoints';
import { anthropicPreset, customPreset } from './presets/more';
import { buildChatBody } from './openai-compatible';
import { buildAnthropicBody, filtersSearch } from './anthropic';
import { buildGeminiBody } from './gemini';
import { buildResponsesBody } from './openai-responses';
import { checkParams } from './param-check';
import { temperatureMax } from './apis';

const yes = { supported: true };
/** Anthropic's model-list entry, kept typed: the tests below hold requests against what it says */
const anthropicEntry = (id: string) => ({
  id,
  max_tokens: 128000,
  capabilities: {
    image_input: yes,
    structured_outputs: yes,
    server_tools: { supported: true, web_search: yes, code_execution: yes },
    // Code that calls the request's tools (programmatic tool calling): not on Claude Haiku 4.5
    code_execution: { supported: !id.startsWith('claude-haiku-4-5') },
    effort: { supported: true, low: yes, medium: yes, high: yes, xhigh: yes, max: yes },
    thinking: { supported: true, types: { adaptive: yes, enabled: { supported: false }, disabled: { supported: !id.startsWith('claude-sonnet-5-5') }, between_tools: { supported: id.startsWith('claude-sonnet-5-5') } } }
  }
});
/** A model-list entry of each provider's shape, saying what a model like `id` can do (as the real lists do) */
const ENTRY: Record<string, (id: string) => unknown> = {
  venice: (id) => ({
    id,
    model_spec: {
      capabilities: { supportsVision: true, supportsFunctionCalling: true, supportsReasoning: true, supportsReasoningEffort: true, reasoningEffortOptions: ['none', 'low', 'high'], defaultReasoningEffort: 'low', supportsWebSearch: true, supportsResponseSchema: true }
    }
  }),
  openrouter: (id) => ({
    id,
    supported_parameters: ['tools', 'reasoning', 'structured_outputs'],
    architecture: { input_modalities: ['text', 'image'], output_modalities: id.includes('image') ? ['text', 'image'] : ['text'] },
    reasoning: { mandatory: false, default_enabled: true, supported_efforts: ['high', 'medium', 'low', 'none'], default_effort: 'medium' }
  }),
  nanogpt: (id) => ({ id, capabilities: { tool_calling: true, vision: true, reasoning: true }, reasoning_efforts: ['low', 'high'] }),
  deepinfra: (id) => ({ id, metadata: { tags: ['chat', 'reasoning', 'reasoning_effort', 'vision'] } }),
  cerebras: (id) => ({ id, capabilities: { tools: true, reasoning: true } }),
  novita: (id) => ({ id, model_type: 'chat', features: ['function-calling', 'reasoning'], input_modalities: ['text', 'image'] }),
  chutes: (id) => ({ id, supported_features: ['tools', 'reasoning'], input_modalities: ['text', 'image'] }),
  together: (id) => ({ id, type: 'chat' }),
  anthropic: anthropicEntry,
  gemini: (id) => ({ name: `models/${id}`, supportedGenerationMethods: ['generateContent'], thinking: true }),
  openai: (id) => ({ id, created: 1_800_000_000 }),
  deepseek: (id) => ({ id, input_modalities: ['text', 'image'], effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' } }),
  groq: (id) => ({ id, context_window: 131072 })
};

const ASPECTS = ['reasoningEffort', 'vision', 'reasoning', 'off'] as const;
type Expected = Partial<Record<(typeof ASPECTS)[number], boolean>>;
/** What each preset's default models must get from their entry: effort levels where the app offers them, images where the models take them */
const EXPECTED: Record<string, Expected | ((id: string) => Expected)> = {
  openrouter: { reasoningEffort: true, off: true, vision: true },
  nanogpt: { reasoningEffort: true, vision: true },
  deepinfra: (id) => ({ reasoning: true, reasoningEffort: true, off: !id.includes('gpt-oss'), vision: true }),
  cerebras: { reasoning: true, reasoningEffort: true },
  novita: { reasoning: true },
  chutes: { reasoning: true },
  together: {},
  anthropic: { reasoningEffort: true, off: true, vision: true },
  // Gemini 4 cannot be told not to think; the alias's target is not documented, so it has no levels
  gemini: (id) => ({ reasoning: true, reasoningEffort: id !== 'gemini-flash-latest', off: false, vision: true }),
  // 'none' only where the model's page lists it
  openai: (id) => ({ reasoningEffort: true, off: id === 'gpt-6-sol', vision: true }),
  deepseek: { reasoningEffort: true, off: true, vision: true },
  // Its list says nothing of either: names tell the models that think, and the docs' table their levels
  groq: (id) => ({ reasoning: id.includes('gpt-oss'), reasoningEffort: id.includes('gpt-oss'), off: false })
};

/** Models besides the defaults whose requests carry what the defaults' do not (Claude's cache marks, images in the answer) */
const MORE_MODELS: Record<string, string[]> = {
  openrouter: ['anthropic/claude-sonnet-5', 'google/gemini-3-pro-image'],
  gemini: ['gemini-3-pro-image'],
  venice: ['venice-uncensored'],
  // Thinking off on Claude 4.6, turned on at a level
  anthropic: ['claude-sonnet-4-6'],
  together: ['openai/gpt-oss-120b', 'zai-org/GLM-5.2'],
  // One that does not reason, which takes temperature
  openai: ['gpt-4.1']
};

const has = (c: ModelCapabilities, k: keyof Expected) => (k === 'reasoningEffort' ? !!c.reasoningEffort?.some((e) => e !== 'none') : k === 'off' ? !!c.reasoningEffort?.includes('none') : !!c[k]);

const msg = (role: ChatMessage['role'], parts: ChatMessage['parts']): ChatMessage => ({ id: role, role, parts });
const MESSAGES: ChatMessage[] = [
  msg('system', [{ type: 'text', text: 'Be brief.' }]),
  msg('user', [{ type: 'text', text: 'Weather?' }]),
  msg('assistant', [
    { type: 'reasoning', text: 'look it up' },
    { type: 'tool', toolCallId: 't1', name: 'lookup', argsText: '{}', input: {}, state: 'output-available', modelOutput: 'sunny' },
    { type: 'step-start' },
    { type: 'text', text: 'Sunny.' }
  ]),
  msg('user', [{ type: 'text', text: 'Thanks' }])
];
/** A turn continued after a step the provider gave whole (Anthropic's server tools, with the container its code ran in) */
const CONTINUED: ChatMessage[] = [
  ...MESSAGES,
  {
    ...msg('assistant', [{ type: 'text', text: 'Searching.' }]),
    vendorState: { providerContent: { type: 'provider-content', provider: 'anthropic', content: [{ type: 'text', text: 'Searching.' }], container: 'container_1' } }
  }
];

/**
 * The chat request bodies the app can send a model of this preset: every option the app sets, as it would set it, at
 * each of the model's thinking levels
 */
function bodies(preset: ProviderPreset, m: ModelInfo): unknown[] {
  const settings = Object.fromEntries((preset.settings ?? []).map((s) => [s.key, true]));
  const search = preset.nativeWebSearch?.supports(m.id, m) ?? false;
  const kind = ENDPOINTS[preset.id]?.kind ?? 'openai-compatible';
  const build = (req: ChatRequest) =>
    kind === 'anthropic' ? buildAnthropicBody(req) : kind === 'gemini' ? buildGeminiBody(req) : kind === 'openai-responses' ? buildResponsesBody(preset, req) : buildChatBody(preset, req);
  return (['chat', 'summary'] as const).flatMap((purpose) => {
    const webSearch = purpose === 'chat' && search ? 'on' : 'off';
    const options = preset.requestOptions?.({ purpose, webSearch, settings });
    const base: ChatRequest = {
      model: m.id,
      messages: MESSAGES,
      params: { temperature: 0.7, maxTokens: 1000 },
      tools: [{ name: 'lookup', description: 'Look it up', parameters: { type: 'object' } }],
      toolChoice: 'auto',
      responseFormat: { type: 'json-schema', name: 'reply', schema: { type: 'object' } },
      providerOptions: options ? { [preset.id]: options } : undefined,
      cacheKey: 'conv-1',
      ...(webSearch === 'on' ? { webSearch } : {}),
      imageOutput: !!m.capabilities.imageOutput,
      maxOutputTokens: m.maxOutputTokens,
      signal: new AbortController().signal
    };
    const levels = (m.capabilities.reasoningEffort ?? []).map((reasoningEffort) => build({ ...base, params: { ...base.params, reasoningEffort } }));
    return [
      build(base),
      ...levels,
      build({ ...base, messages: CONTINUED }),
      build({ ...base, params: undefined, tools: undefined, toolChoice: undefined, responseFormat: { type: 'json' } })
    ];
  });
}

const modelOf = (preset: ProviderPreset, id: string): ModelInfo => {
  const entry = ENTRY[preset.id];
  // A server on the user's machine tells which models think in an API of its own (local.test.ts)
  const m = entry ? preset.mapModel?.(entry(id), preset.id) : { providerId: preset.id, id, name: id, capabilities: preset.ownModels ? { reasoningEffort: ['none'] } : {}, source: 'fetched' as const };
  if (!m) throw new Error(`${preset.id}: ${id} is not read from its entry`);
  return m;
};

const presets: ProviderPreset[] = [...Object.values(PRESETS), customPreset({ ...ENDPOINTS.groq!, id: 'local', label: 'Local', baseUrl: 'http://localhost:11434/v1' })];

describe("each connection's parameter list", () => {
  for (const preset of presets) {
    it(`${preset.id}: covers what its requests carry, and carries what it offers or sets`, () => {
      const ids = [...(preset.defaultModels ?? ['m']), ...(MORE_MODELS[preset.id] ?? [])];
      const sent = ids.flatMap((id) => bodies(preset, modelOf(preset, id)));
      const { unlisted, unsent } = checkParams(preset.params, sent);
      expect(unlisted, 'sent, but neither offered nor set in the list').toEqual([]);
      expect(unsent, 'offered or set in the list, but never sent').toEqual([]);
    });
  }
});

describe("each preset's default models", () => {
  it('every preset with default models has an entry of its model list and what it expects of them', () => {
    for (const p of Object.values(PRESETS).filter((x) => x.defaultModels?.length)) {
      expect(ENTRY[p.id], p.id).toBeDefined();
      expect(EXPECTED[p.id], p.id).toBeDefined();
    }
  });
  for (const preset of Object.values(PRESETS).filter((p) => p.defaultModels?.length && EXPECTED[p.id])) {
    it(`${preset.id}: ${preset.defaultModels!.join(', ')} get their capabilities from the mapping`, () => {
      for (const id of preset.defaultModels!) {
        const c = modelOf(preset, id).capabilities;
        const expected = EXPECTED[preset.id]!;
        const wants = typeof expected === 'function' ? expected(id) : expected;
        for (const k of ASPECTS) if (wants[k] !== undefined) expect(has(c, k), `${id}: ${k}`).toBe(wants[k]);
      }
    });
  }
});

describe("Anthropic's thinking, which a request decides by the model's name", () => {
  it('turns it off and on as the model list says each default model takes it', () => {
    for (const id of [...anthropicPreset.defaultModels!, 'claude-sonnet-4-6']) {
      const types = anthropicEntry(id).capabilities.thinking.types;
      const thinkingAt = (reasoningEffort?: string) => buildAnthropicBody({ model: id, messages: MESSAGES, params: { reasoningEffort }, signal: new AbortController().signal }).thinking;
      expect(types[thinkingAt('none')!.type].supported, `${id}: off`).toBe(true);
      expect(types[thinkingAt('high')!.type].supported, `${id}: at a level`).toBe(true);
    }
  });
});

describe("Anthropic's web search version, which a request decides by the model's name", () => {
  it('filters results in code (20260209) exactly where the model list says code can call tools, else the basic version', () => {
    for (const id of [...anthropicPreset.defaultModels!, 'claude-sonnet-4-6', 'claude-haiku-4-5-20251001']) {
      const takes = anthropicEntry(id).capabilities.code_execution.supported;
      const tools = buildAnthropicBody({ model: id, messages: MESSAGES, webSearch: 'auto', signal: new AbortController().signal }).tools;
      expect(tools, id).toEqual([{ type: takes ? 'web_search_20260209' : 'web_search_20250305', name: 'web_search', max_uses: 5 }]);
      expect(filtersSearch(id), id).toBe(takes);
    }
  });
});

describe('the temperature a request carries, which a page is told of up front (temperatureMax)', () => {
  it('is what each body builder sends for every preset’s models: none, or at most the highest it says', () => {
    for (const preset of presets) {
      const kind = ENDPOINTS[preset.id]?.kind ?? 'openai-compatible';
      for (const id of [...(preset.defaultModels ?? ['m']), ...(MORE_MODELS[preset.id] ?? [])]) {
        const req = (temperature: number): ChatRequest => ({ model: id, messages: MESSAGES, params: { temperature }, signal: new AbortController().signal });
        const sent = (t: number) => {
          const r = req(t);
          return kind === 'anthropic'
            ? buildAnthropicBody(r).temperature
            : kind === 'gemini'
              ? buildGeminiBody(r).generationConfig?.temperature
              : kind === 'openai-responses'
                ? buildResponsesBody(preset, r).temperature
                : buildChatBody(preset, r).temperature;
        };
        const max = temperatureMax(kind, id);
        if (max === undefined) expect(sent(0.5), `${preset.id}: ${id}`).toBeUndefined();
        else {
          expect(sent(max), `${preset.id}: ${id}`).toBe(max);
          if (max < 2) expect(sent(2), `${preset.id}: ${id}`).toBe(max);
        }
      }
    }
  });
});
