// What a server on the user's machine says of its models in its own API, in the shapes of their documentation
// (docs.ollama.com/api, lmstudio.ai/docs/developer/rest, read 2026-12-23) and of a real LM Studio 0.3
import { beforeEach, describe, expect, it } from 'vitest';
import { ProviderFailure } from './errors';
import { openAICompatibleAdapter } from './openai-compatible';
import { getPreset } from './registry';
import type { AuthRef, ProviderConfig } from './types';

let port = 9000;
let cfg: ProviderConfig;
// Each test at an address of its own: what answered at one is kept
beforeEach(() => void (cfg = { id: 'local', name: 'Local', kind: 'openai-compatible', baseUrl: `http://localhost:${++port}/v1` }));

/** The list as the app reads it from a server that answers these paths (another: `none`), and the paths asked, with ` key` where the key went */
async function read(paths: Record<string, unknown>, { auth, none = () => new Response('404 page not found', { status: 404 }) }: { auth?: AuthRef; none?: () => Response } = {}) {
  const asked: string[] = [];
  const fetch = async (url: string, _init: RequestInit, key?: AuthRef) => {
    const { pathname } = new URL(url);
    asked.push(pathname + (key ? ' key' : ''));
    return pathname in paths ? Response.json(paths[pathname]) : none();
  };
  const models = await openAICompatibleAdapter.listModels(cfg, getPreset('local'), { fetch }, auth);
  return { asked, models: models.map(({ providerId: _p, name: _n, source: _s, ...m }) => m) };
}

