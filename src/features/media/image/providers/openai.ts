// OpenAI Images API (POST /v1/images/generations).
// The model list needs the key (/v1/models, filtered to GPT Image models). They always return base64; aspect ratios
// map to the sizes the model accepts, and "quality" takes the resolution menu. Prices are a table (the API lists
// none). GPT Image makes images from images too (POST /v1/images/edits, as JSON with the images as data: URLs).
import { joinUrl } from '../../../../lib/providers/send';
import { blobToDataUrl } from '../../../../lib/base64';
import { ProviderFailure } from '../../../../lib/providers/errors';
import { b64Images, fetchModelList, jsonPost, send } from '../../api';
import { timeOf } from '../../../../lib/providers/presets/hosts';
import { fieldsOf, stringOf } from '../../../../lib/parse';
import type { ImageParams } from '../../records';
import type { ImageProvider } from './types';
import { aspectAndTier, sizeGrid, type ExtraParam, type ImageModelInfo } from './common';
import { t } from '../messages';

/**
 * The size of each aspect ratio: the three standard ones, and custom sizes (every current model takes them: sides in
 * multiples of 16, from 655,360 to 8,294,400 pixels) of about the same area for the others
 */
const SIZES: Record<string, string> = { '1:1': '1024x1024', '3:2': '1536x1024', '2:3': '1024x1536', '4:3': '1280x960', '3:4': '960x1280', '16:9': '1536x864', '9:16': '864x1536' };
/** The quality levels a model takes: GPT Image 2.5 and 2.6 add xhigh and max (the image generation guide, read 2026-12-09) */
const qualitiesOf = (id: string) => (/^gpt-image-2(-\d{4}-\d{2}-\d{2})?$/.test(id) ? ['low', 'medium', 'high'] : ['low', 'medium', 'high', 'xhigh', 'max']);
const STANDARD = new Set(['1:1', '3:2', '2:3']);
/**
 * USD per image by quality, for square / non-square sizes, from the per-image table of
 * https://developers.openai.com/api/docs/guides/image-generation (read 2026-12-28); a dated snapshot and
 * a variant (2.6 Sunburst and Flare) take their family's row. A model the table does not list matches no row, so its
 * price shows as unknown
 */
const PRICES: { match: RegExp; square: Record<string, number>; wide: Record<string, number> }[] = [
  { match: /^gpt-image-2(-\d{4}-\d{2}-\d{2})?$/, square: { low: 0.006, medium: 0.053, high: 0.211 }, wide: { low: 0.005, medium: 0.041, high: 0.165 } },
  {
    match: /^gpt-image-2\.6(-|$)/,
    square: { low: 0.02472, medium: 0.04347, high: 0.05268, xhigh: 0.09366, max: 0.21072 },
    wide: { low: 0.01992, medium: 0.03396, high: 0.04116, xhigh: 0.07377, max: 0.16464 }
  },
  {
    match: /^gpt-image-2\.5(-|$)/,
    square: { low: 0.00588, medium: 0.01317, high: 0.05268, xhigh: 0.09366, max: 0.21072 },
    wide: { low: 0.00474, medium: 0.01029, high: 0.04116, xhigh: 0.07377, max: 0.16464 }
  }
];
/**
 * The settings GPT Image takes besides quality (the API lists none: by id): a background (gpt-image-2 draws no
 * transparent one, and whether it takes the setting at all is unclear), JPEG and WebP compression (100: none), and the
 * moderation level
 */
function openAIExtras(id: string): ExtraParam[] {
  const out: ExtraParam[] = [];
  if (!/^gpt-image-2(-\d{4}-\d{2}-\d{2})?$/.test(id)) out.push({ key: 'background', kind: 'choice', values: ['opaque', 'transparent'] });
  out.push({ key: 'compression', kind: 'range', min: 0, max: 100, step: 5, default: 100, formats: ['jpeg', 'webp'] }, { key: 'moderation', kind: 'choice', values: ['auto', 'low'], default: 'auto' });
  return out;
}

export function mapOpenAIImageModel(raw: unknown, providerId = 'openai'): ImageModelInfo | null {
  const id = stringOf(fieldsOf(raw).id) ?? '';
  if (!id.startsWith('gpt-image')) return null;
  const row = PRICES.find((p) => p.match.test(id));
  return {
    providerId,
    id,
    name: id,
    privacy: 'unknown',
    traits: [],
    releasedAt: timeOf(fieldsOf(raw).created),
    promptStyle: 'natural',
    constraints: {
      // Square and other sizes cost differently, per quality; the table prices only the three standard sizes
      sizes: sizeGrid(Object.keys(SIZES), qualitiesOf(id), (aspect, quality) => (row && quality && STANDARD.has(aspect) ? (SIZES[aspect] === '1024x1024' ? row.square : row.wide)[quality] : undefined)),
      defaultSize: '1:1 medium',
      tierLabel: 'quality'
    },
    // Up to 16 images, billed by their tokens
    pricing: { referencesUnpriced: true },
    references: { content: { max: 16 } },
    extras: openAIExtras(id)
  };
}

