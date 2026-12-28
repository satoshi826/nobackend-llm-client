// Venice image API (https://docs.venice.ai/api-reference/endpoint/image/generate and friends).
// Requests that need the key go through the transport with an AuthRef (the vault attaches the key).
// Images come back as base64 / raw bytes, so no new host has to be allowed by the CSP.
import { joinUrl } from '../../../../lib/providers/send';
import { detailOf } from '../../../../lib/providers/errors';
import { base64ToBlob, blobToBase64 } from '../../../../lib/base64';
import type { ImageParams } from '../../records';
import { ProviderFailure } from '../../../../lib/providers/errors';
import { fetchModelList, getJson, MediaApiError, send as sendTo, type CallContext } from '../../api';
import { timeOf } from '../../../../lib/providers/presets/hosts';
import { fieldsOf, finiteOf, listOf, stringOf, stringsOf } from '../../../../lib/parse';
import type { ImageProvider, SentReference } from './types';
import { perImage, promptStyleOf, sizeGrid, sizeOf, type ExtraParam, type ImageModelInfo, MODEL_MARKS, type ModelMark } from './common';
import { ASPECTS } from '../settings';
import { t } from '../messages';

const usd = (x: unknown): number | undefined => finiteOf(fieldsOf(x).usd);

/** USD by key, out of an object of { usd } entries (those without a price left out) */
function prices(x: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(fieldsOf(x))) {
    const n = usd(v);
    if (n !== undefined) out[k] = n;
  }
  return out;
}

/**
 * The settings of its own a Venice model publishes: its steps (image models; /image/multi-edit takes none), its
 * quality levels with their prices by resolution, a transparent background, and its prompt optimization step
 */
function veniceExtras(spec: Record<string, unknown>, edit: boolean): ExtraParam[] {
  const c = fieldsOf(spec.constraints);
  const out: ExtraParam[] = [];
  const steps = fieldsOf(c.steps);
  const [max, def] = [finiteOf(steps.max), finiteOf(steps.default)];
  if (!edit && max !== undefined && max > 1 && def !== undefined) out.push({ key: 'steps', kind: 'range', min: 1, max, step: 1, default: def });
  const qualities = stringsOf(c.qualities);
  if (qualities.length > 1) {
    const byQuality: Record<string, Record<string, number>> = {};
    for (const [tier, tierPrices] of Object.entries(fieldsOf(fieldsOf(spec.pricing).quality)))
      for (const [q, n] of Object.entries(prices(tierPrices))) (byQuality[q] ??= {})[tier] = n;
    const defaultQuality = stringOf(c.defaultQuality);
    out.push({
      key: 'quality',
      kind: 'choice',
      values: qualities,
      ...(defaultQuality !== undefined && qualities.includes(defaultQuality) ? { default: defaultQuality } : {}),
      ...(Object.keys(byQuality).length ? { prices: byQuality } : {})
    });
  }
  if (c.supportsTransparentBackground) out.push({ key: 'background', kind: 'choice', values: ['transparent'] });
  if (spec.supportsOptimizePromptThinking) out.push({ key: 'promptRewrite', kind: 'switch', default: true });
  return out;
}

/** The request's own settings in both endpoints' words (steps only where the endpoint takes them) */
function extrasBody(p: ImageParams, steps: boolean): Record<string, unknown> {
  const x = p.extra ?? {};
  return {
    ...(steps && x.steps !== undefined ? { steps: x.steps } : {}),
    ...(x.quality ? { quality: x.quality } : {}),
    ...(x.background === 'transparent' ? { transparent_background: true } : {}),
    ...(x.promptRewrite === false ? { disable_prompt_optimization_thinking: true } : {})
  };
}

/** What Venice's list marks a model as: its traits, and the set of its own recommendations */
function marksOf(spec: Record<string, unknown>): ModelMark[] | undefined {
  const traits = stringsOf(spec.traits);
  const marks = MODEL_MARKS.filter((m) => traits.includes(m.replace(' ', '_')) || (m === 'recommended' && stringsOf(spec.model_sets).includes('venice_recommendations')));
  return marks.length ? marks : undefined;
}

/**
 * A model of either list: image models (type image) make images from text, some with style references; edit models
 * (type inpaint) make one from the images given, the first as the base (/image/multi-edit)
 */
