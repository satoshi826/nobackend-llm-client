// What a server on the user's own machine says of its models in an API of its own (Ollama, LM Studio, llama.cpp's
// server): what they can do,
// how large they are, and the context length they are loaded with, none of which the OpenAI-compatible list gives.
// Loaded with the first such list (presets/local.ts)
import type { LocalModel, ModelCapabilities, ModelInfo, ProviderPreset } from './types';
import { ProviderFailure } from './errors';
import { fieldsOf, listOf, numberOf, stringOf } from '../parse';

type OwnModels = NonNullable<ProviderPreset['ownModels']>;
type Get = Parameters<OwnModels>[0];

/** The JSON at a path; undefined where the server has none for us (no such path, or it wants a key). Throws when it cannot be reached */
async function answerAt(get: Get, path: string): Promise<unknown> {
  try {
    return await get(path);
  } catch (e) {
    if (e instanceof ProviderFailure && e.error.kind === 'network-or-cors') throw e;
    return undefined;
  }
}

/** A model as its server tells of it. tools: undefined where it does not say, and the model is then offered them (as defaultMapModel) */
const said = (
  providerId: string,
  id: string,
  m: { name?: string; tools?: boolean; vision: boolean; thinking?: Pick<ModelCapabilities, 'reasoning' | 'reasoningEffort' | 'defaultEffort'>; contextLength?: number; cloud?: boolean; local: LocalModel }
): ModelInfo => ({
  providerId,
  id,
  name: m.name ?? id,
  // The most it could take says nothing of what a request gets: both servers load a model with far less unless told otherwise
  ...(m.contextLength ? { contextLength: m.contextLength } : {}),
  capabilities: { tools: m.tools ?? true, ...(m.vision ? { vision: true } : {}), ...m.thinking },
  ...(m.tools ? { tags: ['tools'] } : {}),
  privacy: m.cloud ? 'cloud' : 'device',
  local: m.local,
  source: 'fetched'
});

/**
 * Ollama: its models, and the ones loaded. A model that does not complete text (an embedding one) is left out. One that
 * thinks does so unless told not to, but GPT-OSS, which cannot be told that and takes how much instead
 */
const ollama: OwnModels = async (get, { id: providerId }) => {
  const { models } = fieldsOf(await answerAt(get, '../api/tags'));
  if (!Array.isArray(models)) return undefined;
  const running = fieldsOf(await answerAt(get, '../api/ps')).models;
  const loaded = new Map(listOf(running).map(fieldsOf).map((m) => [stringOf(m.model), numberOf(m.context_length)]));
  return models.map(fieldsOf).flatMap((m) => {
    const id = stringOf(m.model) ?? stringOf(m.name);
    // An older Ollama gives no capabilities here
    const can = Array.isArray(m.capabilities) ? m.capabilities : undefined;
    if (!id || (can && !can.includes('completion'))) return [];
    const details = fieldsOf(m.details);
    const cloud = !!stringOf(m.remote_host);
    return [
      said(providerId, id, {
        tools: can?.includes('tools'),
        vision: !!can?.includes('vision'),
        thinking: can?.includes('thinking') ? { reasoning: true, reasoningEffort: details.family === 'gptoss' ? ['low', 'medium', 'high'] : ['none'] } : undefined,
        contextLength: loaded.get(id),
        cloud,
        local: {
          server: 'ollama',
          // Nothing of a cloud model is loaded or kept here
          ...(cloud
            ? {}
            : { ...(Array.isArray(running) ? { loaded: loaded.has(id) } : {}), parameters: stringOf(details.parameter_size), quantization: stringOf(details.quantization_level), sizeBytes: numberOf(m.size) })
        }
      })
    ];
  });
};

/** LM Studio's thinking options as effort levels. 'on' is the model's own way when it thinks by default; one that does not is asked with a level */
function lmStudioThinking(raw: unknown): Pick<ModelCapabilities, 'reasoning' | 'reasoningEffort' | 'defaultEffort'> | undefined {
  const r = fieldsOf(raw);
  const options = listOf(r.allowed_options).filter((x) => typeof x === 'string');
  if (!options.length) return undefined;
  const usual = r.default === 'off' ? 'none' : r.default === 'on' ? undefined : stringOf(r.default);
  const levels = options.flatMap((x) => (x === 'off' ? ['none'] : x !== 'on' ? [x] : usual === 'none' ? ['medium'] : []));
  return { reasoning: true, ...(levels.length ? { reasoningEffort: levels } : {}), ...(usual ? { defaultEffort: usual } : {}) };
}

