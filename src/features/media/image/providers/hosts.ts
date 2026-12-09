// Image generation on the open-model hosts that offer an OpenAI-style Images API: NanoGPT, DeepInfra, Together.
// They use the same key as their chat provider (account). Requests from a browser are allowed (checked 2026-11-26).
// Images come back as base64 (a URL answer could not be fetched: the app reaches only fixed hosts), and their type
// is read from the bytes, since the APIs do not say it.
// - NanoGPT: its own image model list (no key), each model with its own size names and a price per size; the sizes
//   are offered as they are (no aspect ratios) and sent as `size`
// - DeepInfra: image models in the chat model list (tag image-gen), a price per image; sizes as width x height
// - Together: image models in its keyed model list (type image); no prices in the list
import type { Connection } from '../../connection';
import type { AuthRef, Transport } from '../../../../lib/providers/types';
import { blobToDataUrl } from '../../../../lib/base64';
import { joinUrl } from '../../../../lib/providers/openai-compatible';
import type { ImageProvider } from './types';
import { DEFAULT_ASPECTS, ImageApiError, aspectAndTier, fetchModelList, hasOption, imageCount, jsonPost, promptStyleOf, sendImageRequest, sizeGrid, sizeOf, type ExtraParam, type ImageModelInfo, type ReferenceCapability } from './common';
import { t } from '../messages';

const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);

/** width x height for the shared aspect ratios (multiples of 64, about one megapixel) */
const SIZES: Record<string, [number, number]> = { '1:1': [1024, 1024], '4:3': [1152, 896], '3:4': [896, 1152], '16:9': [1344, 768], '9:16': [768, 1344] };
export const sizeFor = (aspect: string | undefined): [number, number] => SIZES[aspect ?? '1:1'] ?? SIZES['1:1'];

/** The image type from its first bytes (PNG, JPEG, WebP, GIF); PNG when unknown */
export function sniffMime(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
  if (bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return 'image/png';
}

function fromBase64(b64: string): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: sniffMime(bytes) });
}

/** POST {base}/images/generations and read the base64 images out of data[] */
async function generateImages(cfg: Connection, transport: Transport, auth: AuthRef | undefined, body: Record<string, unknown>, signal?: AbortSignal) {
  const res = await sendImageRequest(transport, joinUrl(cfg.baseUrl, 'images/generations'), jsonPost(body, signal), auth);
  const data = await res.json();
  const images = (Array.isArray(data?.data) ? data.data : []).filter((x: any) => typeof x?.b64_json === 'string').map((x: any) => fromBase64(x.b64_json));
  if (!images.length) throw new ImageApiError({ kind: 'bad-request', message: t('err.noImage') });
  const cost = num(data?.cost) ?? num(data?.usage?.cost);
  return { images, ...(cost !== undefined ? { costUsd: cost } : {}) };
}

// ---- NanoGPT ----
/**
 * The images a NanoGPT model takes in: all as style references for the models tagged so, else as content (a model
 * that takes only an image, or is named as an edit, needs one); strength where the model lists it
 */
function nanoReferences(raw: any): ReferenceCapability {
  const sp = raw?.supported_parameters ?? {};
  const max = num(sp.max_input_images) ?? 1;
  if (Array.isArray(raw?.tags) && raw.tags.includes('style-reference')) return { style: { max } };
  const required = raw?.architecture?.modality === 'image->image' || /(^|[/-])(edit|image-to-image)\b/i.test(String(raw?.id));
  return { content: { max, ...(required ? { required: true as const } : {}), ...('strength' in sp ? { strength: true as const } : {}) } };
}

/**
 * What images put in cost: a price per image made with them, and a price for each beyond those included; unknown
 * when the list gives neither (a size's price may not be the price with images)
 */
function nanoReferencePricing(p: any): ImageModelInfo['pricing'] {
  const withRefs = num(p.per_image_with_references);
  const extra = num(p.extra_reference_image_per_output);
  if (withRefs === undefined && extra === undefined) return { referencesUnpriced: true };
  return { ...(withRefs !== undefined ? { withReferences: withRefs } : {}), ...(extra !== undefined ? { perReference: { usd: extra, included: num(p.included_reference_images) ?? 0 } } : {}) };
}

