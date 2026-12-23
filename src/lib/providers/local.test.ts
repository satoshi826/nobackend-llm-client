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
  return { asked, models: models.map(({ providerId: _p, name: _n, privacy: _v, source: _s, ...m }) => m) };
}

describe('models of a server on this machine', () => {
  it('Ollama: what each can do, the context of those loaded, and no embedding models', async () => {
    const own = {
      '/api/tags': {
        models: [
          { name: 'qwen3:8b', model: 'qwen3:8b', details: { context_length: 40960 }, capabilities: ['completion', 'tools', 'thinking'] },
          { name: 'gemma3:4b', model: 'gemma3:4b', details: { context_length: 131072 }, capabilities: ['completion', 'vision'] },
          { name: 'gpt-oss:120b-cloud', model: 'gpt-oss:120b-cloud', remote_model: 'gpt-oss:120b', remote_host: 'https://ollama.com:443', capabilities: ['completion', 'tools'] },
          { name: 'nomic-embed-text:latest', model: 'nomic-embed-text:latest', capabilities: ['embedding'] },
          { name: 'old:latest', model: 'old:latest' }
        ]
      },
      '/api/ps': { models: [{ name: 'qwen3:8b', model: 'qwen3:8b', context_length: 4096 }] }
    };
    expect(await read(own)).toEqual({
      asked: ['/api/tags', '/api/ps'],
      models: [
        { id: 'qwen3:8b', contextLength: 4096, capabilities: { tools: true } },
        // Not loaded: with how long a context it will be is not known
        { id: 'gemma3:4b', capabilities: { tools: false, vision: true } },
        { id: 'gpt-oss:120b-cloud', capabilities: { tools: true }, remoteHost: 'https://ollama.com:443' },
        // An older Ollama does not say: offered tools
        { id: 'old:latest', capabilities: { tools: true } }
      ]
    });
  });

  it('LM Studio: what each can do, the context it is loaded with, and no embedding models', async () => {
    const own = {
      '/api/v1/models': {
        models: [
          { type: 'llm', key: 'qwen/qwen3-4b', display_name: 'Qwen3 4B', max_context_length: 32768, loaded_instances: [{ id: 'other', config: { context_length: 8192 } }, { id: 'qwen/qwen3-4b', config: { context_length: 4096 } }], capabilities: { vision: false, trained_for_tool_use: true } },
          { type: 'llm', key: 'google/gemma-3-4b', display_name: 'Gemma 3 4B', max_context_length: 131072, loaded_instances: [], capabilities: { vision: true, trained_for_tool_use: false } },
          { type: 'embedding', key: 'text-embedding-nomic', display_name: 'Nomic', max_context_length: 2048, loaded_instances: [] }
        ]
      }
    };
    // It answers a path it does not have with 200
    const none = () => Response.json({ error: 'Unexpected endpoint or method. (GET /api/tags)' });
    const models = [
      { id: 'qwen/qwen3-4b', contextLength: 4096, capabilities: { tools: true } },
      { id: 'google/gemma-3-4b', capabilities: { tools: false, vision: true } }
    ];
    expect(await read(own, { none })).toEqual({ asked: ['/api/tags', '/api/v1/models'], models });
    // From then on only what answered is asked, without the key
    expect(await read(own, { none, auth: { keyId: 'local' } })).toEqual({ asked: ['/api/v1/models'], models });
    // Another server there since: all are asked again
    expect((await read({ '/api/tags': { models: [] } })).asked).toEqual(['/api/v1/models', '/api/tags', '/api/ps']);
  });

  it('LM Studio before 0.4, whose later versions say which call tools', async () => {
    const own = {
      '/api/v0/models': {
        object: 'list',
        data: [
          { id: 'qwen3-4b', object: 'model', type: 'llm', state: 'loaded', max_context_length: 32768, loaded_context_length: 4096 },
          { id: 'qwen2-vl', object: 'model', type: 'vlm', state: 'not-loaded', max_context_length: 32768, capabilities: [] },
          { id: 'text-embedding-nomic', object: 'model', type: 'embeddings', state: 'not-loaded', max_context_length: 2048 }
        ]
      }
    };
    expect(await read(own)).toEqual({
      asked: ['/api/tags', '/api/v1/models', '/api/v0/models'],
      models: [
        { id: 'qwen3-4b', contextLength: 4096, capabilities: { tools: true } },
        { id: 'qwen2-vl', capabilities: { tools: false, vision: true } }
      ]
    });
  });

  it('another server, or one that wants a key for its own API: the OpenAI-compatible list, the only one the key goes to', async () => {
    const list = { '/v1/models': { data: [{ id: 'a' }] } };
    const models = [{ id: 'a', capabilities: { tools: true } }];
    const auth = { keyId: 'local' };
    expect(await read(list, { auth, none: () => new Response('{}', { status: 401 }) })).toEqual({ asked: ['/api/tags', '/api/v1/models', '/api/v0/models', '/v1/models key'], models });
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