/** LM Studio from 0.4: a model loaded more than once answers as the instance named after it, else the first */
const lmStudio: OwnModels = async (get, { id: providerId }) => {
  const { models } = fieldsOf(await answerAt(get, '../api/v1/models'));
  if (!Array.isArray(models)) return undefined;
  return models.map(fieldsOf).flatMap((m) => {
    const id = stringOf(m.key);
    if (!id || m.type !== 'llm') return [];
    const instances = listOf(m.loaded_instances).map(fieldsOf);
    const loaded = instances.find((x) => x.id === id) ?? instances[0];
    const can = fieldsOf(m.capabilities);
    return [
      said(providerId, id, {
        name: stringOf(m.display_name),
        tools: typeof can.trained_for_tool_use === 'boolean' ? can.trained_for_tool_use : undefined,
        vision: can.vision === true,
        thinking: lmStudioThinking(can.reasoning),
        contextLength: numberOf(fieldsOf(loaded?.config).context_length),
        local: { server: 'lmstudio', loaded: !!loaded, parameters: stringOf(m.params_string), quantization: stringOf(fieldsOf(m.quantization).name), sizeBytes: numberOf(m.size_bytes) }
      })
    ];
  });
};

/** LM Studio before 0.4 */
const lmStudioV0: OwnModels = async (get, { id: providerId }) => {
  const { data } = fieldsOf(await answerAt(get, '../api/v0/models'));
  if (!Array.isArray(data)) return undefined;
  return data.map(fieldsOf).flatMap((m) => {
    const id = stringOf(m.id);
    if (!id || (m.type !== 'llm' && m.type !== 'vlm')) return [];
    return [
      said(providerId, id, {
        tools: Array.isArray(m.capabilities) ? m.capabilities.includes('tool_use') : undefined,
        vision: m.type === 'vlm',
        contextLength: numberOf(m.loaded_context_length),
        local: { server: 'lmstudio', loaded: m.state === 'loaded', quantization: stringOf(m.quantization) }
      })
    ];
  });
};

/**
 * llama.cpp's server, which runs the one model it was started with: the context a request gets, and what the model's
 * chat template takes. (As a router of several models it gives no context here, and its list is read.) A template
 * that names no tools does not mean none: the server then writes them into the prompt itself
 */
const llamaCpp: OwnModels = async (get, { id: providerId }) => {
  const props = fieldsOf(await answerAt(get, '../props'));
  const contextLength = numberOf(fieldsOf(props.default_generation_settings).n_ctx);
  if (!contextLength) return undefined;
  const { data } = fieldsOf(await answerAt(get, 'models'));
  if (!Array.isArray(data)) return undefined;
  const caps = fieldsOf(props.chat_template_caps);
  const levels = listOf(caps.reasoning_effort_levels).filter((x) => typeof x === 'string');
  return data.map(fieldsOf).flatMap((m) => {
    const id = stringOf(m.id);
    if (!id) return [];
    const meta = fieldsOf(m.meta);
    const parameters = numberOf(meta.n_params);
    return [
      said(providerId, id, {
        tools: caps.supports_tools === true ? true : undefined,
        vision: fieldsOf(props.modalities).vision === true,
        thinking: levels.length ? { reasoning: true, reasoningEffort: [...new Set(['none', ...levels])] } : undefined,
        contextLength,
        local: { server: 'llamacpp', loaded: true, parameters: parameters ? `${(parameters / 1e9).toFixed(1)}B` : undefined, sizeBytes: numberOf(meta.size) }
      })
    ];
  });
};

const SERVERS = [ollama, lmStudio, lmStudioV0, llamaCpp];
/**
 * What answered at each address (null: none of them), asked alone from then on: the list is read often, and a path a
 * server does not have is an error line in its log and in the browser's
 */
const answered = new Map<string, OwnModels | null>();

export const ownModels: OwnModels = async (get, cfg) => {
  const known = answered.get(cfg.baseUrl);
  if (known === null) return undefined;
  try {
    for (const server of known ? [known, ...SERVERS.filter((s) => s !== known)] : SERVERS) {
      const list = await server(get, cfg);
      if (!list) continue;
      answered.set(cfg.baseUrl, server);
      return list;
    }
    answered.set(cfg.baseUrl, null);
  } catch {
    // Not reached (or this site not allowed there): the OpenAI-compatible list says so, or answers
  }
  return undefined;
};