describe('models of a server on this machine', () => {
  it('Ollama: what each can do, the context of those loaded, and no embedding models', async () => {
    const own = {
      '/api/tags': {
        models: [
          { name: 'qwen3:8b', model: 'qwen3:8b', size: 5225388164, details: { family: 'qwen3', parameter_size: '8.2B', quantization_level: 'Q4_K_M', context_length: 40960 }, capabilities: ['completion', 'tools', 'thinking'] },
          { name: 'gemma3:4b', model: 'gemma3:4b', details: { context_length: 131072 }, capabilities: ['completion', 'vision'] },
          { name: 'gpt-oss:120b-cloud', model: 'gpt-oss:120b-cloud', remote_model: 'gpt-oss:120b', remote_host: 'https://ollama.com:443', capabilities: ['completion', 'tools'] },
          { name: 'gpt-oss:20b', model: 'gpt-oss:20b', details: { family: 'gptoss' }, capabilities: ['completion', 'tools', 'thinking'] },
          { name: 'nomic-embed-text:latest', model: 'nomic-embed-text:latest', capabilities: ['embedding'] },
          { name: 'old:latest', model: 'old:latest' }
        ]
      },
      '/api/ps': { models: [{ name: 'qwen3:8b', model: 'qwen3:8b', context_length: 4096 }] }
    };
    expect(await read(own)).toEqual({
      asked: ['/api/tags', '/api/ps'],
      models: [
        // It thinks unless told not to
        {
          id: 'qwen3:8b',
          contextLength: 4096,
          capabilities: { tools: true, reasoning: true, reasoningEffort: ['none'] },
          tags: ['tools'],
          privacy: 'device',
          local: { server: 'ollama', loaded: true, parameters: '8.2B', quantization: 'Q4_K_M', sizeBytes: 5225388164 }
        },
        // Not loaded: with how long a context it will be is not known
        { id: 'gemma3:4b', capabilities: { tools: false, vision: true }, privacy: 'device', local: { server: 'ollama', loaded: false } },
        // Not on this machine: nothing of it is loaded here
        { id: 'gpt-oss:120b-cloud', capabilities: { tools: true }, tags: ['tools'], privacy: 'cloud', local: { server: 'ollama' } },
        // It cannot be told not to think
        { id: 'gpt-oss:20b', capabilities: { tools: true, reasoning: true, reasoningEffort: ['low', 'medium', 'high'] }, tags: ['tools'], privacy: 'device', local: { server: 'ollama', loaded: false } },
        // An older Ollama does not say: offered tools
        { id: 'old:latest', capabilities: { tools: true }, privacy: 'device', local: { server: 'ollama', loaded: false } }
      ]
    });
  });

  it('LM Studio: what each can do, the context it is loaded with, and no embedding models', async () => {
    const own = {
      '/api/v1/models': {
        models: [
          { type: 'llm', key: 'qwen/qwen3-4b', display_name: 'Qwen3 4B', max_context_length: 32768, loaded_instances: [{ id: 'other', config: { context_length: 8192 } }, { id: 'qwen/qwen3-4b', config: { context_length: 4096 } }], quantization: { name: '4bit', bits_per_weight: 4 }, size_bytes: 2263129088, params_string: '4B', capabilities: { vision: false, trained_for_tool_use: true, reasoning: { allowed_options: ['off', 'on'], default: 'on' } } },
          { type: 'llm', key: 'google/gemma-3-4b', display_name: 'Gemma 3 4B', max_context_length: 131072, loaded_instances: [], capabilities: { vision: true, trained_for_tool_use: false } },
          { type: 'embedding', key: 'text-embedding-nomic', display_name: 'Nomic', max_context_length: 2048, loaded_instances: [] }
        ]
      }
    };
    // It answers a path it does not have with 200
    const none = () => Response.json({ error: 'Unexpected endpoint or method. (GET /api/tags)' });
    const models = [
      {
        id: 'qwen/qwen3-4b',
        contextLength: 4096,
        capabilities: { tools: true, reasoning: true, reasoningEffort: ['none'] },
        tags: ['tools'],
        privacy: 'device',
        local: { server: 'lmstudio', loaded: true, parameters: '4B', quantization: '4bit', sizeBytes: 2263129088 }
      },
      { id: 'google/gemma-3-4b', capabilities: { tools: false, vision: true }, privacy: 'device', local: { server: 'lmstudio', loaded: false } }
    ];
    expect(await read(own, { none })).toEqual({ asked: ['/api/tags', '/api/v1/models'], models });
    // From then on only what answered is asked, without the key
    expect(await read(own, { none, auth: { keyId: 'local' } })).toEqual({ asked: ['/api/v1/models'], models });
    // Another server there since: all are asked again
    expect((await read({ '/api/tags': { models: [] } })).asked).toEqual(['/api/v1/models', '/api/tags', '/api/ps']);
  });

  it.each([
    [{ allowed_options: ['low', 'medium', 'high'], default: 'medium' }, { reasoning: true, reasoningEffort: ['low', 'medium', 'high'], defaultEffort: 'medium' }],
    // Thinking only when asked: asked with a level
    [{ allowed_options: ['off', 'on'], default: 'off' }, { reasoning: true, reasoningEffort: ['none', 'medium'], defaultEffort: 'none' }],
    [{ allowed_options: ['on'], default: 'on' }, { reasoning: true }],
    [undefined, {}]
  ])("LM Studio's thinking options %j", async (reasoning, capabilities) => {
    const { models } = await read({ '/api/v1/models': { models: [{ type: 'llm', key: 'm', loaded_instances: [], capabilities: { trained_for_tool_use: true, reasoning } }] } });
    expect(models[0]?.capabilities).toEqual({ tools: true, ...capabilities });
  });

  it("llama.cpp's server: the context a request gets, and what its chat template takes", async () => {
    const own = {
      '/props': { default_generation_settings: { n_ctx: 8192 }, modalities: { vision: true }, chat_template_caps: { supports_tools: true, reasoning_effort_levels: ['low', 'high'] } },
      '/v1/models': { data: [{ id: 'gemma.gguf', owned_by: 'llamacpp', meta: { n_ctx_train: 131072, n_params: 3880099328, size: 2489757856 } }] }
    };
    const { asked, models } = await read(own, { auth: { keyId: 'local' } });
    expect(asked).toEqual(['/api/tags', '/api/v1/models', '/api/v0/models', '/props', '/v1/models']);
    expect(models).toEqual([
      {
        id: 'gemma.gguf',
        contextLength: 8192,
        capabilities: { tools: true, vision: true, reasoning: true, reasoningEffort: ['none', 'low', 'high'] },
        tags: ['tools'],
        privacy: 'device',
        local: { server: 'llamacpp', loaded: true, parameters: '3.9B', sizeBytes: 2489757856 }
      }
    ]);
  });

  it("vLLM: the context length in its list, known by the list's owner", async () => {
    const { models } = await read({ '/v1/models': { data: [{ id: 'Qwen/Qwen3-8B', owned_by: 'vllm', max_model_len: 40960 }] } });
    expect(models).toEqual([{ id: 'Qwen/Qwen3-8B', contextLength: 40960, capabilities: { tools: true }, privacy: 'device', local: { server: 'vllm', loaded: true } }]);
  });

  it('LM Studio before 0.4, whose later versions say which call tools', async () => {
    const own = {
      '/api/v0/models': {
        object: 'list',
        data: [
          { id: 'qwen3-4b', object: 'model', type: 'llm', quantization: 'Q4_K_M', state: 'loaded', max_context_length: 32768, loaded_context_length: 4096 },
          { id: 'qwen2-vl', object: 'model', type: 'vlm', state: 'not-loaded', max_context_length: 32768, capabilities: [] },
          { id: 'text-embedding-nomic', object: 'model', type: 'embeddings', state: 'not-loaded', max_context_length: 2048 }
        ]
      }
    };
    expect(await read(own)).toEqual({
      asked: ['/api/tags', '/api/v1/models', '/api/v0/models'],
      models: [
        { id: 'qwen3-4b', contextLength: 4096, capabilities: { tools: true }, privacy: 'device', local: { server: 'lmstudio', loaded: true, quantization: 'Q4_K_M' } },
        { id: 'qwen2-vl', capabilities: { tools: false, vision: true }, privacy: 'device', local: { server: 'lmstudio', loaded: false } }
      ]
    });
  });

  it('another server, or one that wants a key for its own API: the OpenAI-compatible list, the only one the key goes to', async () => {
    const list = { '/v1/models': { data: [{ id: 'a' }] } };
    // It may be one that passes requests on: nothing is said of where the model runs
    const models = [{ id: 'a', capabilities: { tools: true }, privacy: 'unknown', local: {} }];
    const auth = { keyId: 'local' };
    expect(await read(list, { auth, none: () => new Response('{}', { status: 401 }) })).toEqual({ asked: ['/api/tags', '/api/v1/models', '/api/v0/models', '/props', '/v1/models key'], models });
    expect((await read(list, { auth })).asked).toEqual(['/v1/models key']);
  });

  it('a server that cannot be reached is asked for its list alone after that, and for the rest again next time', async () => {
    const down = () => {
      throw new TypeError('Failed to fetch');
    };
    await expect(read({}, { none: down })).rejects.toThrow(ProviderFailure);
    expect((await read({ '/v1/models': { data: [] } }, { none: down })).asked).toEqual(['/api/tags', '/v1/models']);
    expect((await read({ '/api/tags': { models: [] } })).asked).toEqual(['/api/tags', '/api/ps']);
  });
});
