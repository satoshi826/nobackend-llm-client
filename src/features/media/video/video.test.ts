import { afterEach, assert, describe, expect, it, vi } from 'vitest';
import type { VideoParams } from '../records';
import type { Transport } from '../../../lib/providers/types';
import { mapVeniceVideoModel, veniceVideoBody, veniceVideoProvider } from './providers/venice';
import { mapOpenRouterVideoModel, openRouterVideoBody, openrouterVideoProvider, perSecondFromSkus } from './providers/openrouter';
import { GEMINI_VIDEO_MODELS, geminiVideoBody, geminiVideoProvider, videoOf } from './providers/gemini';
import { isDone, perSecondFor } from './providers/types';
import { MediaApiError, type CallContext } from '../api';
import { fieldsOf, listOf } from '../../../lib/parse';

const params = (o: Partial<VideoParams> = {}): VideoParams => ({ providerId: 'venice', model: 'm', prompt: 'a cat', duration: 5, ...o });

/** A transport that answers from a list of handlers in order, recording what was asked */
function fakeTransport(answers: ((url: string, init?: RequestInit) => Response)[]): Transport & { calls: { url: string; body: Record<string, unknown>; auth: boolean }[] } {
  const calls: { url: string; body: Record<string, unknown>; auth: boolean }[] = [];
  return {
    calls,
    async fetch(url, init, auth) {
      calls.push({ url, body: fieldsOf(typeof init?.body === 'string' ? JSON.parse(init.body) : undefined), auth: !!auth });
      const next = answers.shift();
      if (!next) throw new Error(`unexpected request ${url}`);
      return next(url, init);
    }
  };
}
const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const mp4 = () => () => new Response(new Blob([new Uint8Array([0, 0, 0, 24])]), { status: 200, headers: { 'Content-Type': 'video/mp4' } });
const ctx = (transport: Transport, baseUrl: string): CallContext => ({ config: { id: 'x', baseUrl }, settings: {}, auth: { keyId: 'x' }, transport });

afterEach(() => vi.unstubAllGlobals());

describe('Venice video', () => {
  it('reads text-to-video and image-to-video models and leaves the rest out', () => {
    const t2v = mapVeniceVideoModel({ id: 'wan-t2v', model_spec: { name: 'Wan', privacy: 'private', constraints: { model_type: 'text-to-video', durations: ['5s', '10s'], resolutions: ['720p'], aspect_ratios: ['16:9'], audio: true, audio_configurable: true } } });
    expect(t2v).toMatchObject({ id: 'wan-t2v', input: 'text', durations: [5, 10], audio: 'optional', privacy: 'private' });
    expect(mapVeniceVideoModel({ id: 'i2v', model_spec: { constraints: { model_type: 'image-to-video', audio: true } } })).toMatchObject({ input: 'image', audio: 'always' });
    expect(mapVeniceVideoModel({ id: 'edit', model_spec: { constraints: { model_type: 'video' } } })).toBeNull();
  });

  it('sends the length as "5s" and sound only to models where it is a choice', () => {
    const m = mapVeniceVideoModel({ id: 'm', model_spec: { constraints: { model_type: 'text-to-video', audio: true, audio_configurable: true } } })!;
    expect(veniceVideoBody(params({ resolution: '720p', aspectRatio: '16:9', audio: false }), m)).toEqual({ model: 'm', duration: '5s', resolution: '720p', aspect_ratio: '16:9', audio: false });
    expect(veniceVideoBody(params(), { ...m, audio: 'always' })).not.toHaveProperty('audio');
  });

  it('queues, reports progress, then takes the MP4 and deletes the copy at Venice', async () => {
    const tr = fakeTransport([
      json({ model: 'm', queue_id: 'q1' }),
      json({ status: 'PROCESSING', average_execution_time: 100000, execution_duration: 50000 }),
      mp4(),
      json({ success: true })
    ]);
    const c = ctx(tr, 'https://api.venice.ai/api/v1');
    const job = await veniceVideoProvider.start(params(), undefined, { first: new Blob(['png'], { type: 'image/png' }) }, c);
    expect(job).toEqual({ id: 'q1' });
    expect(tr.calls[0]!.body.image_url).toMatch(/^data:image\/png;base64,/);
    expect(await veniceVideoProvider.check!({ id: 'q1' }, c)).toEqual({ progress: 0.5 });
    const done = await veniceVideoProvider.check!({ id: 'q1' }, c);
    expect(isDone(done) && done.video.size).toBe(4);
    await Promise.resolve();
    expect(tr.calls.at(-1)).toMatchObject({ url: 'https://api.venice.ai/api/v1/video/complete', body: { queue_id: 'q1' }, auth: true });
  });

  it('fetches a one-time download address without the key once retrieve says COMPLETED', async () => {
    const fetched: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      fetched.push(url);
      expect(init.credentials).toBe('omit');
      return new Response(new Blob([new Uint8Array(8)]), { headers: { 'Content-Type': 'video/mp4' } });
    });
    const tr = fakeTransport([json({ model: 'm', queue_id: 'q2', download_url: 'https://private-share.venice.ai/v1/share/read/x' }), json({ status: 'COMPLETED' })]);
    const c = ctx(tr, 'https://api.venice.ai/api/v1');
    const job = await veniceVideoProvider.start(params(), undefined, { first: null }, c);
    expect(job).toEqual({ id: 'q2', downloadUrl: 'https://private-share.venice.ai/v1/share/read/x' });
    if (isDone(job)) throw new Error('done at once');
    const done = await veniceVideoProvider.check!(job, c);
    expect(isDone(done) && done.video.size).toBe(8);
    expect(fetched).toEqual(['https://private-share.venice.ai/v1/share/read/x']);
  });

  it('turns a content-policy rejection into one that names the suggested model', async () => {
    const c = ctx(fakeTransport([json({ error: { message: 'no', type: 'provider_content_policy', recommended_model: 'wan-2-7' } }, 422)]), 'https://api.venice.ai/api/v1');
    const e = await veniceVideoProvider.check!({ id: 'q' }, c).catch((x: unknown) => x);
    assert(e instanceof MediaApiError);
    expect(e.suggestion).toEqual({ model: 'wan-2-7' });
  });
});

