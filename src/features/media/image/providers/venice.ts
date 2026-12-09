// Venice image API (https://docs.venice.ai/api-reference/endpoint/image/generate and friends).
// Requests that need the key go through the transport with an AuthRef (the vault attaches the key).
// Images come back as base64 / raw bytes, so no new host has to be allowed by the CSP.
import { joinUrl } from '../../../../lib/providers/openai-compatible';
import { detailOf } from '../../../../lib/providers/errors';
import { base64ToBlob, blobToBase64 } from '../../../../lib/base64';
import type { ImageParams } from '../../records';
import type { ImageCallContext, ImageProvider, SentReference } from './types';
import { ImageApiError, DEFAULT_ASPECTS, fetchModelList, perImage, promptStyleOf, sendImageRequest, sizeGrid, sizeOf, type ExtraParam, type ImageModelInfo } from './common';
import { t } from '../messages';

const usd = (x: any): number | undefined => (typeof x?.usd === 'number' ? x.usd : undefined);

/**
 * The settings of its own a Venice model publishes: its steps (image models; /image/multi-edit takes none), its
 * quality levels with their prices by resolution, a transparent background, and its prompt optimization step
 */
function veniceExtras(raw: any, edit: boolean): ExtraParam[] {
  const spec = raw.model_spec ?? {};
  const c = spec.constraints ?? {};
  const out: ExtraParam[] = [];
  const steps = c.steps ?? {};
  if (!edit && typeof steps.max === 'number' && steps.max > 1 && typeof steps.default === 'number') out.push({ key: 'steps', kind: 'range', min: 1, max: steps.max, step: 1, default: steps.default });
  const qualities: string[] = Array.isArray(c.qualities) ? c.qualities.map(String) : [];
  if (qualities.length > 1) {
    const prices: Record<string, Record<string, number>> = {};
    for (const [tier, byQuality] of Object.entries(spec.pricing?.quality ?? {}))
      for (const [q, v] of Object.entries(byQuality ?? {})) if (usd(v) !== undefined) (prices[q] ??= {})[tier] = usd(v)!;
    out.push({ key: 'quality', kind: 'choice', values: qualities, ...(qualities.includes(c.defaultQuality) ? { default: String(c.defaultQuality) } : {}), ...(Object.keys(prices).length ? { prices } : {}) });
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

/**
 * A model of either list: image models (type image) make images from text, some with style references; edit models
 * (type inpaint) make one from the images given, the first as the base (/image/multi-edit)
 */
export function mapImageModel(raw: any, providerId = 'venice'): ImageModelInfo | null {
  if (!raw?.id) return null;
  const spec = raw.model_spec ?? {};
  const c = spec.constraints ?? {};
  const p = spec.pricing ?? {};
  const edit = raw.type === 'inpaint';
  const resolutionPrices: Record<string, number> = {};
  if (p.resolutions && typeof p.resolutions === 'object') {
    for (const [k, v] of Object.entries(p.resolutions)) if (usd(v) !== undefined) resolutionPrices[k] = usd(v)!;
  }
  // Models with aspect ratios take aspect_ratio (and a resolution); the others take width / height
  const aspects: string[] | undefined = Array.isArray(c.aspectRatios) && c.aspectRatios.length ? c.aspectRatios.map(String) : undefined;
  const tiers: string[] = aspects && Array.isArray(c.resolutions) ? c.resolutions.map(String) : [];
  // An edit model that can take its shape from the first image does so by default
  const defaultAspect = (typeof c.defaultAspectRatio === 'string' && c.defaultAspectRatio) || (edit && aspects?.includes('auto') ? 'auto' : (aspects ?? DEFAULT_ASPECTS)[0]);
  const defaultTier = typeof c.defaultResolution === 'string' && tiers.includes(c.defaultResolution) ? c.defaultResolution : tiers[0];
  const name = String(spec.name ?? raw.id);
  const extra = p.inputImages && usd(p.inputImages.additional) !== undefined ? { usd: usd(p.inputImages.additional)!, included: Number(p.inputImages.included) || 0 } : undefined;
  const count = (n: unknown, fallback: number) => (typeof n === 'number' && n > 0 ? n : fallback);
  const extras = veniceExtras(raw, edit);
  return {
    providerId,
    id: String(raw.id),
    name,
    privacy: spec.privacy === 'private' ? 'private' : spec.privacy === 'anonymized' ? 'anonymized' : 'unknown',
    traits: Array.isArray(spec.traits) ? spec.traits.map(String) : [],
    ...promptStyleOf(name, typeof spec.description === 'string' ? spec.description : ''),
    ...(typeof c.promptCharacterLimit === 'number' && c.promptCharacterLimit > 0 ? { promptLimit: c.promptCharacterLimit } : {}),
    constraints: {
      widthHeightDivisor: aspects ? undefined : typeof c.widthHeightDivisor === 'number' ? c.widthHeightDivisor : 8,
      sizes: sizeGrid(aspects ?? DEFAULT_ASPECTS, tiers, (_a, tier) => (tier ? resolutionPrices[tier] : undefined)),
      defaultSize: defaultTier ? `${defaultAspect} ${defaultTier}` : defaultAspect,
      tierLabel: 'resolution'
    },
    pricing: { generation: usd(edit ? p.inpaint : p.generation), ...(extra ? { perReference: extra } : {}) },
    // An edit model makes one image a request (several are asked for in parallel)
    ...(edit
      ? { references: { content: { max: count(c.maxInputImages, c.combineImages === false ? 1 : 3), required: true as const } }, options: { seed: false, negativePrompt: false, styles: false, enhance: true } }
      : spec.supportsStyleReferences
        ? { references: { style: { max: count(c.maxStyleReferences, 1), ...(c.supportsStyleReferenceStrength ? { strength: true as const } : {}) } } }
        : {}),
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
function policyError(status: number, body: any): ImageApiError | undefined {
  if (status !== 422) return undefined;
  return new ImageApiError(
    { kind: 'content-policy', status: 422, message: t('err.policy'), detail: detailOf(typeof body?.error === 'string' ? body.error : undefined) },
    body && (body.suggested_prompt || body.recommended_model) ? { prompt: body.suggested_prompt || undefined, model: body.recommended_model || undefined } : undefined
  );
}

const send = (c: ImageCallContext, path: string, init: RequestInit) => sendImageRequest(c.transport, joinUrl(c.config.baseUrl, path), init, c.auth, policyError);
/** A JSON POST; the edit endpoints answer with image bytes */
const post = (body: unknown, signal?: AbortSignal): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, image/*' }, body: JSON.stringify(body), signal });

const MIME = { webp: 'image/webp', png: 'image/png', jpeg: 'image/jpeg' } as const;

/** Endpoints that take one image and return raw image bytes */
async function imageToImage(c: ImageCallContext, path: string, body: Record<string, unknown>): Promise<Blob> {
  const res = await send(c, path, post(body, c.signal));
  const type = res.headers.get('content-type') ?? '';
  if (type.includes('application/json')) {
    // Some endpoints may answer JSON with base64 images
    const data = await res.json();
    const b64 = Array.isArray(data?.images) ? data.images[0] : data?.image;
    if (typeof b64 !== 'string') throw new ImageApiError({ kind: 'server', message: t('err.noImage') });
    return base64ToBlob(b64, 'image/png');
  }
  return new Blob([await res.arrayBuffer()], { type: type.startsWith('image/') ? type : 'image/png' });
}

/** Venice as an image provider (generate, from references too, plus upscale and background removal) */
export const veniceImageProvider: ImageProvider = {
  id: 'venice',
  label: 'Venice',
  account: 'venice',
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
    cfg_scale: { out: "neither the docs nor the model list give its default or the models that take it: a control would start at a value that is not the model's" },
    lora_strength: { out: 'the model list does not say which models use LoRAs' },
    enable_web_search: { out: 'not yet offered' }
  },
  async listModels(cfg, transport) {
    const lists = await Promise.all(['image', 'inpaint'].map((type) => fetchModelList(transport, joinUrl(cfg.baseUrl, `models?type=${type}`), undefined, (r: any) => (r?.type === type ? mapImageModel(r, cfg.id) : null))));
    return lists.flat().filter((m) => !m.offline);
  },
  async listStyles(c) {
    const data = await (await send(c, 'image/styles', { method: 'GET', headers: { Accept: 'application/json' } })).json();
    return Array.isArray(data?.data) ? data.data.map(String) : [];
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
    const data = await res.json();
    const list: string[] = Array.isArray(data?.images) ? data.images.filter((s: unknown) => typeof s === 'string') : [];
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
      violations: Number(res.headers.get('x-venice-content-violation-count') ?? data?.content_policy_violation_count ?? 0) || 0,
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
