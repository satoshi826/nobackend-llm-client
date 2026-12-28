// Venice video API (https://docs.venice.ai/api-reference/endpoint/video/queue and friends).
// - models: GET /models?type=video, no key. Text-to-video and image-to-video models are separate ids; the rest
//   (editing, upscaling, references) are left out
// - price: POST /video/quote, Venice's own price for the request
// - job: POST /video/queue → queue_id; POST /video/retrieve answers JSON while it runs, then the MP4 itself. Some
//   models instead hand out a one-time keyless download_url when queued (on private-share.venice.ai), fetched
//   without the key once retrieve says COMPLETED. After a download the media is deleted at Venice (/video/complete)
import { joinUrl } from '../../../../lib/providers/send';
import { plainTransport } from '../../../../lib/providers/transport';
import { blobToDataUrl } from '../../../../lib/base64';
import type { VideoParams } from '../../records';
import { ProviderFailure } from '../../../../lib/providers/errors';
import { fetchModelList, jsonPost, send } from '../../api';
import { fieldsOf, finiteOf, listOf, stringOf, stringsOf } from '../../../../lib/parse';
import { policyError, type VideoModelInfo, type VideoProvider } from './types';
import { t } from '../messages';

const INPUT: Record<string, VideoModelInfo['input']> = { 'text-to-video': 'text', 'image-to-video': 'image' };
/** "5s" → 5 */
const seconds = (x: unknown): number | undefined => {
  const n = typeof x === 'number' ? x : typeof x === 'string' ? Number(x.replace(/s$/, '')) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
};
/** Models that make the way from a first frame to a last one (the list has no field for it; their names and descriptions say so) */
const TO_LAST_FRAME = /first-last-frame|transition/;

export function mapVeniceVideoModel(raw: unknown, providerId = 'venice'): VideoModelInfo | null {
  const r = fieldsOf(raw);
  const spec = fieldsOf(r.model_spec);
  const c = fieldsOf(spec.constraints);
  const id = stringOf(r.id);
  const type = stringOf(c.model_type);
  const input = type !== undefined ? INPUT[type] : undefined;
  if (!id || !input) return null;
  return {
    providerId,
    id,
    name: stringOf(spec.name) ?? id,
    privacy: spec.privacy === 'private' ? 'private' : spec.privacy === 'anonymized' ? 'anonymized' : 'unknown',
    input,
    durations: listOf(c.durations).map(seconds).filter((n) => n !== undefined),
    resolutions: stringsOf(c.resolutions),
    aspects: stringsOf(c.aspect_ratios),
    audio: c.audio ? (c.audio_configurable ? 'optional' : 'always') : 'none',
    offline: !!spec.offline,
    ...(input === 'image' && TO_LAST_FRAME.test(id) ? { lastFrame: true } : {})
  };
}

/** The fieldsOf queue and quote share */
export function veniceVideoBody(p: VideoParams, m: VideoModelInfo | undefined): Record<string, unknown> {
  return {
    model: p.model,
    duration: `${p.duration}s`,
    ...(p.resolution ? { resolution: p.resolution } : {}),
    ...(p.aspectRatio ? { aspect_ratio: p.aspectRatio } : {}),
    ...(m?.audio === 'optional' ? { audio: !!p.audio } : {})
  };
}

/** 422 on queue: the prompt or the image was refused; on retrieve: the provider refused it (maybe with a model to try) */
const rejected = (status: number, body: unknown) => (status === 422 ? policyError(stringOf(fieldsOf(fieldsOf(body).error).recommended_model)) : undefined);

export const veniceVideoProvider: VideoProvider = {
  params: {
    model: { auto: 'the chosen model' },
    prompt: { auto: 'the prompt' },
    duration: { offered: 'the lengths the model list gives' },
    resolution: { offered: 'the resolutions the model list gives' },
    aspect_ratio: { offered: 'the aspect ratios the model list gives' },
    audio: { offered: 'sound, on the models the list says make it on request' },
    image_url: { offered: 'a first frame, for the image-to-video models' },
    queue_id: { auto: 'the job asked about' },
    end_image_url: { offered: 'a last frame, on the models whose names say they make the way to one (first-last-frame, transition): the list has no field for it' },
    negative_prompt: { out: 'neither the docs nor the model list say which models take it, and its changelog says it was disabled' },
    image_strength: { out: 'not yet offered' },
    hdr: { out: 'not yet offered' },
    draft: { out: 'not yet offered: a fast 480p draft (Seedance 2.5)' },
    keyframes: { out: 'not yet offered' },
    consents: { out: 'not yet offered: some Seedance models want three statements only the user can make' },
    reference_image_urls: { out: 'not yet offered' }
  },
  listModels: (c) => fetchModelList(c, joinUrl(c.config.baseUrl, 'models?type=video'), (r) => mapVeniceVideoModel(r, c.config.id)),
  quoteIsPrice: true,
  async quote(p, m, c) {
    const res = await send(c, joinUrl(c.config.baseUrl, 'video/quote'), jsonPost(veniceVideoBody(p, m), c.signal));
    const data: unknown = await res.json();
    return finiteOf(fieldsOf(data).quote);
  },
  async start(p, m, frames, c) {
    const body = {
      ...veniceVideoBody(p, m),
      prompt: p.prompt,
      ...(frames.first ? { image_url: await blobToDataUrl(frames.first) } : {}),
      ...(frames.first && frames.last && m?.lastFrame ? { end_image_url: await blobToDataUrl(frames.last) } : {})
    };
    const res = await send(c, joinUrl(c.config.baseUrl, 'video/queue'), jsonPost(body, c.signal), rejected);
    const data = fieldsOf(await res.json());
    const id = stringOf(data.queue_id);
    if (id === undefined) throw new ProviderFailure({ kind: 'server', message: t('err.noJob') });
    const downloadUrl = stringOf(data.download_url);
    return { id, ...(downloadUrl !== undefined ? { downloadUrl } : {}) };
  },
  pollSeconds: 5,
  async check(job, c) {
    const res = await send(c, joinUrl(c.config.baseUrl, 'video/retrieve'), { ...jsonPost({ queue_id: job.id }, c.signal), headers: { 'Content-Type': 'application/json' } }, rejected);
    if ((res.headers.get('content-type') ?? '').startsWith('video/')) {
      const video = await res.blob();
      // The copy at Venice is no longer needed (a failure leaves it to expire)
      void c.transport.fetch(joinUrl(c.config.baseUrl, 'video/complete'), jsonPost({ queue_id: job.id }), c.auth).catch(() => {});
      return { video };
    }
    const data = fieldsOf(await res.json());
    if (data.status === 'COMPLETED') {
      if (!job.downloadUrl) throw new ProviderFailure({ kind: 'server', message: t('err.noVideo') });
      // A keyless one-time address: fetched by the app itself, without the key
      const dl = await send({ transport: plainTransport, auth: undefined }, job.downloadUrl, { method: 'GET', signal: c.signal });
      return { video: await dl.blob() };
    }
    const avg = Number(data.average_execution_time);
    const ran = Number(data.execution_duration);
    return avg > 0 && ran >= 0 ? { progress: Math.min(0.95, ran / avg) } : {};
  },
  privacyLabel: (m) =>
    m?.privacy === 'private'
      ? { tone: 'green', label: t('privacy.private'), title: t('privacy.privateTitle') }
      : { tone: 'amber', label: t('privacy.anonymized'), title: t('privacy.anonymizedTitle') }
};
