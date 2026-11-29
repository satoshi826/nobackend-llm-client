// OpenAI Images API (POST /v1/images/generations).
// The model list needs the key (/v1/models, filtered to GPT Image models). They always return base64; aspect ratios
// map to the sizes the model accepts, and "quality" takes the resolution menu. Prices are a table (the API lists
// none). GPT Image makes images from images too (POST /v1/images/edits, as JSON with the images as data: URLs).
import { joinUrl } from '../../../../lib/providers/openai-compatible';
import { base64ToBlob, blobToDataUrl } from '../../../../lib/base64';
import type { ImageParams } from '../../../../lib/db/schema';
import type { ImageProvider } from './types';
import { ImageApiError, aspectAndTier, fetchModelList, jsonPost, sendImageRequest, sizeGrid, type ImageModelInfo } from './common';
import { t } from '../messages';

const SIZES: Record<string, string> = { '1:1': '1024x1024', '3:2': '1536x1024', '2:3': '1024x1536' };
/**
 * USD per image by quality, for square / non-square sizes, from the per-image table of
 * https://developers.openai.com/api/docs/guides/image-generation (read 2026-11-29); a dated snapshot takes its
 * model's row. A model the table does not list (the gpt-image-2.5 / 2.6 variants, priced only per token there)
 * matches no row, so its price shows as unknown
 */
const PRICES: { match: RegExp; square: Record<string, number>; wide: Record<string, number> }[] = [
  { match: /^gpt-image-2(-\d{4}-\d{2}-\d{2})?$/, square: { low: 0.006, medium: 0.053, high: 0.211 }, wide: { low: 0.005, medium: 0.041, high: 0.165 } },
  { match: /^gpt-image-1\.5(-\d{4}-\d{2}-\d{2})?$/, square: { low: 0.009, medium: 0.034, high: 0.133 }, wide: { low: 0.013, medium: 0.05, high: 0.2 } },
  { match: /^gpt-image-1-mini(-\d{4}-\d{2}-\d{2})?$/, square: { low: 0.005, medium: 0.011, high: 0.036 }, wide: { low: 0.006, medium: 0.015, high: 0.052 } }
];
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
    options: { seed: false, negativePrompt: false, styles: false, enhance: false }
  };
}

/** The pixel size and quality OpenAI takes for a request */
export function openAISize(p: ImageParams, m?: ImageModelInfo): { size: string; quality?: string } {
  const { aspect, tier } = aspectAndTier(m, p);
  return { size: SIZES[aspect ?? '1:1'] ?? '1024x1024', quality: tier };
}

export function buildOpenAIImageBody(p: ImageParams, n: number, m?: ImageModelInfo): Record<string, unknown> {
  const { size, quality } = openAISize(p, m);
  return { model: p.model, prompt: p.prompt, n, size, ...(quality ? { quality } : {}), output_format: p.format };
}

export const openaiImageProvider: ImageProvider = {
  id: 'openai',
  label: 'OpenAI',
  account: 'openai',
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