/**
 * The settings of its own a NanoGPT model lists (steps, guidance, quality, background, prompt expansion). 'auto' is
 * no value of its own: a choice with it, or with no default, leaves it to the provider
 */
function nanoExtras(sp: any): ExtraParam[] {
  const out: ExtraParam[] = [];
  const range = (key: 'steps' | 'guidance', x: any, step: number) => {
    const [min, max, def] = [num(x?.min), num(x?.max), num(x?.default)];
    if (min !== undefined && max !== undefined && def !== undefined && max > min) out.push({ key, kind: 'range', min, max, step, default: def });
  };
  const choice = (key: 'quality' | 'background', x: any) => {
    const values: string[] = (Array.isArray(x) ? x : Array.isArray(x?.values) ? x.values : []).filter((v: unknown): v is string => typeof v === 'string' && v !== 'auto');
    if (values.length) out.push({ key, kind: 'choice', values, ...(values.includes(x?.default) ? { default: x.default as string } : {}) });
  };
  range('steps', sp.num_inference_steps, 1);
  range('guidance', sp.guidance_scale, 0.5);
  choice('quality', sp.quality);
  choice('background', sp.background);
  if (typeof sp.enable_prompt_expansion?.default === 'boolean') out.push({ key: 'promptRewrite', kind: 'switch', default: sp.enable_prompt_expansion.default });
  return out;
}

export function mapNanoImageModel(raw: any, providerId = 'nanogpt'): ImageModelInfo | null {
  const id = typeof raw?.id === 'string' ? raw.id : '';
  const inputs: string[] = raw?.architecture?.input_modalities ?? [];
  // Text-to-image only (not background removal or other image-in tools)
  if (!id || !inputs.includes('text') || raw?.capabilities?.image_generation === false) return null;
  const names: string[] = Array.isArray(raw?.supported_parameters?.resolutions) ? raw.supported_parameters.resolutions.filter((s: unknown) => typeof s === 'string') : [];
  const prices = raw?.pricing?.per_image ?? {};
  // Ids do not always match the model (animagine-xl-31 is "Crystal Clear XL"), so the style comes from the name
  const name = typeof raw.name === 'string' ? raw.name : id;
  const limit = num(raw?.supported_parameters?.max_prompt_characters);
  const takesImages = !!raw?.capabilities?.image_to_image;
  const extras = nanoExtras(raw?.supported_parameters ?? {});
  return {
    providerId,
    id,
    name,
    privacy: 'unknown',
    traits: [],
    ...promptStyleOf(name, typeof raw.description === 'string' ? raw.description : ''),
    ...(limit ? { promptLimit: limit } : {}),
    // The provider's own size names (e.g. square_hd, landscape_16_9, 2048x2048), each with its price
    constraints: { sizes: names.map((n) => ({ id: n, price: num(prices[n]) })), defaultSize: names[0] },
    maxImages: num(raw?.supported_parameters?.max_images),
    pricing: takesImages ? nanoReferencePricing(raw?.pricing ?? {}) : {},
    ...(takesImages ? { references: nanoReferences(raw) } : {}),
    // A seed where the model lists one (negative_prompt is listed too, but the API reference does not document it)
    options: { seed: !!raw?.supported_parameters?.seed, negativePrompt: false, styles: false, enhance: false },
    ...(extras.length ? { extras } : {})
  };
}

