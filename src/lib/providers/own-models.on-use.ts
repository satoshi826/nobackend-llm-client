// What a server on the user's own machine says of its models in an API of its own (Ollama, LM Studio): what they can do,
// and the context length they are loaded with, neither of which the OpenAI-compatible list gives. Loaded with the first
// such list (presets/local.ts)
import type { ModelInfo, ProviderPreset } from './types';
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
const said = (providerId: string, id: string, m: { name?: string; tools?: boolean; vision: boolean; contextLength?: number; remoteHost?: string }): ModelInfo => ({
  providerId,
  id,
  name: m.name ?? id,
  // The length it is loaded with. The most it could take says nothing of what a request gets: both servers load a model
  // with far less unless told otherwise
  ...(m.contextLength ? { contextLength: m.contextLength } : {}),
  capabilities: { tools: m.tools ?? true, ...(m.vision ? { vision: true } : {}) },
  ...(m.remoteHost ? { remoteHost: m.remoteHost } : {}),
  privacy: 'unknown',
  source: 'fetched'
});

/** Ollama: its models, and the ones loaded. A model that does not complete text (an embedding one) is left out */
const ollama: OwnModels = async (get, { id: providerId }) => {
  const { models } = fieldsOf(await answerAt(get, '../api/tags'));
  if (!Array.isArray(models)) return undefined;
  const running = listOf(fieldsOf(await answerAt(get, '../api/ps')).models).map(fieldsOf);
  const loaded = new Map(running.map((m) => [stringOf(m.model), numberOf(m.context_length)]));
  return models.map(fieldsOf).flatMap((m) => {
    const id = stringOf(m.model) ?? stringOf(m.name);
    // An older Ollama gives no capabilities here
    const can = Array.isArray(m.capabilities) ? m.capabilities : undefined;
    if (!id || (can && !can.includes('completion'))) return [];
    return [said(providerId, id, { tools: can?.includes('tools'), vision: !!can?.includes('vision'), contextLength: loaded.get(id), remoteHost: stringOf(m.remote_host) })];
  });
};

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
        contextLength: numberOf(fieldsOf(loaded?.config).context_length)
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
    return [said(providerId, id, { tools: Array.isArray(m.capabilities) ? m.capabilities.includes('tool_use') : undefined, vision: m.type === 'vlm', contextLength: numberOf(m.loaded_context_length) })];
  });
};

const SERVERS = [ollama, lmStudio, lmStudioV0];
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
