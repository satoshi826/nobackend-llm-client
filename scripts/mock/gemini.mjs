// Gemini's native API, at /gemini/v1beta (key "mock-gem" in x-goog-api-key): chat, images and videos
import { fail, failureAsked } from './failures.mjs';
import { chunked, json, readBody, sleep } from './http.mjs';
import { colourFor, makePng } from './images.mjs';
import { VIDEO } from './video.mjs';

export async function gemini(req, res, url) {
  if (req.headers['x-goog-api-key'] !== 'mock-gem') return json(res, 401, { error: { code: 401, message: 'API key not valid', status: 'UNAUTHENTICATED' } });
  if (url.pathname === '/gemini/v1beta/interactions' && req.method === 'POST') {
    const b = await readBody(req);
    await sleep(3000);
    const prompt = typeof b.input === 'string' ? b.input : (b.input ?? []).find((x) => x.type === 'text')?.text ?? '';
    if (prompt.includes('違反')) return json(res, 400, { error: { code: 400, message: 'The request was blocked by safety filters', status: 'INVALID_ARGUMENT' } });
    return json(res, 200, { id: 'v1_mock', status: 'completed', model: b.model, object: 'interaction', steps: [{ type: 'model_output', content: [{ type: 'video', mime_type: 'video/mp4', data: VIDEO.toString('base64') }] }] });
  }
  if (url.pathname === '/gemini/v1beta/models')
    return json(res, 200, {
      models: [
        { name: 'models/gemini-3-mock', displayName: 'Gemini 3 Mock', inputTokenLimit: 1000000, outputTokenLimit: 65536, supportedGenerationMethods: ['generateContent'], thinking: true },
        { name: 'models/gemini-2.5-flash-image-mock', displayName: 'Gemini Image Mock', inputTokenLimit: 32768, outputTokenLimit: 8192, supportedGenerationMethods: ['generateContent'] },
        { name: 'models/text-embedding-mock', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] }
      ]
    });
  const m = /^\/gemini\/v1beta\/models\/([^:]+):streamGenerateContent$/.exec(url.pathname);
  if (m && req.method === 'POST') {
    const b = await readBody(req);
    const last = b.contents.at(-1);
    const text = (last?.parts ?? []).map((p) => p.text ?? '').join('');
    const failure = failureAsked(last, b);
    if (fail(res, req, 'gemini', failure)) return;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    if (failure === 'policy') {
      send({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' }, usageMetadata: { promptTokenCount: 40 } });
      return res.end();
    }
    if (failure === 'stream') {
      send({ candidates: [{ content: { role: 'model', parts: [{ text: '途中まで' }] } }] });
      send({ error: { code: 503, message: 'The model is overloaded. Please try again later.', status: 'UNAVAILABLE' } });
      return res.end();
    }
    const searching = (b.tools ?? []).some((t) => t.google_search) && /天気|検索|weather|search/i.test(text);
    if (b.generationConfig?.thinkingConfig?.includeThoughts) send({ candidates: [{ content: { role: 'model', parts: [{ text: '考えています（モック）', thought: true }] } }] });
    await sleep(300);
    const ans = searching ? 'Google 検索によると、モックでは晴れです。' : b.generationConfig?.responseModalities?.includes('IMAGE') ? 'モックの画像を作りました。' : 'Gemini（ネイティブ API）モックの応答です。あなた: ' + text.slice(0, 40);
    for (const p of chunked(ans)) {
      send({ candidates: [{ content: { role: 'model', parts: [{ text: p }] } }] });
      await sleep(15);
    }
    if (b.generationConfig?.responseModalities?.includes('IMAGE'))
      send({ candidates: [{ content: { role: 'model', parts: [{ inlineData: { mimeType: 'image/png', data: makePng(384, 256, colourFor(text.length + 5)).toString('base64') }, thoughtSignature: 'SIG-IMG' }] } }] });
    send({
      candidates: [
        {
          finishReason: 'STOP',
          ...(searching
            ? { groundingMetadata: { webSearchQueries: [text.slice(0, 30)], groundingChunks: [1, 2].map((i) => ({ web: { uri: `https://search.example.com/g-${i}`, title: `Google モック結果 ${i}` } })) } }
            : {})
        }
      ],
      usageMetadata: { promptTokenCount: 40, candidatesTokenCount: ans.length, thoughtsTokenCount: 12 }
    });
    return res.end();
  }
  const g = /^\/gemini\/v1beta\/models\/([^:]+):generateContent$/.exec(url.pathname);
  if (g && req.method === 'POST') {
    const b = await readBody(req);
    await sleep(700);
    const text = (b.contents?.at(-1)?.parts ?? []).map((p) => p.text ?? '').join('');
    const [w, h] = (b.generationConfig?.imageConfig?.aspectRatio ?? '1:1').split(':').map(Number);
    const size = 320;
    return json(res, 200, {
      candidates: [{ content: { role: 'model', parts: [{ inlineData: { mimeType: 'image/png', data: makePng(w >= h ? size : Math.round((size * w) / h), h >= w ? size : Math.round((size * h) / w), colourFor(text.length + 9)).toString('base64') } }] }, finishReason: 'STOP' }]
    });
  }
  return json(res, 404, { error: { code: 404, message: 'not found' } });
}
