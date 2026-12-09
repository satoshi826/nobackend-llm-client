// OpenAI Images API (POST /v1/images/generations).
// The model list needs the key (/v1/models, filtered to GPT Image models). They always return base64; aspect ratios
// map to the sizes the model accepts, and "quality" takes the resolution menu. Prices are a table (the API lists
// none). GPT Image makes images from images too (POST /v1/images/edits, as JSON with the images as data: URLs).
import { joinUrl } from '../../../../lib/providers/openai-compatible';
import { base64ToBlob, blobToDataUrl } from '../../../../lib/base64';
import type { ImageParams } from '../../records';
import type { ImageProvider } from './types';
import { ImageApiError, aspectAndTier, fetchModelList, jsonPost, sendImageRequest, sizeGrid, type ExtraParam, type ImageModelInfo } from './common';
import { t } from '../messages';

const SIZES: Record<string, string> = { '1:1': '1024x1024', '3:2': '1536x1024', '2:3': '1024x1536' };
/**
 * USD per image by quality, for square / non-square sizes, from the per-image table of
 * https://developers.openai.com/api/docs/guides/image-generation (read 2026-12-09); a dated snapshot takes its
 * model's row. A model the table does not list (the gpt-image-2.5 / 2.6 variants, priced only per token there)
 * matches no row, so its price shows as unknown
 */
const PRICES: { match: RegExp; square: Record<string, number>; wide: Record<string, number> }[] = [
  { match: /^gpt-image-2(-\d{4}-\d{2}-\d{2})?$/, square: { low: 0.006, medium: 0.053, high: 0.211 }, wide: { low: 0.005, medium: 0.041, high: 0.165 } }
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

export function mapOpenAIImageModel(raw: any, providerId = 'openai'): ImageModelInfo | null {
  const id = String(raw?.id ?? '');
  if (!id.startsWith('gpt-image')) return null;
  const row = PRICES.find((p) => p.match.test(id));
  return {
    providerId,
    id,
    name: id,
    privacy: 'unknown',
    traits: [],
    promptStyle: 'natural',
    constraints: {
      // Square and other sizes cost differently, per quality
      sizes: sizeGrid(Object.keys(SIZES), ['low', 'medium', 'high'], (aspect, quality) => (row ? (SIZES[aspect] === '1024x1024' ? row.square : row.wide)[quality!] : undefined)),
      defaultSize: '1:1 medium',
      tierLabel: 'quality'
    },
    // Up to 16 images, billed by their tokens
    pricing: { referencesUnpriced: true },
    references: { content: { max: 16 } },
    options: { seed: false, negativePrompt: false, styles: false, enhance: false },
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

export const openaiImageProvider: ImageProvider = {
  id: 'openai',
  label: 'OpenAI',
  account: 'openai',
  params: {
    model: { auto: 'the chosen model' },
    prompt: { auto: 'the prompt' },
    n: { offered: 'the number of images, up to 4' },
    size: { offered: 'by aspect ratio: 1024x1024, 1536x1024, 1024x1536; other sizes are not yet offered' },
    quality: { offered: 'low, medium, high; xhigh and max (GPT Image 2.5 and later) are not yet offered' },
    output_format: { offered: 'the format chosen' },
    background: { offered: 'opaque or transparent, but on gpt-image-2, which draws no transparent one' },
    output_compression: { offered: 'for JPEG and WebP' },
    moderation: { offered: 'auto or low' },
    images: { offered: 'reference images (images/edits), up to 16' },
    input_fidelity: { out: 'gpt-image-2 does not take it, and the models that did are retired' },
    complexity: { out: 'not yet offered' },
    stream: { out: 'not used: the whole image is awaited' }
  },
  keyedList: true,
  listModels: (cfg, transport, auth) => fetchModelList(transport, joinUrl(cfg.baseUrl, 'models'), auth, (r) => mapOpenAIImageModel(r, cfg.id)),
  async generate(p, m, c, refs = []) {
    const mime = `image/${p.format}`;
    const read = async (res: Response) => {
      const data = await res.json();
      return (Array.isArray(data?.data) ? data.data : []).filter((x: any) => typeof x?.b64_json === 'string').map((x: any) => base64ToBlob(x.b64_json, mime));
    };
    const at = (path: string) => joinUrl(c.config.baseUrl, path);
    const n = Math.min(4, Math.max(1, p.variants));
    // Images to make it from go to /images/edits
    const images = refs.length
      ? await read(await sendImageRequest(c.transport, at('images/edits'), jsonPost({ ...buildOpenAIImageBody(p, n, m), images: await Promise.all(refs.map(async (r) => ({ image_url: await blobToDataUrl(r.image) }))) }, c.signal), c.auth))
      : await read(await sendImageRequest(c.transport, at('images/generations'), jsonPost(buildOpenAIImageBody(p, n, m), c.signal), c.auth));
    if (!images.length) throw new ImageApiError({ kind: 'bad-request', message: t('err.noImage') });
    return { images };
  },
  // A data: URL of at most 20,971,520 characters
  referenceLimit: { bytes: 15_000_000, pixels: 16_777_216 },
  privacyLabel: () => ({ tone: 'zinc', label: 'OpenAI', title: t('privacy.openaiTitle') })
};