export function mapImageModel(raw: unknown, providerId = 'venice'): ImageModelInfo | null {
  const r = fieldsOf(raw);
  const id = stringOf(r.id);
  if (!id) return null;
  const spec = fieldsOf(r.model_spec);
  const c = fieldsOf(spec.constraints);
  const p = fieldsOf(spec.pricing);
  const edit = r.type === 'inpaint';
  const resolutionPrices = prices(p.resolutions);
  // Models with aspect ratios take aspect_ratio (and a resolution); the others take width / height
  const listed = stringsOf(c.aspectRatios);
  const aspects = listed.length ? listed : undefined;
  const tiers = aspects ? stringsOf(c.resolutions) : [];
  // An edit model that can take its shape from the first image does so by default
  const defaultAspect = stringOf(c.defaultAspectRatio) || (edit && aspects?.includes('auto') ? 'auto' : (aspects ?? ASPECTS)[0]);
  const defaultResolution = stringOf(c.defaultResolution);
  const defaultTier = defaultResolution !== undefined && tiers.includes(defaultResolution) ? defaultResolution : tiers[0];
  const name = stringOf(spec.name) ?? id;
  const inputImages = fieldsOf(p.inputImages);
  const additional = usd(inputImages.additional);
  const extra = additional !== undefined ? { usd: additional, included: finiteOf(inputImages.included) ?? 0 } : undefined;
  const count = (n: unknown, fallback: number) => (typeof n === 'number' && n > 0 ? n : fallback);
  const extras = veniceExtras(spec, edit);
  return {
    providerId,
    id,
    name,
    privacy: spec.privacy === 'private' ? 'private' : spec.privacy === 'anonymized' ? 'anonymized' : 'unknown',
    traits: stringsOf(spec.traits),
    marks: marksOf(spec),
    releasedAt: timeOf(r.created),
    ...promptStyleOf(name, stringOf(spec.description)),
    ...(typeof c.promptCharacterLimit === 'number' && c.promptCharacterLimit > 0 ? { promptLimit: c.promptCharacterLimit } : {}),
    constraints: {
      widthHeightDivisor: aspects ? undefined : (finiteOf(c.widthHeightDivisor) ?? 8),
      sizes: sizeGrid(aspects ?? ASPECTS, tiers, (_a, tier) => (tier ? resolutionPrices[tier] : undefined)),
      defaultSize: defaultTier ? `${defaultAspect} ${defaultTier}` : defaultAspect,
      tierLabel: 'resolution'
    },
    pricing: { generation: usd(edit ? p.inpaint : p.generation), ...(extra ? { perReference: extra } : {}) },
    // An edit model makes one image a request (several are asked for in parallel)
    ...(edit
      ? { references: { content: { max: count(c.maxInputImages, c.combineImages === false ? 1 : 3), required: true as const } }, options: ['enhance' as const] }
      : {
          options: ['seed', 'negativePrompt', 'styles', 'enhance'],
          ...(spec.supportsStyleReferences ? { references: { style: { max: count(c.maxStyleReferences, 1), ...(c.supportsStyleReferenceStrength ? { strength: true as const } : {}) } } } : {})
        }),
    ...(extras.length ? { extras } : {}),
    offline: !!spec.offline
  };
}

/** width/height for an aspect ratio: long edge 1024 (exact-canvas models allow at most 1280 per side), rounded to the divisor */
export function sizeFor(aspect: string, divisor = 8): { width: number; height: number } {
  const [w, h] = aspect.split(':').map(Number);
  if (!w || !h) return { width: 1024, height: 1024 };
  const long = 1024;
  const round = (n: number) => Math.max(divisor, Math.round(n / divisor) * divisor);
  return w >= h ? { width: round(long), height: round((long * h) / w) } : { width: round((long * w) / h), height: round(long) };
}

/** Estimated USD of an upscale (Venice's price list; background removal has none) */
export function veniceEditCost(p: ImageParams): number | undefined {
  return p.op === 'upscale' ? (p.scale === 4 ? 0.08 : 0.02) : undefined;
}

