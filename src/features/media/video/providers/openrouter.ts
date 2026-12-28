// OpenRouter video API (https://openrouter.ai/docs/guides/overview/multimodal/video-generation).
// - models: GET /videos/models, no key; prices per second in pricing_skus
// - job: POST /videos → id; GET /videos/{id} until completed (progress while generating, the charge in usage.cost),
//   then GET /videos/{id}/content (the MP4, same host, with the key)
// - a first and a last frame go in frame_images as data: URLs; Veo's negative prompt goes as its endpoint's own
//   option (provider.options, the passthrough the list allows)
import { joinUrl } from '../../../../lib/providers/send';
import { OPENROUTER_ROUTING_PARAMS, openrouterRouting } from '../../../../lib/providers/presets/openrouter';
import { detailOf, ProviderFailure } from '../../../../lib/providers/errors';
import { blobToDataUrl } from '../../../../lib/base64';
import type { VideoParams } from '../../records';
import { fetchModelList, getJson, jsonPost, send } from '../../api';
import { fieldsOf, finiteOf, listOf, stringOf, stringsOf } from '../../../../lib/parse';
import { perSecondFor, type VideoModelInfo, type VideoProvider } from './types';
import { t } from '../messages';

/** The endpoint that serves Veo, whose own options carry its negative prompt (the video generation guide) */
const VEO_ENDPOINT = 'google-vertex';

/**
 * USD per second out of pricing_skus: duration_seconds[_with_audio|_without_audio][_<resolution>] in dollars,
 * cents_per_video_output_second[_<resolution>] / cents_per_second_output[_<resolution>] in cents. Others (per
 * token, per image) cannot be priced from the request
 */
