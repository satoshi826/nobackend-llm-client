// OpenRouter, at /openrouter/api/v1 (key "mock-or"): the model lists, the key's balance, images and videos
import { json, port, readBody, sleep } from './http.mjs';
import { colourFor, makePng } from './images.mjs';
import { binaryVideo, queueVideo, videoJobs, videoReady } from './video.mjs';

export async function openrouter(req, res, url) {
  const p = url.pathname.slice('/openrouter/api/v1'.length);
  if (p === '/videos/models') return json(res, 200, { data: [
    { id: 'mock/veo', name: 'Mock Veo', supported_durations: [4, 8], supported_resolutions: ['720p', '1080p'], supported_aspect_ratios: ['16:9', '9:16'], supported_frame_images: ['first_frame', 'last_frame'], generate_audio: true, seed: true, pricing_skus: { duration_seconds_with_audio: '0.40', duration_seconds_without_audio: '0.20' } },
    { id: 'mock/wan', name: 'Mock Wan', supported_durations: [5], supported_resolutions: ['480p', '720p'], supported_aspect_ratios: null, supported_frame_images: null, generate_audio: false, seed: false, pricing_skus: { duration_seconds_480p: '0.05', duration_seconds_720p: '0.10' } }
  ] });
  if (p === '/images/models') return json(res, 200, { data: [
    { id: 'mock/seedream', name: 'Mock Seedream', architecture: { input_modalities: ['text'], output_modalities: ['image'] }, supported_parameters: { resolution: { type: 'enum', values: ['1K', '2K'] }, seed: { type: 'boolean' }, aspect_ratio: { type: 'enum', values: ['1:1', '16:9', '9:16'] } } },
    { id: 'mock/flux', name: 'Mock Flux', architecture: { input_modalities: ['text'], output_modalities: ['image'] }, supported_parameters: { quality: { type: 'enum', values: ['auto', 'low', 'high'] }, background: { type: 'enum', values: ['auto', 'opaque', 'transparent'] }, output_compression: { type: 'range', min: 0, max: 100 } } },
    { id: 'mock/kontext', name: 'Mock Kontext', architecture: { input_modalities: ['text', 'image'], output_modalities: ['image'] }, supported_parameters: { input_references: { type: 'range', min: 0, max: 4 } } },
    { id: 'mock/edit', name: 'Mock Edit', architecture: { input_modalities: ['text', 'image'], output_modalities: ['image'] }, supported_parameters: { input_references: { type: 'range', min: 1, max: 2 } } }
  ] });
  const ep = /^\/images\/models\/(.+)\/endpoints$/.exec(p);
  if (ep) return json(res, 200, { id: ep[1], endpoints: [{ provider_name: 'Mock', provider_slug: 'mock', provider_tag: 'mock', supported_parameters: {}, allowed_passthrough_parameters: [], supports_streaming: false, pricing: [{ billable: 'output_image', unit: 'image', cost_usd: ep[1].includes('seedream') ? 0.03 : 0.05 }, ...(ep[1].includes('kontext') ? [{ billable: 'input_image', unit: 'image', cost_usd: 0.01 }] : [])] }] });
  if (p === '/models') return json(res, 200, { data: [{ id: 'mock/chat', name: 'Mock OR Chat', architecture: { input_modalities: ['text'], output_modalities: ['text'] }, supported_parameters: ['tools'], pricing: { prompt: '0.000001', completion: '0.000002' }, context_length: 32000 }] });
  if (req.headers.authorization !== 'Bearer mock-or') return json(res, 401, { error: { message: 'No auth credentials found', code: 401 } });
  if (p === '/key') return json(res, 200, { data: { label: 'mock', limit: 10, usage: 1, limit_remaining: 9 } });
  if (p === '/videos' && req.method === 'POST') {
    const b = await readBody(req);
    if (String(b.prompt).includes('違反')) return json(res, 400, { error: { code: 400, message: 'Content policy violation' } });
    const id = queueVideo('ov');
    return json(res, 202, { id, polling_url: `http://localhost:${port}/openrouter/api/v1/videos/${id}`, status: 'pending' });
  }
  const vid = /^\/videos\/([\w-]+)(\/content)?$/.exec(p);
  if (vid && videoJobs.has(vid[1])) {
    if (vid[2]) return binaryVideo(res);
    return videoReady(vid[1])
      ? json(res, 200, { id: vid[1], status: 'completed', unsigned_urls: [`http://localhost:${port}/openrouter/api/v1/videos/${vid[1]}/content?index=0`], usage: { cost: 0.48, is_byok: false } })
      : json(res, 200, { id: vid[1], status: 'in_progress', status_detail: 'generating', progress: videoJobs.get(vid[1]) * 40 });
  }
  if (p === '/images' && req.method === 'POST') {
    const b = await readBody(req);
    await sleep(700);
    const [w, h] = (b.aspect_ratio ?? '1:1').split(':').map(Number);
    // Reference images change the colour
    const refs = Array.isArray(b.input_references) ? b.input_references.length : 0;
    return json(res, 200, { created: 1, data: [{ b64_json: makePng(w >= h ? 320 : Math.round((320 * w) / h), h >= w ? 320 : Math.round((320 * h) / w), colourFor((Number(b.seed) || 3) + 1 + refs * 17)).toString('base64'), media_type: 'image/png' }], usage: { cost: (String(b.model).includes('seedream') ? 0.03 : 0.05) + refs * 0.01 } });
  }
  return json(res, 404, { error: { message: 'not found' } });
}
