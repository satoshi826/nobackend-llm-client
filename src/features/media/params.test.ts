// docs/principles.md §4, "What a provider's API can be asked for, the user can ask for": every image and video
// provider's parameter list covers what its requests carry (offered or set by the app), and each parameter it offers
// or sets is carried by some request. The requests are made through the providers themselves, with every option set
import { describe, expect, it } from 'vitest';
import type { Transport } from '../../lib/providers/types';
import { PRESETS } from '../../lib/providers/registry';
import { checkParams } from '../../lib/providers/param-check';
import type { ImageParams, VideoParams } from './records';
import type { ImageModelInfo } from './image/providers/common';
import type { ImageProvider } from './image/providers/types';
import type { CallContext } from './api';
import { veniceImageProvider } from './image/providers/venice';
import { openrouterImageProvider } from './image/providers/openrouter';
import { geminiImageProvider } from './image/providers/gemini';
import { openaiImageProvider } from './image/providers/openai';
import { deepinfraImageProvider, nanogptImageProvider, togetherImageProvider } from './image/providers/hosts';
import type { VideoModelInfo, VideoProvider } from './video/providers/types';
import { veniceVideoProvider } from './video/providers/venice';
import { openrouterVideoProvider } from './video/providers/openrouter';
import { geminiVideoProvider } from './video/providers/gemini';

const B64 = 'aGk=';
/** One answer every provider reads what it needs from: images, a job, a finished interaction */
const ANSWER = {
  data: [{ b64_json: B64 }],
  images: [B64],
  candidates: [{ content: { parts: [{ inlineData: { data: B64, mimeType: 'image/png' } }] } }],
  id: 'job-1',
  queue_id: 'queue-1',
  quote: 1,
  status: 'PROCESSING',
  steps: [{ content: [{ type: 'video', data: B64, mime_type: 'video/mp4' }] }]
};

/** A transport that answers every request with ANSWER and keeps the JSON bodies it was sent */
function recorder(): { transport: Transport; bodies: unknown[] } {
  const bodies: unknown[] = [];
  const transport: Transport = {
    async fetch(_url, init) {
      if (typeof init.body === 'string') bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify(ANSWER), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
  };
  return { transport, bodies };
}

/** Every connection setting on */
const SETTINGS = Object.fromEntries(Object.values(PRESETS).flatMap((p) => (p.settings ?? []).map((x) => [x.key, true])));
const png = () => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' });

/** A model that takes everything an image model can */
function imageModel(providerId: string, id: string, o: Partial<ImageModelInfo> = {}): ImageModelInfo {
  return {
    providerId,
    id,
    name: id,
    privacy: 'unknown',
    traits: [],
    promptStyle: 'natural',
    constraints: { sizes: [{ id: '16:9 2K', aspect: '16:9', tier: '2K' }], defaultSize: '16:9 2K' },
    pricing: {},
    references: { content: { max: 4, strength: true }, style: { max: 2, strength: true } },
    options: ['seed', 'negativePrompt', 'styles', 'enhance'],
    ...o
  };
}

const IMAGE: ImageParams = {
  op: 'generate',
  providerId: 'p',
  model: 'm',
  prompt: 'a cat',
  negativePrompt: 'dogs',
  size: '16:9 2K',
  variants: 2,
  style: 'Anime',
  seed: 5,
  enhancePrompt: true,
  safeMode: true,
  format: 'webp',
  strength: 0.5,
  styleStrength: 0.5,
  extra: { steps: 20, guidance: 5, quality: 'high', background: 'transparent', compression: 80, promptRewrite: false, moderation: 'low' }
};

/** The image providers, each with the model ids whose requests differ (sized by width and height, a sized Gemini) */
const IMAGE_PROVIDERS: [string, ImageProvider, ImageModelInfo[]][] = [
  ['venice', veniceImageProvider, [imageModel('venice', 'flux'), imageModel('venice', 'sdxl', { constraints: { sizes: [{ id: '16:9', aspect: '16:9' }], widthHeightDivisor: 8 } })]],
  ['openrouter', openrouterImageProvider, [imageModel('openrouter', 'a/b')]],
  ['gemini', geminiImageProvider, [imageModel('gemini', 'gemini-3-pro-image')]],
  ['openai', openaiImageProvider, [imageModel('openai', 'gpt-image-2'), imageModel('openai', 'gpt-image-2.6-sunburst')]],
  ['nanogpt', nanogptImageProvider, [imageModel('nanogpt', 'n')]],
  ['deepinfra', deepinfraImageProvider, [imageModel('deepinfra', 'd')]],
  ['together', togetherImageProvider, [imageModel('together', 't')]]
];

describe("each image provider's parameter list", () => {
  for (const [id, provider, models] of IMAGE_PROVIDERS) {
    it(`${id}: covers what its requests carry, and carries what it offers or sets`, async () => {
      const { transport, bodies } = recorder();
      const c: CallContext = { config: { id, baseUrl: 'https://p.test/v1' }, settings: SETTINGS, auth: undefined, transport };
      const refs = (role: 'content' | 'style', n: number) => Array.from({ length: n }, () => ({ image: png(), role }));
      for (const m of models) {
        const p = { ...IMAGE, providerId: id, model: m.id };
        for (const r of [[], refs('content', 1), refs('content', 2), refs('style', 1)]) await provider.generate(p, m, c, r);
      }
      if (provider.upscale) await provider.upscale(png(), 2, c);
      if (provider.removeBackground) await provider.removeBackground(png(), c);
      const { unlisted, unsent } = checkParams(provider.params, bodies);
      expect(unlisted, 'sent, but neither offered nor set in the list').toEqual([]);
      expect(unsent, 'offered or set in the list, but never sent').toEqual([]);
    });
  }
});

/** A model that takes everything a video model can */
const videoModel = (providerId: string, id: string): VideoModelInfo => ({
  providerId,
  id,
  name: id,
  privacy: 'unknown',
  input: 'either',
  durations: [5],
  resolutions: ['720p'],
  aspects: ['16:9'],
  audio: 'optional',
  lastFrame: true,
  seed: true,
  negativePrompt: true
});
const VIDEO: VideoParams = { providerId: 'p', model: 'm', prompt: 'a cat', duration: 5, resolution: '720p', aspectRatio: '16:9', audio: true, seed: 3, negativePrompt: 'blur' };

const VIDEO_PROVIDERS: [string, VideoProvider][] = [
  ['venice', veniceVideoProvider],
  ['openrouter', openrouterVideoProvider],
  ['gemini', geminiVideoProvider]
];

describe("each video provider's parameter list", () => {
  for (const [id, provider] of VIDEO_PROVIDERS) {
    it(`${id}: covers what its requests carry, and carries what it offers or sets`, async () => {
      const { transport, bodies } = recorder();
      const c: CallContext = { config: { id, baseUrl: 'https://p.test/v1' }, settings: SETTINGS, auth: undefined, transport };
      const m = videoModel(id, 'v');
      const p = { ...VIDEO, providerId: id, model: m.id };
      await provider.quote(p, m, c);
      for (const frames of [{ first: null }, { first: png(), last: png() }]) {
        const job = await provider.start(p, m, frames, c);
        if ('id' in job && provider.check) await provider.check(job, c);
      }
      const { unlisted, unsent } = checkParams(provider.params, bodies);
      expect(unlisted, 'sent, but neither offered nor set in the list').toEqual([]);
      expect(unsent, 'offered or set in the list, but never sent').toEqual([]);
    });
  }
});