export const nanogptImageProvider: ImageProvider = {
  id: 'nanogpt',
  label: 'NanoGPT',
  account: 'nanogpt',
  params: {
    model: { auto: 'the chosen model' },
    prompt: { auto: 'the prompt' },
    n: { offered: 'the number of images, up to what the model list says' },
    size: { offered: 'the size names the model list gives' },
    seed: { offered: 'the models the list says take one' },
    imageDataUrl: { offered: 'a reference image, on the models the list says take them' },
    imageDataUrls: { offered: 'reference images, as many as the model list says' },
    strength: { offered: 'the models the list says take it' },
    num_inference_steps: { offered: 'the range the model list gives' },
    guidance_scale: { offered: 'the range the model list gives' },
    quality: { offered: 'the levels the model list gives' },
    background: { offered: 'the values the model list gives' },
    enable_prompt_expansion: { offered: 'the models the list says expand the prompt' },
    response_format: { auto: 'b64_json: the image comes in the answer (a URL would be on a host the app does not reach)' },
    negative_prompt: { out: 'models list it, but the API reference does not document it' }
  },
  listModels: (cfg, transport) => fetchModelList(transport, joinUrl(cfg.baseUrl, 'image-models'), undefined, (r) => mapNanoImageModel(r, cfg.id)),
  async generate(p, m, c, refs = []) {
    const size = sizeOf(m, p)?.id;
    const urls = await Promise.all(refs.map((r) => blobToDataUrl(r.image)));
    return generateImages(
      c.config,
      c.transport,
      c.auth,
      {
        model: p.model,
        prompt: p.prompt,
        n: imageCount(p, m),
        ...(size ? { size } : {}),
        ...(p.seed !== undefined && hasOption(m, 'seed') ? { seed: p.seed } : {}),
        ...(urls.length === 1 ? { imageDataUrl: urls[0] } : urls.length ? { imageDataUrls: urls } : {}),
        ...(urls.length && p.strength !== undefined && m?.references?.content?.strength ? { strength: p.strength } : {}),
        ...(p.extra?.steps !== undefined ? { num_inference_steps: p.extra.steps } : {}),
        ...(p.extra?.guidance !== undefined ? { guidance_scale: p.extra.guidance } : {}),
        ...(p.extra?.quality ? { quality: p.extra.quality } : {}),
        ...(p.extra?.background ? { background: p.extra.background } : {}),
        ...(p.extra?.promptRewrite !== undefined ? { enable_prompt_expansion: p.extra.promptRewrite } : {}),
        response_format: 'b64_json'
      },
      c.signal
    );
  },
  // Data URLs of up to 4 MB each
  referenceLimit: { bytes: 2_900_000, pixels: 16_777_216 },
  privacyLabel: () => ({ tone: 'zinc', label: 'NanoGPT', title: t('privacy.nanogptTitle') })
};

// ---- DeepInfra ----
/** Image models that need an image in (editing, expanding, background removal, vectors) are left out */
const DEEPINFRA_SKIP = /edit|expand|rmbg|remov|upscal|inpaint|vector/i;

export function mapDeepInfraImageModel(raw: any, providerId = 'deepinfra'): ImageModelInfo | null {
  const id = typeof raw?.id === 'string' ? raw.id : '';
  const m = raw?.metadata ?? {};
  if (!id || !(m.tags ?? []).includes('image-gen') || DEEPINFRA_SKIP.test(id)) return null;
  const each = num(m.pricing?.per_image_unit);
  return {
    providerId,
    id,
    name: id,
    privacy: 'unknown',
    traits: [],
    ...promptStyleOf(id, typeof m.description === 'string' ? m.description : ''),
    constraints: { sizes: sizeGrid(DEFAULT_ASPECTS), defaultSize: '1:1' },
    pricing: each !== undefined ? { generation: each } : {},
    options: { seed: false, negativePrompt: false, styles: false, enhance: false }
  };
}

export const deepinfraImageProvider: ImageProvider = {
  id: 'deepinfra',
  label: 'DeepInfra',
  account: 'deepinfra',
  params: {
    model: { auto: 'the chosen model' },
    prompt: { auto: 'the prompt' },
    n: { offered: 'the number of images, up to 4' },
    size: { offered: 'width x height by aspect ratio, about one megapixel' },
    response_format: { auto: 'b64_json: the image comes in the answer (a URL would be on a host the app does not reach)' }
  },
  listModels: (cfg, transport) => fetchModelList(transport, joinUrl(cfg.baseUrl, 'models'), undefined, (r) => mapDeepInfraImageModel(r, cfg.id)),
  generate(p, m, c) {
    const [w, h] = sizeFor(aspectAndTier(m, p).aspect);
    return generateImages(c.config, c.transport, c.auth, { model: p.model, prompt: p.prompt, n: imageCount(p, m), size: `${w}x${h}`, response_format: 'b64_json' }, c.signal);
  },
  privacyLabel: () => ({ tone: 'zinc', label: 'DeepInfra', title: t('privacy.deepinfraTitle') })
};

// ---- Together ----
/**
 * What each FLUX model takes besides the size, from the parameters guide's compatibility table (read 2026-12-09; the
 * model list says nothing of it, and the other models' parameters are not documented): a seed on all of them, a
 * negative prompt on FLUX.1, steps (with the default the guide gives; 20, the API's, elsewhere) and guidance (the
 * API's default) where the table ticks them. The ranges are the guide's advice, not limits it states
 */
