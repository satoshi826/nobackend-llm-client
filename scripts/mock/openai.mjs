// OpenAI, at /openai/v1 (key "mock-oai"): the model list (ids only, as the real one), images and chat. The GPT-6
// models take the reasoning efforts their model pages list ('none' on gpt-6-sol only; others 400), and an answer tells
// the effort it was asked for; the GPT Image models take the quality levels and sizes the docs give
import { fail, failureAsked } from './failures.mjs';
import { chunk, chunked, json, readBody, sleep } from './http.mjs';
import { colourFor, makePng } from './images.mjs';

export async function openai(req, res, url) {
  if (req.headers.authorization !== 'Bearer mock-oai') return json(res, 401, { error: { message: 'Incorrect API key provided', type: 'invalid_request_error' } });
  const p = url.pathname.slice('/openai/v1'.length);
  if (p === '/models') return json(res, 200, { object: 'list', data: ['gpt-mock-4o', 'gpt-6.2-sol', 'gpt-6-sol', 'gpt-image-2', 'gpt-image-2.6-sunburst', 'text-embedding-3-small', 'whisper-1'].map((id) => ({ id, object: 'model', created: 1_780_000_000, owned_by: 'openai', shutdown_date: null })) });
  if ((p === '/images/generations' || p === '/images/edits') && req.method === 'POST') {
    const b = await readBody(req);
    await sleep(700);
    if (p === '/images/edits' && !b.images?.length) return json(res, 400, { error: { message: 'images is required', type: 'invalid_request_error' } });
    const refuse = (message) => json(res, 400, { error: { message, type: 'invalid_request_error' } });
    const qualities = b.model === 'gpt-image-2' ? ['low', 'medium', 'high', 'auto'] : ['low', 'medium', 'high', 'xhigh', 'max', 'auto'];
    if (b.quality && !qualities.includes(b.quality)) return refuse(`Invalid value for quality: '${b.quality}'`);
    const [W, H] = String(b.size ?? '1024x1024').split('x').map(Number);
    if (W % 16 || H % 16 || W * H < 655360 || W * H > 8294400) return refuse(`Invalid size '${b.size}'`);
    const [w, h] = [W, H].map((n) => Math.round(n / 4));
    return json(res, 200, { created: 1, data: Array.from({ length: Math.max(1, Number(b.n) || 1) }, (_, i) => ({ b64_json: makePng(w, h, colourFor(i + 21)).toString('base64') })) });
  }
  if (p === '/chat/completions' && req.method === 'POST') {
    const b = await readBody(req);
    const text = (b.messages?.at(-1)?.content ?? '').toString();
    if (fail(res, req, 'openai', failureAsked(b.messages?.at(-1), b))) return;
    const efforts = b.model === 'gpt-6-sol' ? ['none', 'low', 'medium', 'high', 'xhigh', 'max'] : b.model?.startsWith('gpt-6') ? ['low', 'medium', 'high', 'xhigh', 'max'] : [];
    if (b.reasoning_effort && !efforts.includes(b.reasoning_effort)) return json(res, 400, { error: { message: `Unsupported value: 'reasoning_effort' does not support '${b.reasoning_effort}' with this model.`, type: 'invalid_request_error', param: 'reasoning_effort' } });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const c of chunked(`OpenAI モックの応答です。effort: ${b.reasoning_effort ?? '-'} / あなた: ` + text.slice(0, 40))) { chunk(res, { choices: [{ delta: { content: c } }] }); await sleep(15); }
    chunk(res, { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 10 } });
    res.write('data: [DONE]\n\n');
    return res.end();
  }
  return json(res, 404, { error: { message: 'not found' } });
}
