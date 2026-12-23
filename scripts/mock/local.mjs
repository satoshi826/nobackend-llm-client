// Servers on the user's own machine, each OpenAI-compatible (<address>/v1), with an API of its own beside it as the real
// one has:
// - /ollama: /api/tags and /api/ps. mock-llama:8b calls tools and thinks, mock-gemma:2b refuses a request with tools
//   (400), and mock-gpt:120b-cloud is one of Ollama's cloud models
// - /lmstudio: /api/v1/models (LM Studio 0.4). mock-qwen3-4b is loaded with a context of 4,096 of its 32,768 tokens;
//   mock-gemma-vl, with 8,192, and mock-devstral, which calls tools, with 4,096, are loaded by the first chat with them,
//   which takes LOAD_MS. Input longer than that ends the answer with an error event whose data is a bare string
//   (HTTP 200), and a path it does not have is answered 200 too, as LM Studio does
// - /local: neither. A vLLM, with its context length in /v1/models, not set up for tools: a request with them is refused (400)
// - /local-nocors: the same, not allowing this site: no CORS headers (server.mjs)
// They take no key, or the key "mock-local" (any other is refused, 401), and every answer tells whether a key came, how
// many tools, and the reasoning effort asked for. "#slow" in the message, as in venice-chat.mjs: at its usual pace
import { chunk, chunked, json, readBody, sleep, wait } from './http.mjs';

const embedding = { model: 'mock-embed', capabilities: ['embedding'] };
const OLLAMA = [
  { model: 'mock-llama:8b', size: 4920753328, details: { family: 'llama', parameter_size: '8.0B', quantization_level: 'Q4_K_M' }, capabilities: ['completion', 'tools', 'thinking'] },
  { model: 'mock-gemma:2b', size: 1629518495, details: { family: 'gemma', parameter_size: '2.6B', quantization_level: 'Q4_0' }, capabilities: ['completion', 'vision'] },
  { model: 'mock-gpt:120b-cloud', size: 382, remote_model: 'mock-gpt:120b', remote_host: 'https://ollama.com:443', details: {}, capabilities: ['completion', 'tools'] },
  embedding
];

const LOAD_MS = 1500;
/** The context length each LM Studio model is loaded with, by its key (none: not loaded) */
const loaded = new Map([['mock-qwen3-4b', 4096]]);
const LM_STUDIO = [
  { type: 'llm', key: 'mock-qwen3-4b', display_name: 'Mock Qwen3 4B', quantization: { name: '4bit', bits_per_weight: 4 }, size_bytes: 2263129088, params_string: '4B', max_context_length: 32768, capabilities: { vision: false, trained_for_tool_use: true, reasoning: { allowed_options: ['off', 'on'], default: 'on' } } },
  { type: 'llm', key: 'mock-gemma-vl', display_name: 'Mock Gemma VL', quantization: { name: 'Q4_K_M', bits_per_weight: 4 }, size_bytes: 8149190253, params_string: '12B', max_context_length: 131072, capabilities: { vision: true, trained_for_tool_use: false } },
  { type: 'llm', key: 'mock-devstral', display_name: 'Mock Devstral', quantization: { name: '4bit', bits_per_weight: 4 }, size_bytes: 13278042521, params_string: '24B', max_context_length: 131072, capabilities: { vision: false, trained_for_tool_use: true } },
  { type: 'embedding', key: 'mock-embed', display_name: 'Mock Embed', max_context_length: 2048 }
];

const SERVERS = {
  ollama: {
    ids: OLLAMA.map((m) => m.model),
    own: {
      '/api/tags': () => ({ models: OLLAMA.map((m) => ({ name: m.model, ...m })) }),
      '/api/ps': () => ({ models: [{ name: 'mock-llama:8b', model: 'mock-llama:8b', context_length: 4096 }] })
    }
  },
  lmstudio: {
    ids: LM_STUDIO.map((m) => m.key),
    own: {
      '/api/v1/models': () => ({ models: LM_STUDIO.map((m) => ({ ...m, loaded_instances: loaded.has(m.key) ? [{ id: m.key, config: { context_length: loaded.get(m.key) } }] : [] })) })
    }
  },
  local: { ids: ['mock-llama:8b'], own: {} }
};

/** Why a server refuses a request that carries tools (undefined: it takes it) */
const toolsRefused = (server, model) =>
  server === 'local'
    ? '"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set'
    : server === 'ollama' && !OLLAMA.find((m) => m.model === model)?.capabilities.includes('tools')
      ? `registry.ollama.ai/library/${model} does not support tools`
      : undefined;

export async function local(req, res, url) {
  const [, server = '', path = ''] = /^\/(ollama|lmstudio|local)(?:-nocors)?(\/.*)$/.exec(url.pathname) ?? [];
  const { ids, own } = SERVERS[server];
  const auth = req.headers.authorization;
  if (own[path]) return json(res, 200, own[path]());
  if (server === 'lmstudio' && path === '/api/v1/models/unload') {
    const { instance_id: id } = await readBody(req);
    loaded.delete(id);
    return json(res, 200, { instance_id: id });
  }
  if (path.startsWith('/v1/') && auth !== undefined && auth !== 'Bearer mock-local') return json(res, 401, { error: { message: 'Invalid API key', type: 'invalid_request_error' } });
  if (path === '/v1/models') return json(res, 200, { object: 'list', data: ids.map((id) => ({ id, object: 'model', created: 1764547200, ...(server === 'local' ? { owned_by: 'vllm', max_model_len: 16384 } : { owned_by: 'library' }) })) });
  if (path === '/v1/chat/completions' && req.method === 'POST') return chat(res, server, await readBody(req), auth);
  if (server === 'lmstudio') return json(res, 200, { error: `Unexpected endpoint or method. (${req.method} ${path})` });
  return json(res, 404, { error: { message: 'not found' } });
}

async function chat(res, server, b, auth) {
  const tools = b.tools ?? [];
  const pause = JSON.stringify(b.messages?.at(-1) ?? '').includes('#slow') ? wait : sleep;
  const refused = tools.length ? toolsRefused(server, b.model) : undefined;
  if (refused) return json(res, 400, { error: { message: refused, type: 'invalid_request_error' } });
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  if (server === 'lmstudio') {
    if (!loaded.has(b.model)) await pause(LOAD_MS);
    if (!loaded.has(b.model)) loaded.set(b.model, b.model === 'mock-devstral' ? 4096 : 8192);
    const context = loaded.get(b.model);
    const tokens = Math.ceil(JSON.stringify([b.messages, tools]).length / 4);
    if (tokens > context) {
      const said = `Trying to keep the first ${tokens} tokens when context the overflows. However, the model is loaded with context length of only ${context} tokens, which is not enough. Try to load the model with a larger context length, or provide a shorter input`;
      return res.end(`event: error\ndata: ${JSON.stringify(said)}\n\n`);
    }
  }
  for (const c of chunked(`ローカルモックの応答です / model: ${b.model} / key: ${auth ? 'あり' : 'なし'} / tools: ${tools.length}${b.reasoning_effort ? ` / effort: ${b.reasoning_effort}` : ''}`)) {
    chunk(res, { choices: [{ delta: { content: c } }] });
    await pause(60);
  }
  chunk(res, { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 8 } });
  res.write('data: [DONE]\n\n');
  res.end();
}
