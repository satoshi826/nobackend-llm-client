// Together, at /together/v1 (key "mock-tg"): the model list (a plain array; `type` tells chat and image models apart),
// chat, and images. The FLUX models take what the parameters guide's table says (FLUX.1 Schnell: seed, negative
// prompt, steps; FLUX.2 Dev: seed, steps, guidance); a field a model does not take is refused (400)
import { chunk, chunked, json, readBody, sleep } from './http.mjs';
import { colourFor, makePng } from './images.mjs';

const MODELS = [
  { id: 'Qwen/Qwen3.5-9B', type: 'chat', display_name: 'Mock Qwen (hybrid)', context_length: 131072, pricing: { input: 0.1, output: 0.3 } },
  { id: 'black-forest-labs/FLUX.1-schnell', type: 'image', display_name: 'Mock FLUX.1 Schnell' },
  { id: 'black-forest-labs/FLUX.2-dev', type: 'image', display_name: 'Mock FLUX.2 Dev' }
];
const TAKES = { 'black-forest-labs/FLUX.1-schnell': ['seed', 'negative_prompt', 'steps'], 'black-forest-labs/FLUX.2-dev': ['seed', 'steps', 'guidance_scale'] };

export async function together(req, res, url) {
  if (req.headers.authorization !== 'Bearer mock-tg') return json(res, 401, { error: { message: 'Invalid API key provided', type: 'invalid_request_error' } });
  const p = url.pathname.slice('/together/v1'.length);
  if (p === '/models') return json(res, 200, MODELS);
  if (p === '/images/generations' && req.method === 'POST') {
    const b = await readBody(req);
    const extra = ['seed', 'negative_prompt', 'steps', 'guidance_scale'].find((k) => b[k] !== undefined && !TAKES[b.model]?.includes(k));
    if (extra) return json(res, 400, { error: { message: `${extra} is not supported for model ${b.model}`, type: 'invalid_request_error' } });
    await sleep(500);
    const [w, h] = [Number(b.width) || 1024, Number(b.height) || 1024].map((n) => Math.round(n / 4));
    return json(res, 200, { data: Array.from({ length: Math.max(1, Number(b.n) || 1) }, (_, i) => ({ b64_json: makePng(w, h, colourFor((Number(b.seed) || 0) + i + 31)).toString('base64') })) });
  }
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
