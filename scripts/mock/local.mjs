// A server on the user's own machine (Ollama, LM Studio, ...), at /local/v1: an OpenAI-compatible model list and chat.
// It takes no key, or the key "mock-local" (any other is refused, 401), and every answer tells whether a key came.
// At /local-nocors/v1 it is the same server not allowing this site: no CORS headers (server.mjs)
import { chunk, chunked, json, readBody, sleep } from './http.mjs';

export async function local(req, res, url) {
  const auth = req.headers.authorization;
  if (auth !== undefined && auth !== 'Bearer mock-local') return json(res, 401, { error: { message: 'Invalid API key', type: 'invalid_request_error' } });
  const p = url.pathname.replace(/^\/local(-nocors)?\/v1/, '');
  if (p === '/models') return json(res, 200, { object: 'list', data: [{ id: 'mock-llama:8b', object: 'model', created: 1764547200, owned_by: 'library' }] });
  if (p === '/chat/completions' && req.method === 'POST') {
    const b = await readBody(req);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const c of chunked(`ローカルモックの応答です / model: ${b.model} / key: ${auth ? 'あり' : 'なし'}`)) {
      chunk(res, { choices: [{ delta: { content: c } }] });
      await sleep(15);
    }
    chunk(res, { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 8 } });
    res.write('data: [DONE]\n\n');
    return res.end();
  }
  return json(res, 404, { error: { message: 'not found' } });
}
