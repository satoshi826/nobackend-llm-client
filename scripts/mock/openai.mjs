// OpenAI, at /openai/v1 (key "mock-oai"): the model list, images and chat
import { fail, failureAsked } from './failures.mjs';
import { chunk, chunked, json, readBody, sleep } from './http.mjs';
import { colourFor, makePng } from './images.mjs';

export async function openai(req, res, url) {
  if (req.headers.authorization !== 'Bearer mock-oai') return json(res, 401, { error: { message: 'Incorrect API key provided', type: 'invalid_request_error' } });
  const p = url.pathname.slice('/openai/v1'.length);
  if (p === '/models') return json(res, 200, { object: 'list', data: ['gpt-mock-4o', 'gpt-image-2', 'text-embedding-3-small', 'whisper-1'].map((id) => ({ id, object: 'model' })) });
  if ((p === '/images/generations' || p === '/images/edits') && req.method === 'POST') {
    const b = await readBody(req);
    await sleep(700);
    if (p === '/images/edits' && !b.images?.length) return json(res, 400, { error: { message: 'images is required', type: 'invalid_request_error' } });
    const [w, h] = String(b.size ?? '1024x1024').split('x').map((n) => Math.round(Number(n) / 4));
    return json(res, 200, { created: 1, data: Array.from({ length: Math.max(1, Number(b.n) || 1) }, (_, i) => ({ b64_json: makePng(w, h, colourFor(i + 21)).toString('base64') })) });
  }
  if (p === '/chat/completions' && req.method === 'POST') {
    const b = await readBody(req);
    const text = (b.messages?.at(-1)?.content ?? '').toString();
    if (fail(res, req, 'openai', failureAsked(b.messages?.at(-1), b))) return;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const c of chunked('OpenAI モックの応答です。あなた: ' + text.slice(0, 40))) { chunk(res, { choices: [{ delta: { content: c } }] }); await sleep(15); }
    chunk(res, { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 10 } });
    res.write('data: [DONE]\n\n');
    return res.end();
  }
  return json(res, 404, { error: { message: 'not found' } });
}
