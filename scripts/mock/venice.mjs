// Venice's API besides chat (venice-chat.mjs), at /api/v1 (key "mock-key"): the balance, the model lists, images and videos
// Image API: /models?type=image and ?type=inpaint (edit models), /image/generate (prompt "違反" → 422, "ぼかし" → blurred, "#err:<kind>" as in chat; style_references for the style model), /image/multi-edit (a colour by the number of images), /image/styles, /image/upscale, /image/background-remove; fields an endpoint does not know → 400, as Venice answers
import { fail, failureAsked } from './failures.mjs';
import { json, port, readBody, sleep } from './http.mjs';
import { colourFor, makePng } from './images.mjs';
import { binaryVideo, queueVideo, videoJobs, videoReady } from './video.mjs';

const KEY = 'mock-key';
export function authed(req) {
  return req.headers.authorization === `Bearer ${KEY}`;
}

// Balance: drops by the cost of each response. A message containing "盗用" takes an extra $2, as if the key were used elsewhere
export const balance = { usd: 12.34 };
export const COST = 0.000321;

const models = [
  mk('mock-private-fast', 'Mock Private Fast', 'private', ['default'], { supportsWebSearch: true }),
  mk('mock-private-reasoner', 'Mock Private Reasoner', 'private', ['default_reasoning'], { supportsReasoning: true, supportsReasoningEffort: true, reasoningEffortOptions: ['low', 'medium', 'high'], supportsWebSearch: true }),
  mk('mock-uncensored', 'Mock Uncensored', 'private', ['most_uncensored'], { supportsWebSearch: false }),
  mk('mock-anon-frontier', 'Mock Anonymized Frontier', 'anonymized', [], { supportsVision: true, supportsWebSearch: true })
];

function mk(id, name, privacy, traits, caps) {
  return {
    id,
    type: 'text',
    object: 'model',
    owned_by: 'venice.ai',
    context_length: 128000,
    model_spec: {
      name,
      privacy,
      traits,
      availableContextTokens: 128000,
      maxCompletionTokens: 8192,
      pricing: { input: { usd: 0.2, diem: 0.2 }, output: { usd: 0.9, diem: 0.9 } },
      capabilities: { supportsFunctionCalling: true, supportsVision: false, supportsReasoning: false, ...caps },
      offline: false
    }
  };
}

/** The prompt of each video asked for */
const videosAsked = [];
/** Jobs whose prompt says #until: made until a flow says how the video of that prompt ends (/video/ends?prompt=…&how=made|refused) */
const untilTold = new Map();
const videoEnds = new Map();
/** Venice jobs that hand out a download address instead of answering retrieve with the video */
const shareJobs = new Set();
const VENICE_VIDEO_MODELS = [
  { id: 'mock-video-t2v', type: 'video', model_spec: { name: 'Mock Video', privacy: 'private', constraints: { model_type: 'text-to-video', aspect_ratios: ['16:9', '9:16'], resolutions: ['480p', '720p'], durations: ['5s', '10s'], audio: true, audio_configurable: true } } },
  { id: 'mock-video-i2v', type: 'video', model_spec: { name: 'Mock Video (image)', privacy: 'private', constraints: { model_type: 'image-to-video', resolutions: ['720p'], durations: ['5s'], audio: false } } },
  { id: 'mock-video-transition', type: 'video', model_spec: { name: 'Mock Video Transition', privacy: 'private', constraints: { model_type: 'image-to-video', resolutions: ['720p'], durations: ['5s'], audio: false } } },
  { id: 'mock-video-private-t2v', type: 'video', model_spec: { name: 'Mock Video Share', privacy: 'anonymized', constraints: { model_type: 'text-to-video', aspect_ratios: ['16:9'], resolutions: ['720p'], durations: ['5s'], audio: true, audio_configurable: false } } },
  { id: 'mock-video-edit', type: 'video', model_spec: { name: 'Mock Video Edit', constraints: { model_type: 'video' } } }
];

