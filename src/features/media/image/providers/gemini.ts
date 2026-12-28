// Gemini image models (generateContent with responseModalities IMAGE).
// The model list needs the key (the Gemini models list, filtered to image models). One image per request.
// Prices are a table (the API lists none); unknown models show "費用不明".
// Images to make one from go inline (base64) before the prompt, in the same generateContent.
import { joinUrl } from '../../../../lib/providers/send';
import { base64ToBlob, blobToBase64 } from '../../../../lib/base64';
import type { ImageParams } from '../../records';
import { ProviderFailure } from '../../../../lib/providers/errors';
import { fetchModelList, jsonPost, send, type Connection } from '../../api';
import { fieldsOf, listOf, stringOf, stringsOf } from '../../../../lib/parse';
import type { ImageProvider } from './types';
import { aspectAndTier, perImage, sizeGrid, type ImageModelInfo } from './common';
import { t } from '../messages';

const ASPECTS = ['1:1', '3:2', '2:3', '4:3', '3:4', '4:5', '5:4', '16:9', '9:16', '21:9'];
/** USD per image (Google's price list, read 2026-12-28; 1K and 2K cost the same on Gemini 3 Pro Image, and Flash-Lite is priced at 1K only) */
const PRICES: { match: RegExp; generation?: number; resolutions?: Record<string, number> }[] = [
  { match: /^gemini-2\.5-flash-image/, generation: 0.039 },
  { match: /^gemini-3-pro-image/, resolutions: { '1K': 0.134, '2K': 0.134, '4K': 0.24 } },
  { match: /^gemini-3\.1-flash-image/, resolutions: { '1K': 0.067, '2K': 0.101, '4K': 0.151 } },
  { match: /^gemini-3\.1-flash-lite-image/, resolutions: { '1K': 0.0336 } },
  { match: /^gemini-nano-banana-(2\.1|3)(-|$)/, resolutions: { '1K': 0.0336, '2K': 0.0504, '4K': 0.113 } }
];
/** Models with an image size setting (Gemini 3 and later, and Nano Banana by that name) */
const sized = (id: string) => /^gemini-([3-9]|\d{2}|nano-banana)/.test(id);
export const isGeminiImageModel = (id: string) => /-image(-|$)|nano-banana/.test(id);

export function mapGeminiImageModel(raw: unknown, providerId = 'gemini'): ImageModelInfo | null {
  const r = fieldsOf(raw);
  const id = (stringOf(r.name) ?? stringOf(r.id) ?? '').replace(/^models\//, '');
  if (!id || !isGeminiImageModel(id)) return null;
  const methods = Array.isArray(r.supportedGenerationMethods) ? stringsOf(r.supportedGenerationMethods) : ['generateContent'];
  if (!methods.includes('generateContent')) return null;
  const price = PRICES.find((p) => p.match.test(id));
  return {
    providerId,
    id,
    name: stringOf(r.displayName) ?? id,
    privacy: 'unknown',
    traits: [],
    promptStyle: 'natural',
    constraints: {
      sizes: sizeGrid(ASPECTS, sized(id) ? ['1K', '2K', '4K'] : [], (_a, tier) => (tier ? price?.resolutions?.[tier] : undefined)),
      defaultSize: sized(id) ? '1:1 1K' : '1:1',
      tierLabel: 'resolution'
    },
    // Images go in the same request, billed by their tokens (Gemini 2.5 Flash Image works best with up to 3)
    pricing: { ...(price ? { generation: price.generation } : {}), referencesUnpriced: true },
    references: { content: { max: id.startsWith('gemini-2.5-flash-image') ? 3 : 14 } },
    options: ['seed']
  };
}

/** generateContent asking for images; images to make them from go before the prompt, inline */
export function buildGeminiImageBody(p: ImageParams, seed?: number, m?: ImageModelInfo, images: { mimeType: string; data: string }[] = []): Record<string, unknown> {
  const imageConfig: Record<string, unknown> = {};
  const { aspect, tier } = aspectAndTier(m, p);
  if (aspect) imageConfig.aspectRatio = aspect;
  if (tier && sized(p.model)) imageConfig.imageSize = tier;
  return {
    contents: [{ role: 'user', parts: [...images.map((inlineData) => ({ inlineData })), { text: p.prompt }] }],
    generationConfig: { responseModalities: ['IMAGE'], ...(Object.keys(imageConfig).length ? { imageConfig } : {}), ...(seed !== undefined ? { seed } : {}) },
    // Not logged, whatever the key's project says
    store: false
  };
}

/** The images of a generateContent answer; thought images (interim drafts) are skipped */
async function imagesOf(res: Response): Promise<Blob[]> {
  const data: unknown = await res.json();
  const parts = listOf(fieldsOf(fieldsOf(listOf(fieldsOf(data).candidates)[0]).content).parts);
  return parts.flatMap((x) => {
    const part = fieldsOf(x);
    const inline = fieldsOf(part.inlineData);
    return typeof inline.data === 'string' && inline.data && !part.thought ? [base64ToBlob(inline.data, stringOf(inline.mimeType) ?? 'image/png')] : [];
  });
}

const contentUrl = (cfg: Connection, model: string) => joinUrl(cfg.baseUrl, `models/${encodeURIComponent(model)}:generateContent`);

export const geminiImageProvider: ImageProvider = {
  params: {
    contents: { auto: 'the prompt, after the reference images' },
    'generationConfig.responseModalities': { auto: 'IMAGE' },
    'generationConfig.imageConfig.aspectRatio': { offered: "the aspect ratios of Google's image models (the model list gives none)" },
    'generationConfig.imageConfig.imageSize': { offered: '1K, 2K, 4K on Gemini 3 and later, by name' },
    'generationConfig.seed': { offered: 'every image model' },
    store: { auto: "false: the request is not logged, whatever the project's logging setting says" },
    safetySettings: { out: 'not yet offered' }
  },
  listModels: (c) => fetchModelList(c, joinUrl(c.config.baseUrl, 'models?pageSize=200'), (r) => mapGeminiImageModel(r, c.config.id), (data) => fieldsOf(data).models),
  async generate(p, m, c, refs = []) {
    const inline = await Promise.all(refs.map(async (r) => ({ mimeType: r.image.type || 'image/png', data: await blobToBase64(r.image) })));
    const results = await perImage(p.variants, async (i) =>
      imagesOf(await send(c, contentUrl(c.config, p.model), jsonPost(buildGeminiImageBody(p, p.seed !== undefined ? p.seed + i : undefined, m, inline), c.signal)))
    );
    const images = results.flat();
    if (!images.length) throw new ProviderFailure({ kind: 'bad-request', message: t('err.noImage') });
    return { images };
  },
  // Inline data: the whole request under 20 MB (base64 is a third larger)
  referenceLimit: { bytes: 7_000_000, pixels: 16_777_216, total: 14_000_000 },
  privacyLabel: () => ({ tone: 'zinc', label: 'Gemini', title: t('privacy.geminiTitle') })
};