/** /image/generate. styles: style references (base64), with the request's strength where the model takes it */
export function buildGenerateBody(p: ImageParams, m: ImageModelInfo | undefined, styles: string[] = []): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: p.model,
    prompt: p.prompt,
    variants: Math.min(4, Math.max(1, p.variants)),
    format: p.format,
    safe_mode: p.safeMode,
    return_binary: false,
    embed_exif_metadata: false,
    // Venice may still keep the watermark on some images (its API reference)
    hide_watermark: true,
    ...extrasBody(p, true)
  };
  if (p.negativePrompt?.trim()) body.negative_prompt = p.negativePrompt.trim();
  if (p.style) body.style_preset = p.style;
  if (p.seed !== undefined) body.seed = p.seed;
  if (p.enhancePrompt) body.enhance_prompt = true;
  const size = sizeOf(m, p);
  const aspect = size?.aspect ?? p.aspectRatio ?? '1:1';
  if (m && m.constraints.widthHeightDivisor === undefined) {
    // Models with aspect ratios (some reject width/height)
    body.aspect_ratio = aspect;
    if (size?.tier) body.resolution = size.tier;
  } else {
    Object.assign(body, sizeFor(aspect, m?.constraints.widthHeightDivisor ?? 8));
  }
  const strength = m?.references?.style?.strength ? { strength: p.styleStrength ?? 0.5 } : {};
  if (styles.length) body.style_references = styles.map((image) => ({ image, ...strength }));
  return body;
}

/** /image/multi-edit: one image from the images given (base64, the first as the base) and the prompt */
export function buildMultiEditBody(p: ImageParams, m: ImageModelInfo | undefined, images: string[]): Record<string, unknown> {
  const body: Record<string, unknown> = { modelId: p.model, prompt: p.prompt, images, safe_mode: p.safeMode, output_format: p.format, ...extrasBody(p, false) };
  const size = sizeOf(m, p);
  // 'auto' (or none) takes the shape of the first image
  if (size?.aspect && size.aspect !== 'auto') body.aspect_ratio = size.aspect;
  if (size?.tier) body.resolution = size.tier;
  if (p.enhancePrompt) body.enhance_prompt = true;
  return body;
}

/** A 422 is a content-policy rejection, with the prompt and model Venice may suggest instead */
function policyError(status: number, body: unknown): MediaApiError | undefined {
  if (status !== 422) return undefined;
  const b = fieldsOf(body);
  const prompt = stringOf(b.suggested_prompt) || undefined;
  const model = stringOf(b.recommended_model) || undefined;
  return new MediaApiError({ kind: 'content-policy', status: 422, message: t('err.policy'), detail: detailOf(stringOf(b.error)) }, prompt || model ? { prompt, model } : undefined);
}

const send = (c: CallContext, path: string, init: RequestInit) => sendTo(c, joinUrl(c.config.baseUrl, path), init, policyError);
/** A JSON POST; the edit endpoints answer with image bytes */
const post = (body: unknown, signal?: AbortSignal): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, image/*' }, body: JSON.stringify(body), signal });

const MIME = { webp: 'image/webp', png: 'image/png', jpeg: 'image/jpeg' } as const;

/** Endpoints that take one image and return raw image bytes */
async function imageToImage(c: CallContext, path: string, body: Record<string, unknown>): Promise<Blob> {
  const res = await send(c, path, post(body, c.signal));
  const type = res.headers.get('content-type') ?? '';
  if (type.includes('application/json')) {
    // Some endpoints may answer JSON with base64 images
    const data = fieldsOf(await res.json());
    const b64 = Array.isArray(data.images) ? listOf(data.images)[0] : data.image;
    if (typeof b64 !== 'string') throw new ProviderFailure({ kind: 'server', message: t('err.noImage') });
    return base64ToBlob(b64, 'image/png');
  }
  return new Blob([await res.arrayBuffer()], { type: type.startsWith('image/') ? type : 'image/png' });
}

