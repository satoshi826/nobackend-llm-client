// Image generation on the open-model hosts that offer an OpenAI-style Images API: NanoGPT and DeepInfra.
// They use the same key as their chat provider (account). Requests from a browser are allowed (checked 2026-11-26).
// Images come back as base64 (a URL answer could not be fetched: the app reaches only fixed hosts), and their type
// is read from the bytes, since the APIs do not say it.
// - NanoGPT: its own image model list (no key), each model with its own size names and a price per size; the sizes
//   are offered as they are (no aspect ratios) and sent as `size`
// - DeepInfra: image models in the chat model list (tag image-gen), a price per image; sizes as width x height
import { blobToDataUrl } from '../../../../lib/base64';
import { joinUrl } from '../../../../lib/providers/send';
import { ProviderFailure } from '../../../../lib/providers/errors';
import { b64Images, fetchModelList, jsonPost, send, type CallContext } from '../../api';
import { timeOf } from '../../../../lib/providers/presets/hosts';
import { fieldsOf, finiteOf, listOf, stringOf, stringsOf } from '../../../../lib/parse';
import type { ImageProvider } from './types';
import { aspectAndTier, hasOption, imageCount, promptStyleOf, sizeGrid, sizeOf, type ExtraParam, type ImageModelInfo, type ReferenceCapability } from './common';
import { ASPECTS } from '../settings';
import { t } from '../messages';

/** width x height for the shared aspect ratios (multiples of 64, about one megapixel) */
const SQUARE: [number, number] = [1024, 1024];
const SIZES: Record<string, [number, number]> = { '1:1': SQUARE, '4:3': [1152, 896], '3:4': [896, 1152], '16:9': [1344, 768], '9:16': [768, 1344] };
export const sizeFor = (aspect: string | undefined): [number, number] => (aspect === undefined ? undefined : SIZES[aspect]) ?? SQUARE;

/** POST {base}/images/generations and read the base64 images out of data[] */
async function generateImages(c: CallContext, body: Record<string, unknown>) {
  const data: unknown = await (await send(c, joinUrl(c.config.baseUrl, 'images/generations'), jsonPost(body, c.signal))).json();
  const images = b64Images(data);
  if (!images.length) throw new ProviderFailure({ kind: 'bad-request', message: t('err.noImage') });
  const cost = finiteOf(fieldsOf(data).cost) ?? finiteOf(fieldsOf(fieldsOf(data).usage).cost);
  return { images, ...(cost !== undefined ? { costUsd: cost } : {}) };
}

// ---- NanoGPT ----
/**
 * The images a NanoGPT model takes in: all as style references for the models tagged so, else as content (a model
 * that takes only an image, or is named as an edit, needs one); strength where the model lists it
 */
function nanoReferences(raw: Record<string, unknown>, id: string): ReferenceCapability {
  const sp = fieldsOf(raw.supported_parameters);
  const max = finiteOf(sp.max_input_images) ?? 1;
  if (listOf(raw.tags).includes('style-reference')) return { style: { max } };
  const required = fieldsOf(raw.architecture).modality === 'image->image' || /(^|[/-])(edit|image-to-image)\b/i.test(id);
  return { content: { max, ...(required ? { required: true as const } : {}), ...('strength' in sp ? { strength: true as const } : {}) } };
}

/**
 * What images put in cost: a price per image made with them, and a price for each beyond those included; unknown
 * when the list gives neither (a size's price may not be the price with images)
 */
function nanoReferencePricing(p: Record<string, unknown>): ImageModelInfo['pricing'] {
  const withRefs = finiteOf(p.per_image_with_references);
  const extra = finiteOf(p.extra_reference_image_per_output);
  if (withRefs === undefined && extra === undefined) return { referencesUnpriced: true };
  return { ...(withRefs !== undefined ? { withReferences: withRefs } : {}), ...(extra !== undefined ? { perReference: { usd: extra, included: finiteOf(p.included_reference_images) ?? 0 } } : {}) };
}

/**
 * The settings of its own a NanoGPT model lists (steps, guidance, quality, background, prompt expansion). 'auto' is
 * no value of its own: a choice with it, or with no default, leaves it to the provider
 */
function nanoExtras(sp: Record<string, unknown>): ExtraParam[] {
  const out: ExtraParam[] = [];
  const range = (key: 'steps' | 'guidance', x: unknown, step: number) => {
    const r = fieldsOf(x);
    const [min, max, def] = [finiteOf(r.min), finiteOf(r.max), finiteOf(r.default)];
    if (min !== undefined && max !== undefined && def !== undefined && max > min) out.push({ key, kind: 'range', min, max, step, default: def });
  };
  const choice = (key: 'quality' | 'background', x: unknown) => {
    const values = stringsOf(Array.isArray(x) ? x : fieldsOf(x).values).filter((v) => v !== 'auto');
    const def = stringOf(fieldsOf(x).default);
    if (values.length) out.push({ key, kind: 'choice', values, ...(def !== undefined && values.includes(def) ? { default: def } : {}) });
  };
  range('steps', sp.num_inference_steps, 1);
  range('guidance', sp.guidance_scale, 0.5);
  choice('quality', sp.quality);
  choice('background', sp.background);
  const expansion = fieldsOf(sp.enable_prompt_expansion).default;
  if (typeof expansion === 'boolean') out.push({ key: 'promptRewrite', kind: 'switch', default: expansion });
  return out;
}