const IMAGE_MODELS = [
  {
    id: 'mock-image-flux',
    type: 'image',
    model_spec: {
      name: 'Mock Image Flux',
      privacy: 'private',
      traits: ['default'],
      // Settings of its own: steps, quality levels, a transparent background, the prompt optimization step
      supportsOptimizePromptThinking: true,
      constraints: { promptCharacterLimit: 2048, steps: { default: 8, max: 30 }, widthHeightDivisor: 8, qualities: ['low', 'medium', 'high'], defaultQuality: 'medium', supportsTransparentBackground: true },
      pricing: { generation: { usd: 0.01, diem: 0.01 } }
    }
  },
  {
    id: 'mock-image-aspect',
    type: 'image',
    model_spec: {
      name: 'Mock Image Aspect',
      privacy: 'private',
      traits: ['highest_quality'],
      model_sets: ['venice_recommendations'],
      constraints: { promptCharacterLimit: 4000, steps: { default: 8, max: 8 }, widthHeightDivisor: 16, aspectRatios: ['1:1', '3:2', '2:3', '16:9'], defaultAspectRatio: '1:1', resolutions: ['1K', '2K'], defaultResolution: '1K' },
      pricing: { resolutions: { '1K': { usd: 0.04, diem: 0.04 }, '2K': { usd: 0.08, diem: 0.08 } } }
    }
  },
  {
    // An anime model prompted with Danbooru tags, with a short prompt limit (to see the characters left)
    id: 'mock-image-anime',
    type: 'image',
    model_spec: {
      name: 'Mock Anime (WAI)',
      description: 'A community anime checkpoint built on Illustrious XL.',
      privacy: 'private',
      traits: [],
      constraints: { promptCharacterLimit: 300, steps: { default: 25, max: 30 }, widthHeightDivisor: 16 },
      pricing: { generation: { usd: 0.01, diem: 0.01 } }
    }
  },
  {
    // Takes style references (with a strength), as Krea does
    id: 'mock-image-style',
    type: 'image',
    model_spec: {
      name: 'Mock Image Style',
      privacy: 'private',
      traits: [],
      supportsStyleReferences: true,
      constraints: { promptCharacterLimit: 2048, steps: { default: 20, max: 50 }, widthHeightDivisor: 1, aspectRatios: ['1:1', '16:9'], defaultAspectRatio: '1:1', maxStyleReferences: 2, supportsStyleReferenceStrength: true },
      pricing: { generation: { usd: 0.02, diem: 0.02 } }
    }
  }
];
/** Edit models (/image/multi-edit): need an image, take up to maxInputImages, the first included in the price */
const INPAINT_MODELS = [
  {
    id: 'mock-image-edit',
    type: 'inpaint',
    model_spec: {
      name: 'Mock Image Edit',
      privacy: 'private',
      traits: [],
      constraints: { aspectRatios: ['auto', '1:1', '16:9'], promptCharacterLimit: 1500, combineImages: true, maxInputImages: 3 },
      pricing: { inpaint: { usd: 0.05, diem: 0.05 }, inputImages: { included: 1, additional: { usd: 0.01, diem: 0.01 } } }
    }
  }
];
/** The fields each endpoint takes (Venice refuses any other: additionalProperties false) */
const VENICE_FIELDS = {
  '/image/generate': 'anon_user_id cfg_scale embed_exif_metadata format height hide_watermark inpaint lora_strength model negative_prompt prompt return_binary variants safe_mode seed steps style_preset aspect_ratio resolution quality transparent_background enable_web_search disable_prompt_optimization_thinking enhance_prompt width style_references',
  '/image/multi-edit': 'anon_user_id aspect_ratio modelId output_format prompt images quality resolution safe_mode disable_prompt_optimization_thinking enhance_prompt transparent_background'
};
const unknownField = (path, body) => Object.keys(body).find((k) => VENICE_FIELDS[path] && !VENICE_FIELDS[path].split(' ').includes(k));

function sizeOf(body) {
  if (body.aspect_ratio) {
    const [a, b] = String(body.aspect_ratio).split(':').map(Number);
    return a >= b ? [256, Math.round((256 * b) / a)] : [Math.round((256 * a) / b), 256];
  }
  const w = Number(body.width) || 1024;
  const h = Number(body.height) || 1024;
  return [Math.round(w / 4), Math.round(h / 4)];
}
function binaryImage(res, buf) {
  res.writeHead(200, { 'Content-Type': 'image/png' });
  res.end(buf);
}