/** Venice as an image provider (generate, from references too, plus upscale and background removal) */
export const veniceImageProvider: ImageProvider = {
  params: {
    model: { auto: 'the chosen model' },
    modelId: { auto: 'the chosen model (image/multi-edit)' },
    prompt: { auto: 'the prompt' },
    variants: { offered: 'the number of images, up to 4' },
    format: { offered: 'the format chosen' },
    output_format: { offered: 'the format chosen (image/multi-edit)' },
    safe_mode: { offered: "image mode's setting" },
    return_binary: { auto: 'false: several images come in one answer' },
    embed_exif_metadata: { auto: 'false: the app writes its own metadata' },
    hide_watermark: { auto: 'true' },
    aspect_ratio: { offered: 'the aspect ratios the model list gives' },
    resolution: { offered: 'the resolutions the model list gives' },
    width: { offered: 'the size by aspect ratio, for the models the list sizes by width and height' },
    height: { offered: 'the size by aspect ratio, for the models the list sizes by width and height' },
    steps: { offered: 'the range the model list gives' },
    quality: { offered: 'the levels the model list gives' },
    transparent_background: { offered: 'the models the list says can' },
    disable_prompt_optimization_thinking: { offered: 'the models the list says optimize the prompt' },
    negative_prompt: { offered: "image mode's negative prompt" },
    style_preset: { offered: 'the styles Venice lists' },
    seed: { offered: "image mode's seed" },
    enhance_prompt: { offered: "image mode's setting" },
    style_references: { offered: 'style references, as many as the model list says, with a strength where it says' },
    images: { offered: 'the images an edit model makes one from' },
    image: { auto: 'the image to upscale or take the background from' },
    scale: { offered: '2 or 4 times' },
    creativity: { out: 'not yet offered: how much detail the upscaler adds' },
    cfg_scale: { out: "neither the docs nor the model list give its default or the models that take it: a control would start at a value that is not the model's" },
    lora_strength: { out: 'the model list does not say which models use LoRAs' },
    enable_web_search: { out: 'not yet offered' }
  },
  async listModels(c) {
    const lists = await Promise.all(['image', 'inpaint'].map((type) => fetchModelList(c, joinUrl(c.config.baseUrl, `models?type=${type}`), (r) => (fieldsOf(r).type === type ? mapImageModel(r, c.config.id) : null))));
    return lists.flat().filter((m) => !m.offline);
  },
  async listStyles(c) {
    return stringsOf(fieldsOf(await getJson(c, joinUrl(c.config.baseUrl, 'image/styles'))).data);
  },
  async generate(p, m, c, refs = []) {
    const of = (role: SentReference['role']) => Promise.all(refs.filter((r) => r.role === role).map((r) => blobToBase64(r.image)));
    const content = await of('content');
    // An edit model makes one image a request
    if (content.length) {
      const images = await perImage(p.variants, () => imageToImage(c, 'image/multi-edit', buildMultiEditBody(p, m, content)));
      return { images };
    }
    const res = await send(c, 'image/generate', post(buildGenerateBody(p, m, await of('style')), c.signal));
    const data = fieldsOf(await res.json());
    const list = stringsOf(data.images);
    const enhanced = res.headers.get('x-venice-enhanced-prompt');
    let enhancedPrompt: string | undefined;
    try {
      enhancedPrompt = enhanced ? decodeURIComponent(enhanced) : undefined;
    } catch {
      enhancedPrompt = enhanced ?? undefined;
    }
    return {
      images: list.map((b64) => base64ToBlob(b64, MIME[p.format])),
      blurred: res.headers.get('x-venice-is-blurred') === 'true',
      violations: Number(res.headers.get('x-venice-content-violation-count') ?? data.content_policy_violation_count ?? 0) || 0,
      enhancedPrompt
    };
  },
  // Style references must be under 8 MB; a multi-edit request under 32 MiB (base64 is a third larger)
  referenceLimit: { bytes: 8_000_000, pixels: 16_777_216, minPixels: 65_536, total: 22_000_000 },
  upscale: async (source, scale, c) => imageToImage(c, 'image/upscale', { image: await blobToBase64(source), scale }),
  removeBackground: async (source, c) => imageToImage(c, 'image/background-remove', { image: await blobToBase64(source) }),
  editCost: veniceEditCost,
  privacyLabel: (m) =>
    m?.privacy === 'private'
      ? { tone: 'green', label: 'private', title: t('privacy.privateTitle') }
      : m?.privacy === 'anonymized'
        ? { tone: 'amber', label: t('privacy.relayed'), title: t('privacy.relayedTitle') }
        : { tone: 'zinc', label: 'Venice', title: t('privacy.unknownTitle') }
};