describe('Venice video: a last frame', () => {
  it('goes to the models whose names say they make the way to one, after a first frame', async () => {
    const model = (id: string) => mapVeniceVideoModel({ id, model_spec: { constraints: { model_type: 'image-to-video', durations: ['5s'] } } })!;
    expect(model('pixverse-c1-transition').lastFrame).toBe(true);
    expect(model('flux-3-first-last-frame-to-video').lastFrame).toBe(true);
    expect(model('wan-3-0-image-to-video')).not.toHaveProperty('lastFrame');
    const tr = fakeTransport([json({ queue_id: 'q' })]);
    await veniceVideoProvider.start(params(), model('pixverse-c1-transition'), { first: new Blob(['a'], { type: 'image/png' }), last: new Blob(['b'], { type: 'image/png' }) }, ctx(tr, 'https://api.venice.ai/api/v1'));
    expect(tr.calls[0]!.body.end_image_url).toMatch(/^data:image\/png;base64,/);
  });
});

describe("OpenRouter videos follow the connection's routing", () => {
  it('deny data collection always; the routing settings video endpoints do not take are left out', async () => {
    const tr = fakeTransport([json({ id: 'j1' })]);
    await openrouterVideoProvider.start(params({ providerId: 'openrouter' }), undefined, { first: null }, { ...ctx(tr, 'https://openrouter.ai/api/v1'), settings: { noLowBits: true, cheapest: true } });
    expect(tr.calls[0]!.body.provider).toEqual({ data_collection: 'deny' });
    // No video endpoint keeps no data: OpenRouter refuses the video rather than the setting being dropped
    const zdr = fakeTransport([json({ id: 'j2' })]);
    await openrouterVideoProvider.start(params({ providerId: 'openrouter' }), undefined, { first: null }, { ...ctx(zdr, 'https://openrouter.ai/api/v1'), settings: { zdr: true } });
    expect(zdr.calls[0]!.body.provider).toEqual({ data_collection: 'deny', zdr: true });
  });
});

