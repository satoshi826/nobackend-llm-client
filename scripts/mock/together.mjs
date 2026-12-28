// Together, at /together/v1 (key "mock-tg"): the model list (a plain array) and chat
import { chunk, chunked, json, readBody, sleep } from './http.mjs';

const MODELS = [
  { id: 'Qwen/Qwen3.5-9B', type: 'chat', display_name: 'Mock Qwen (hybrid)', context_length: 131072, pricing: { input: 0.1, output: 0.3 } }
];

export async function together(req, res, url) {
  if (req.headers.authorization !== 'Bearer mock-tg') return json(res, 401, { error: { message: 'Invalid API key provided', type: 'invalid_request_error' } });
  const p = url.pathname.slice('/together/v1'.length);
  if (p === '/models') return json(res, 200, MODELS);
  if (p === '/chat/completions' && req.method === 'POST') {
    const b = await readBody(req);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const thinking = b.reasoning?.enabled === false ? 'off' : 'default';
    for (const c of chunked(`Together モックの応答です。thinking: ${thinking}`)) {
      chunk(res, { choices: [{ delta: { content: c } }] });
      await sleep(15);
    }
    chunk(res, { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 10 } });
    res.write('data: [DONE]\n\n');
    return res.end();
  }
  return json(res, 404, { error: { message: 'not found' } });
}