/** Venice's routes but /chat/completions (path: the URL's path without /api/v1) */
export async function venice(req, res, url, path) {
  // ---- Image API mocks (key mock-key). Prompt keywords: "違反" → 422 with a suggestion, "ぼかし" → blurred header ----
  if (path === '/models' && req.method === 'GET' && url.searchParams.get('type') === 'image') return json(res, 200, { object: 'list', type: 'image', data: IMAGE_MODELS });
  if (path === '/models' && req.method === 'GET' && url.searchParams.get('type') === 'inpaint') return json(res, 200, { object: 'list', type: 'inpaint', data: INPAINT_MODELS });
  if (path === '/api_keys/rate_limits' && req.method === 'GET') {
    if (!authed(req)) return json(res, 401, { error: 'Authentication failed' });
    return json(res, 200, { data: { balances: { USD: 42.5, DIEM: 0 } } });
  }
  // ---- Venice video: /models?type=video, /video/quote, /video/queue, /video/retrieve, /video/complete, /share/<id> ----
  if (path === '/models' && req.method === 'GET' && url.searchParams.get('type') === 'video') return json(res, 200, { object: 'list', type: 'video', data: VENICE_VIDEO_MODELS });
  const share = /^\/share\/([\w-]+)$/.exec(url.pathname);
  if (share && req.method === 'GET') return videoJobs.has(share[1]) ? binaryVideo(res) : json(res, 404, { error: 'not found' });
  // The prompts asked for so far, for the e2e flows: WebKit shows a page no request its Service Worker passes on
  if (path === '/video/asked') return json(res, 200, videosAsked);
  if (path === '/video/ends') {
    videoEnds.set(url.searchParams.get('prompt'), url.searchParams.get('how'));
    return json(res, 200, {});
  }
  if (path.startsWith('/video/')) {
    if (!authed(req)) return json(res, 401, { error: 'Authentication failed' });
    const body = await readBody(req);
    if (path === '/video/quote') return json(res, 200, { quote: (parseInt(body.duration) || 5) * (body.resolution === '480p' ? 0.03 : 0.05) + (body.audio ? 0.05 : 0) });
    if (path === '/video/queue') {
      videosAsked.push(String(body.prompt));
      // The answer never comes: what closing the app before it leaves behind
      if (String(body.prompt).includes('#hold')) return;
      if (String(body.prompt).includes('違反')) return json(res, 422, { error: 'Your prompt violates the content policy', suggested_prompt: 'a calm landscape' });
      // A last frame goes only to a model that makes the way to one, after a first frame
      if (body.end_image_url && (!String(body.model).includes('transition') || !body.image_url)) return json(res, 400, { error: 'end_image_url is not supported for this model' });
      const id = queueVideo('vq');
      if (String(body.model).includes('private')) shareJobs.add(id);
      if (String(body.prompt).includes('#until')) {
        untilTold.set(id, String(body.prompt));
        videoEnds.delete(String(body.prompt));
      }
      return json(res, 200, { model: body.model, queue_id: id, ...(shareJobs.has(id) ? { download_url: `http://localhost:${port}/share/${id}` } : {}) });
    }
    if (path === '/video/retrieve') {
      if (!videoJobs.has(body.queue_id)) return json(res, 404, { error: 'Media not found' });
      const how = untilTold.has(body.queue_id) ? (videoEnds.get(untilTold.get(body.queue_id)) ?? 'running') : undefined;
      if (how === 'refused') return json(res, 422, { error: 'Refused' });
      if (how === 'running' || (!videoReady(body.queue_id) && !how)) return json(res, 200, { status: 'PROCESSING', average_execution_time: 15000, execution_duration: videoJobs.get(body.queue_id) * 5000 });
      return shareJobs.has(body.queue_id) ? json(res, 200, { status: 'COMPLETED' }) : binaryVideo(res);
    }
    if (path === '/video/complete') return json(res, 200, { success: true });
    return json(res, 404, { error: 'not found' });
  }
  if (path.startsWith('/image/')) {
    if (!authed(req)) return json(res, 401, { error: 'Authentication failed' });
    if (path === '/image/styles' && req.method === 'GET') return json(res, 200, { object: 'list', data: ['3D Model', 'Anime', 'Cinematic', 'Comic Book'] });
    const body = await readBody(req);
    await sleep(1200);
    const unknown = unknownField(path, body);
    if (unknown) return json(res, 400, { error: `Unrecognized key in body: ${unknown}` });
    if (path === '/image/multi-edit') {
      const model = INPAINT_MODELS.find((m) => m.id === body.modelId);
      const n = Array.isArray(body.images) ? body.images.length : 0;
      if (!model || !n || n > model.model_spec.constraints.maxInputImages) return json(res, 400, { error: `Invalid images for ${body.modelId}: ${n}` });
      return binaryImage(res, makePng(256, 256, colourFor(n * 31)));
    }
    if (path === '/image/generate') {
      const refs = Array.isArray(body.style_references) ? body.style_references.length : 0;
      const max = IMAGE_MODELS.find((m) => m.id === body.model)?.model_spec.constraints.maxStyleReferences ?? 0;
      if (refs > max) return json(res, 400, { error: `${body.model} takes at most ${max} style references` });
      if (fail(res, req, 'venice', failureAsked(body.prompt, body))) return;
      if (String(body.prompt).includes('違反'))
        return json(res, 422, { error: 'Your prompt violates the content policy', suggested_prompt: String(body.prompt).replace(/違反/g, '').trim() || 'a calm landscape', recommended_model: 'mock-image-aspect', retryable: true });
      const n = Math.min(4, Math.max(1, Number(body.variants) || 1));
      const [w, h] = sizeOf(body);
      const seed = Number(body.seed) || 1;
      const images = Array.from({ length: n }, (_, i) => makePng(w, h, colourFor(seed + i)).toString('base64'));
      const cost = (body.aspect_ratio ? (body.resolution === '2K' ? 0.08 : 0.04) : 0.01) * n;
      balance.usd = Math.max(0, balance.usd - cost);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'x-venice-is-blurred': String(String(body.prompt).includes('ぼかし')),
        'x-venice-balance-usd': balance.usd.toFixed(4)
      });
      return res.end(JSON.stringify({ id: 'generate-image-mock', images, timing: { total: 1200 } }));
    }
    if (path === '/image/upscale') return binaryImage(res, makePng(512, 512, colourFor(7)));
    if (path === '/image/background-remove') return binaryImage(res, makePng(256, 256, colourFor(11), true));
    return json(res, 404, { error: 'not found' });
  }

  if (path === '/models' && req.method === 'GET') return json(res, 200, { object: 'list', type: 'text', data: models });
  json(res, 404, { error: 'not found' });
}