export function perSecondFromSkus(skus: unknown): Record<string, number> | undefined {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(fieldsOf(skus))) {
    const n = Number(v);
    if (!Number.isFinite(n)) continue;
    const usd = /^duration_seconds(?:_(with|without)_audio)?(?:_(\w+))?$/.exec(k);
    const cents = /^cents_per_(?:video_output_second|second_output)(?:_(\w+))?$/.exec(k);
    if (usd) out[`${(usd[2] ?? '').toLowerCase()}|${usd[1] === 'with' ? 'audio' : usd[1] === 'without' ? 'silent' : ''}`] = n;
    else if (cents) out[`${(cents[1] ?? '').toLowerCase()}|`] = n / 100;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * What a video is made from: a prompt, a first frame, or either. null for a model that needs what the app does not
 * send (required_input_modalities: a video to change, a voice, or a picture that is not a first frame)
 */
function inputOf(required: string[], frames: string[]): VideoModelInfo['input'] | null {
  const firstFrame = frames.includes('first_frame');
  if (required.some((m) => m !== 'text' && m !== 'image')) return null;
  if (required.includes('image')) return firstFrame ? 'image' : null;
  return firstFrame ? 'either' : 'text';
}

export function mapOpenRouterVideoModel(raw: unknown, providerId = 'openrouter'): VideoModelInfo | null {
  const r = fieldsOf(raw);
  const id = stringOf(r.id);
  const frames = stringsOf(r.supported_frame_images);
  const input = inputOf(stringsOf(r.required_input_modalities), frames);
  if (!id || !input) return null;
  const perSecond = perSecondFromSkus(r.pricing_skus);
  const priced = Object.keys(perSecond ?? {});
  return {
    providerId,
    id,
    name: stringOf(r.name) ?? id,
    privacy: 'unknown',
    input,
    durations: listOf(r.supported_durations).map(Number).filter((n) => n > 0),
    resolutions: stringsOf(r.supported_resolutions),
    aspects: stringsOf(r.supported_aspect_ratios),
    // Priced with and without sound: sound is a choice; declared on: always made
    audio: priced.some((k) => k.endsWith('|audio')) && priced.some((k) => k.endsWith('|silent')) ? 'optional' : r.generate_audio === true ? 'always' : 'none',
    ...(perSecond ? { perSecond } : {}),
    ...(frames.includes('first_frame') && frames.includes('last_frame') ? { lastFrame: true } : {}),
    // null: not declared, so not offered
    ...(r.seed === true ? { seed: true } : {}),
    ...(stringsOf(r.allowed_passthrough_parameters).includes('negativePrompt') ? { negativePrompt: true } : {})
  };
}

export function openRouterVideoBody(p: VideoParams, m: VideoModelInfo | undefined, firstFrame?: string, lastFrame?: string): Record<string, unknown> {
  const frame = (url: string, type: string) => ({ type: 'image_url', image_url: { url }, frame_type: type });
  return {
    model: p.model,
    prompt: p.prompt,
    duration: p.duration,
    ...(p.resolution ? { resolution: p.resolution } : {}),
    ...(p.aspectRatio ? { aspect_ratio: p.aspectRatio } : {}),
    // Sent either way: when it is left out some endpoints make sound and others do not
    ...(m && m.audio !== 'none' ? { generate_audio: m.audio === 'always' || !!p.audio } : {}),
    ...(firstFrame ? { frame_images: [frame(firstFrame, 'first_frame'), ...(lastFrame && m?.lastFrame ? [frame(lastFrame, 'last_frame')] : [])] } : {}),
    ...(p.seed !== undefined && m?.seed ? { seed: p.seed } : {})
  };
}

/** The connection's routing, with Veo's negative prompt as its endpoint's own option */
export function openRouterVideoRouting(p: VideoParams, m: VideoModelInfo | undefined, settings: Record<string, boolean>): Record<string, unknown> {
  const routing = openrouterRouting(settings, 'video');
  return p.negativePrompt && m?.negativePrompt ? { ...routing, options: { [VEO_ENDPOINT]: { parameters: { negativePrompt: p.negativePrompt } } } } : routing;
}

export const openrouterVideoProvider: VideoProvider = {
  params: {
    ...OPENROUTER_ROUTING_PARAMS,
    'provider.sort': { out: 'video endpoints cannot be sorted' },
    model: { auto: 'the chosen model' },
    prompt: { auto: 'the prompt' },
    duration: { offered: 'the lengths the model list gives (supported_durations)' },
    resolution: { offered: 'the resolutions the model list gives' },
    aspect_ratio: { offered: 'the aspect ratios the model list gives' },
    generate_audio: { offered: 'sound, where the model list prices it both ways; always sent, since endpoints differ when it is left out' },
    frame_images: { offered: 'a first frame, and a last one after it, on the models the list says take them (supported_frame_images)' },
    seed: { offered: 'the models the list says take one (seed true)' },
    size: { out: 'the size goes as resolution and aspect ratio' },
    quality: { out: 'not yet offered: low or high, on the models the list says have it (supported_qualities)' },
    upscale_factor: { out: 'for models that change a video, which are not offered' },
    creativity: { out: 'for models that change a video, which are not offered' },
    input_references: { out: 'not yet offered' },
    task: { out: 'not yet offered: editing and extending a video' },
    previous_job_id: { out: 'not yet offered: editing and extending a video' },
    'provider.options': { offered: "Veo's negative prompt, on the models the list lets pass it (allowed_passthrough_parameters); other endpoints' own options are not yet offered" },
    callback_url: { out: 'the app asks about the job instead (it has no server)' }
  },
  listModels: (c) => fetchModelList(c, joinUrl(c.config.baseUrl, 'videos/models'), (r) => mapOpenRouterVideoModel(r, c.config.id)),
  async quote(p, m) {
    const rate = perSecondFor(m, p.resolution, m?.audio === 'always' || !!p.audio);
    return rate === undefined ? undefined : rate * p.duration;
  },
  async start(p, m, frames, c) {
    const url = (b: Blob | null | undefined) => (b ? blobToDataUrl(b) : undefined);
    const body = { ...openRouterVideoBody(p, m, await url(frames.first), await url(frames.last)), provider: openRouterVideoRouting(p, m, c.settings) };
    const res = await send(c, joinUrl(c.config.baseUrl, 'videos'), jsonPost(body, c.signal));
    const id = stringOf(fieldsOf(await res.json()).id);
    if (id === undefined) throw new ProviderFailure({ kind: 'server', message: t('err.noJob') });
    return { id };
  },
  pollSeconds: 10,
  async check(job, c) {
    const data = fieldsOf(await getJson(c, joinUrl(c.config.baseUrl, `videos/${encodeURIComponent(job.id)}`)));
    if (data.status === 'completed') {
      const content = await c.transport.fetch(joinUrl(c.config.baseUrl, `videos/${encodeURIComponent(job.id)}/content?index=0`), { method: 'GET', signal: c.signal }, c.auth);
      // Stored a moment after it reports completed: asked again next time
      if (content.status === 404 || content.status === 409) return {};
      if (!content.ok) throw new ProviderFailure({ kind: 'server', status: content.status, message: t('err.noVideo') });
      return { video: await content.blob(), costUsd: finiteOf(fieldsOf(data.usage).cost) };
    }
    if (data.status === 'failed' || data.status === 'cancelled' || data.status === 'expired') throw new ProviderFailure({ kind: 'server', message: t('err.failed'), detail: detailOf(stringOf(data.error)) });
    const progress = finiteOf(data.progress);
    return progress !== undefined ? { progress: Math.min(0.95, progress / 100) } : {};
  },
  privacyLabel: () => ({ tone: 'zinc', label: 'OpenRouter', title: t('privacy.openrouterTitle') })
};