describe('OpenRouter video', () => {
  it('reads per-second prices from pricing_skus (dollars, cents, by resolution and sound)', () => {
    expect(perSecondFromSkus({ duration_seconds_with_audio: '0.40', duration_seconds_without_audio_4k: '0.30', duration_seconds_720p: '0.10', cents_per_video_output_second_1080p: '5', video_tokens: '0.000001' })).toEqual({
      '|audio': 0.4,
      '4k|silent': 0.3,
      '720p|': 0.1,
      '1080p|': 0.05
    });
    expect(perSecondFromSkus({ video_tokens: '1' })).toBeUndefined();
  });

  it('prices a request from the closest entry', () => {
    const m = mapOpenRouterVideoModel({ id: 'veo', supported_frame_images: ['first_frame'], generate_audio: true, pricing_skus: { duration_seconds_with_audio: '0.40', duration_seconds_without_audio: '0.20', duration_seconds_with_audio_4k: '0.60' } })!;
    expect(m).toMatchObject({ input: 'either', audio: 'optional' });
    expect(perSecondFor(m, '4K', true)).toBe(0.6);
    expect(perSecondFor(m, '1080p', false)).toBe(0.2);
    expect(mapOpenRouterVideoModel({ id: 'wan', generate_audio: false })).toMatchObject({ input: 'text', audio: 'none' });
  });

  it('offers a model that needs a picture for a first frame alone, and leaves out one that needs what the app does not send', () => {
    const inputOf = (required_input_modalities: string[], supported_frame_images: string[] = []) => mapOpenRouterVideoModel({ id: 'm', required_input_modalities, supported_frame_images })?.input;
    expect(inputOf(['text'], ['first_frame'])).toBe('either');
    expect(inputOf([])).toBe('text');
    expect(inputOf(['image'], ['first_frame'])).toBe('image');
    // A reference picture is not a first frame
    expect(inputOf(['text', 'image'])).toBeUndefined();
    expect(inputOf(['video'], ['first_frame'])).toBeUndefined();
    expect(inputOf(['image', 'audio'], ['first_frame'])).toBeUndefined();
  });

  it('sends the first frame as a data: URL and the sound choice explicitly', () => {
    const m = mapOpenRouterVideoModel({ id: 'veo', pricing_skus: { duration_seconds_with_audio: '1', duration_seconds_without_audio: '1' } })!;
    expect(openRouterVideoBody(params({ audio: false }), m, 'data:image/png;base64,AA')).toMatchObject({
      duration: 5,
      generate_audio: false,
      frame_images: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA' }, frame_type: 'first_frame' }]
    });
  });

  it('sends a last frame, a seed and Veo\'s negative prompt to the models the list says take them, and to no other', async () => {
    const veo = mapOpenRouterVideoModel({
      id: 'google/veo-3.1',
      supported_frame_images: ['first_frame', 'last_frame'],
      seed: true,
      allowed_passthrough_parameters: ['personGeneration', 'negativePrompt']
    })!;
    expect(veo).toMatchObject({ lastFrame: true, seed: true, negativePrompt: true });
    const other = mapOpenRouterVideoModel({ id: 'x-ai/grok-imagine-video', supported_frame_images: ['first_frame'], seed: null })!;
    expect(other).not.toHaveProperty('lastFrame');
    expect(other).not.toHaveProperty('seed');
    const p = params({ providerId: 'openrouter', seed: 9, negativePrompt: 'blur' });
    const send = async (m: typeof veo) => {
      const tr = fakeTransport([json({ id: 'j1' })]);
      await openrouterVideoProvider.start(p, m, { first: new Blob(['a'], { type: 'image/png' }), last: new Blob(['b'], { type: 'image/png' }) }, ctx(tr, 'https://openrouter.ai/api/v1'));
      return tr.calls[0]!.body;
    };
    const body = await send(veo);
    expect(listOf(body.frame_images).map((f) => fieldsOf(f).frame_type)).toEqual(['first_frame', 'last_frame']);
    expect(body).toMatchObject({ seed: 9, provider: { data_collection: 'deny', options: { 'google-vertex': { parameters: { negativePrompt: 'blur' } } } } });
    const plain = await send(other);
    expect(plain.frame_images).toHaveLength(1);
    expect(plain).not.toHaveProperty('seed');
    expect(plain.provider).toEqual({ data_collection: 'deny' });
  });

  it('waits while generating, then fetches the content with the reported cost', async () => {
    const tr = fakeTransport([json({ id: 'j1', status: 'in_progress', progress: 40 }), json({ id: 'j1', status: 'completed', usage: { cost: 0.48 } }), mp4()]);
    const c = ctx(tr, 'https://openrouter.ai/api/v1');
    expect(await openrouterVideoProvider.check!({ id: 'j1' }, c)).toEqual({ progress: 0.4 });
    const done = await openrouterVideoProvider.check!({ id: 'j1' }, c);
    expect(isDone(done) && done.costUsd).toBe(0.48);
    expect(tr.calls.at(-1)?.url).toBe('https://openrouter.ai/api/v1/videos/j1/content?index=0');
  });

  it('reports a failed job, with the provider’s reason in the details', async () => {
    const c = ctx(fakeTransport([json({ id: 'j', status: 'failed', error: 'Content policy violation' })]), 'https://openrouter.ai/api/v1');
    await expect(openrouterVideoProvider.check!({ id: 'j' }, c)).rejects.toMatchObject({ error: { kind: 'server', detail: 'Content policy violation' } });
  });
});

describe('Gemini video', () => {
  it('asks for the video in one request, with a first frame as inline data', () => {
    expect(geminiVideoBody(params({ model: 'gemini-omni-1.2-flash', resolution: '720p', aspectRatio: '9:16' }))).toEqual({
      model: 'gemini-omni-1.2-flash',
      input: 'a cat',
      response_format: { type: 'video', duration: '5s', resolution: '720p', aspect_ratio: '9:16' },
      store: false
    });
    expect(geminiVideoBody(params(), { mime: 'image/png', data: 'AA' }).input).toEqual([{ type: 'image', data: 'AA', mime_type: 'image/png' }, { type: 'text', text: 'a cat' }]);
  });

  it('finds the video in the answer and prices it from the table', async () => {
    expect(videoOf({ steps: [{ type: 'thought' }, { type: 'model_output', content: [{ type: 'video', mime_type: 'video/mp4', data: 'AAAA' }] }] })).toEqual({ data: 'AAAA', uri: undefined, mime: 'video/mp4' });
    const [m] = GEMINI_VIDEO_MODELS();
    expect(await geminiVideoProvider.quote(params({ duration: 10, resolution: '720p' }), m, ctx(fakeTransport([]), ''))).toBeCloseTo(0.7);
    const c = ctx(fakeTransport([json({ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'video', mime_type: 'video/mp4', data: btoa('abcd') }] }] })]), 'https://generativelanguage.googleapis.com/v1beta');
    const done = await geminiVideoProvider.start(params(), m, { first: null }, c);
    expect(isDone(done) && done.video.type).toBe('video/mp4');
  });
});