export function mapNanoImageModel(raw: unknown, providerId = 'nanogpt'): ImageModelInfo | null {
  const r = fieldsOf(raw);
  const id = stringOf(r.id) ?? '';
  const capabilities = fieldsOf(r.capabilities);
  // Text-to-image only (not background removal or other image-in tools)
  if (!id || !stringsOf(fieldsOf(r.architecture).input_modalities).includes('text') || capabilities.image_generation === false) return null;
  const sp = fieldsOf(r.supported_parameters);
  const names = stringsOf(sp.resolutions);
  const pricing = fieldsOf(r.pricing);
  const prices = fieldsOf(pricing.per_image);
  // Ids do not always match the model (animagine-xl-31 is "Crystal Clear XL"), so the style comes from the name
  const name = stringOf(r.name) ?? id;
  const limit = finiteOf(sp.max_prompt_characters);
  const takesImages = !!capabilities.image_to_image;
  const extras = nanoExtras(sp);
  return {
    providerId,
    id,
    name,
    privacy: 'unknown',
    traits: [],
    // The rows it puts forward itself (the others say "image")
    ...(r.category === 'Featured' ? { marks: ['featured' as const] } : {}),
    releasedAt: timeOf(r.created),
    ...promptStyleOf(name, stringOf(r.description)),
    ...(limit ? { promptLimit: limit } : {}),
    // The provider's own size names (e.g. square_hd, landscape_16_9, 2048x2048), each with its price
    constraints: { sizes: names.map((n) => ({ id: n, price: finiteOf(prices[n]) })), defaultSize: names[0] },
    maxImages: finiteOf(sp.max_images),
    pricing: takesImages ? nanoReferencePricing(pricing) : {},
    ...(takesImages ? { references: nanoReferences(r, id) } : {}),
    // A seed where the model lists one (negative_prompt is listed too, but the API reference does not document it)
    ...(sp.seed ? { options: ['seed' as const] } : {}),
    ...(extras.length ? { extras } : {})
  };
}

export const nanogptImageProvider: ImageProvider = {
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
  listModels: (c) => fetchModelList(c, joinUrl(c.config.baseUrl, 'image-models'), (r) => mapNanoImageModel(r, c.config.id)),
  async generate(p, m, c, refs = []) {
    const size = sizeOf(m, p)?.id;
    const urls = await Promise.all(refs.map((r) => blobToDataUrl(r.image)));
    return generateImages(c, {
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
    });
  },
  // Data URLs of up to 4 MB each
  referenceLimit: { bytes: 2_900_000, pixels: 16_777_216 },
  privacyLabel: () => ({ tone: 'zinc', label: 'NanoGPT', title: t('privacy.nanogptTitle') })
};

// ---- DeepInfra ----
/** Image models that need an image in (editing, expanding, background removal, vectors) are left out */
const DEEPINFRA_SKIP = /edit|expand|rmbg|remov|upscal|inpaint|vector/i;

export function mapDeepInfraImageModel(raw: unknown, providerId = 'deepinfra'): ImageModelInfo | null {
  const r = fieldsOf(raw);
  const id = stringOf(r.id) ?? '';
  const m = fieldsOf(r.metadata);
  if (!id || !listOf(m.tags).includes('image-gen') || DEEPINFRA_SKIP.test(id)) return null;
  const each = finiteOf(fieldsOf(m.pricing).per_image_unit);
  return {
    providerId,
    id,
    name: id,
    privacy: 'unknown',
    traits: [],
    ...promptStyleOf(id, stringOf(m.description)),
    constraints: { sizes: sizeGrid(ASPECTS), defaultSize: '1:1' },
    pricing: each !== undefined ? { generation: each } : {}
  };
}

export const deepinfraImageProvider: ImageProvider = {
  params: {
    model: { auto: 'the chosen model' },
    prompt: { auto: 'the prompt' },
    n: { offered: 'the number of images, up to 4' },
    size: { offered: 'width x height by aspect ratio, about one megapixel' },
    response_format: { auto: 'b64_json: the image comes in the answer (a URL would be on a host the app does not reach)' }
  },
  listModels: (c) => fetchModelList(c, joinUrl(c.config.baseUrl, 'models'), (r) => mapDeepInfraImageModel(r, c.config.id)),
  generate(p, m, c) {
    const [w, h] = sizeFor(aspectAndTier(m, p).aspect);
    return generateImages(c, { model: p.model, prompt: p.prompt, n: imageCount(p, m), size: `${w}x${h}`, response_format: 'b64_json' });
  },
  privacyLabel: () => ({ tone: 'zinc', label: 'DeepInfra', title: t('privacy.deepinfraTitle') })
};