const TOGETHER_OPTIONS: [RegExp, { negativePrompt?: true; steps?: [max: number, def: number]; guidance?: true }][] = [
  [/FLUX\.1-schnell/i, { negativePrompt: true, steps: [12, 4] }],
  [/FLUX\.1\.1-pro/i, { negativePrompt: true }],
  [/FLUX\.2-(dev|flex)/i, { steps: [50, 20], guidance: true }],
  [/FLUX\.1-kontext/i, { steps: [50, 28] }],
  [/FLUX/i, {}]
];

export function mapTogetherImageModel(raw: any, providerId = 'together'): ImageModelInfo | null {
  const id = typeof raw?.id === 'string' ? raw.id : '';
  if (!id || raw?.type !== 'image') return null;
  const name = typeof raw.display_name === 'string' ? raw.display_name : id;
  const o = TOGETHER_OPTIONS.find(([match]) => match.test(id))?.[1];
  const extras: ExtraParam[] = [
    ...(o?.steps ? [{ key: 'steps' as const, kind: 'range' as const, min: 1, max: o.steps[0], step: 1, default: o.steps[1] }] : []),
    ...(o?.guidance ? [{ key: 'guidance' as const, kind: 'range' as const, min: 1, max: 10, step: 0.5, default: 3.5 }] : [])
  ];
  return {
    providerId,
    id,
    name,
    privacy: 'unknown',
    traits: [],
    ...promptStyleOf(name),
    constraints: { sizes: sizeGrid(DEFAULT_ASPECTS), defaultSize: '1:1' },
    pricing: {},
    options: { seed: !!o, negativePrompt: !!o?.negativePrompt, styles: false, enhance: false },
    ...(extras.length ? { extras } : {})
  };
}

export const togetherImageProvider: ImageProvider = {
  id: 'together',
  label: 'Together',
  account: 'together',
  params: {
    model: { auto: 'the chosen model' },
    prompt: { auto: 'the prompt' },
    n: { offered: 'the number of images, up to 4' },
    width: { offered: 'by aspect ratio, about one megapixel' },
    height: { offered: 'by aspect ratio, about one megapixel' },
    response_format: { auto: 'base64: the image comes in the answer (a URL would be on a host the app does not reach)' },
    seed: { offered: "the FLUX models, by name: the parameters guide's table (the model list says nothing of it)" },
    negative_prompt: { offered: "FLUX.1 Schnell and FLUX.1.1 Pro, by name: the parameters guide's table" },
    steps: { offered: "the FLUX models the parameters guide's table ticks, by name, from its default" },
    guidance_scale: { offered: "FLUX.2 Dev and Flex, by name: the parameters guide's table" },
    image_url: { out: 'not yet offered: a reference image' },
    reference_images: { out: 'not yet offered: reference images' },
    output_format: { out: "the type is read from the bytes; JPEG, the API's default, for now" },
    disable_safety_checker: { out: 'not offered' },
    prompt_upsampling: { out: 'not yet offered: FLUX.2 Pro reworks the prompt (on by default)' }
  },
  keyedList: true,
  listModels: (cfg, transport, auth) => fetchModelList(transport, joinUrl(cfg.baseUrl, 'models'), auth, (r) => mapTogetherImageModel(r, cfg.id), (data) => (Array.isArray(data) ? data : data?.data)),
  generate(p, m, c) {
    const [width, height] = sizeFor(aspectAndTier(m, p).aspect);
    return generateImages(
      c.config,
      c.transport,
      c.auth,
      {
        model: p.model,
        prompt: p.prompt,
        n: imageCount(p, m),
        width,
        height,
        ...(p.seed !== undefined && hasOption(m, 'seed') ? { seed: p.seed } : {}),
        ...(p.negativePrompt && hasOption(m, 'negativePrompt') ? { negative_prompt: p.negativePrompt } : {}),
        ...(p.extra?.steps !== undefined ? { steps: p.extra.steps } : {}),
        ...(p.extra?.guidance !== undefined ? { guidance_scale: p.extra.guidance } : {}),
        response_format: 'base64'
      },
      c.signal
    );
  },
  privacyLabel: () => ({ tone: 'zinc', label: 'Together', title: t('privacy.togetherTitle') })
};