/** The pixel size and quality OpenAI takes for a request */
export function openAISize(p: ImageParams, m?: ImageModelInfo): { size: string; quality?: string } {
  const { aspect, tier } = aspectAndTier(m, p);
  return { size: SIZES[aspect ?? '1:1'] ?? '1024x1024', quality: tier };
}

export function buildOpenAIImageBody(p: ImageParams, n: number, m?: ImageModelInfo): Record<string, unknown> {
  const { size, quality } = openAISize(p, m);
  const x = p.extra ?? {};
  return {
    model: p.model,
    prompt: p.prompt,
    n,
    size,
    ...(quality ? { quality } : {}),
    output_format: p.format,
    ...(x.background ? { background: x.background } : {}),
    ...(x.compression !== undefined ? { output_compression: x.compression } : {}),
    ...(x.moderation ? { moderation: x.moderation } : {})
  };
}

/** The model whose edits OpenAI keeps, to go on from, unless told not to: the docs give `store` for it alone */
const KEEPS_EDITS = /^gpt-image-2\.6-sunburst/;

export const openaiImageProvider: ImageProvider = {
  params: {
    model: { auto: 'the chosen model' },
    prompt: { auto: 'the prompt' },
    n: { offered: 'the number of images, up to 4' },
    size: { offered: 'by aspect ratio: the three standard sizes, and custom sizes of about one megapixel for 4:3, 3:4, 16:9, 9:16; larger ones (up to 3840x2160) are not yet offered' },
    quality: { offered: 'low, medium, high, and xhigh and max on GPT Image 2.5 and 2.6 (by name: the model list gives none)' },
    output_format: { offered: 'the format chosen' },
    background: { offered: 'opaque or transparent, but on gpt-image-2, which draws no transparent one' },
    output_compression: { offered: 'for JPEG and WebP' },
    moderation: { offered: 'auto or low' },
    images: { offered: 'reference images (images/edits), up to 16' },
    store: { auto: 'false, with images/edits on the model whose edits OpenAI keeps by default' },
    input_fidelity: { out: 'gpt-image-2 does not take it, and the models that did are retired' },
    complexity: { out: 'not yet offered: how much GPT Image 2.6 plans an image (high when left out)' },
    mask: { out: 'not yet offered: the part of an image to change' },
    markup: { out: 'not yet offered' },
    previous_request_id: { out: 'it needs a stored edit: the image is sent again instead' },
    encrypted_edit_state: { out: 'not used: each edit starts from the image alone' },
    svg: { out: 'not yet offered' },
    frame_count: { out: 'not yet offered: a moving image' },
    partial_images: { out: 'not used: the whole image is awaited' },
    stream: { out: 'not used: the whole image is awaited' }
  },
  listModels: (c) => fetchModelList(c, joinUrl(c.config.baseUrl, 'models'), (r) => mapOpenAIImageModel(r, c.config.id)),
  async generate(p, m, c, refs = []) {
    const body = buildOpenAIImageBody(p, Math.min(4, Math.max(1, p.variants)), m);
    // Images to make it from go to /images/edits
    const res = refs.length
      ? await send(c, joinUrl(c.config.baseUrl, 'images/edits'), jsonPost({ ...body, ...(KEEPS_EDITS.test(p.model) ? { store: false } : {}), images: await Promise.all(refs.map(async (r) => ({ image_url: await blobToDataUrl(r.image) }))) }, c.signal))
      : await send(c, joinUrl(c.config.baseUrl, 'images/generations'), jsonPost(body, c.signal));
    const data: unknown = await res.json();
    const images = b64Images(data, () => `image/${p.format}`);
    if (!images.length) throw new ProviderFailure({ kind: 'bad-request', message: t('err.noImage') });
    return { images };
  },
  // A data: URL of at most 20,971,520 characters
  referenceLimit: { bytes: 15_000_000, pixels: 16_777_216 },
  privacyLabel: () => ({ tone: 'zinc', label: 'OpenAI', title: t('privacy.openaiTitle') })
};
