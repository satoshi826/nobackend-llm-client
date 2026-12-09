// OpenRouter image API: keyless model list (/images/models),
// prices per model from /images/models/{id}/endpoints (fetched when the model is chosen),
// POST /images with response_format b64_json. The request's reported cost is recorded as spend.
// Models that take input_references make images from images (sent there as data: URLs); some need one.
import { joinUrl } from '../../../../lib/providers/openai-compatible';
import { OPENROUTER_ROUTING_PARAMS, openrouterRouting } from '../../../../lib/providers/presets/openrouter';
import { base64ToBlob, blobToDataUrl } from '../../../../lib/base64';
import type { ImageProvider } from './types';
import { DEFAULT_ASPECTS, ImageApiError, aspectAndTier, fetchModelList, jsonPost, perImage, promptStyleOf, sendImageRequest, sizeGrid, type ExtraParam, type ImageModelInfo } from './common';
import { t } from '../messages';

const enumOf = (sp: any, k: string): string[] | undefined => (sp?.[k]?.type === 'enum' && Array.isArray(sp[k].values) ? sp[k].values.map(String).filter((v: string) => v !== 'auto') : undefined);

/** The settings of its own a model lists: quality and background levels ('auto' leaves them to the model), JPEG and WebP compression */
function openRouterExtras(sp: any): ExtraParam[] {
  const out: ExtraParam[] = [];
  for (const key of ['quality', 'background'] as const) {
    const values = enumOf(sp, key);
    if (values?.length) out.push({ key, kind: 'choice', values });
  }
  const c = sp.output_compression;
  if (c?.type === 'range' && typeof c.min === 'number' && typeof c.max === 'number' && c.max > c.min) out.push({ key: 'compression', kind: 'range', min: c.min, max: c.max, step: 5, default: c.max, formats: ['jpeg', 'webp'] });
  return out;
}

export function mapOpenRouterImageModel(raw: any, providerId = 'openrouter'): ImageModelInfo | null {
  if (!raw?.id) return null;
  const sp = raw.supported_parameters ?? {};
  const aspects = enumOf(sp, 'aspect_ratio');
  const resolutions = enumOf(sp, 'resolution');
  // input_references: how many images the model takes in; at least one means it needs one
  const refs = sp.input_references?.type === 'range' && sp.input_references.max > 0 ? sp.input_references : undefined;
  const name = String(raw.name ?? raw.id);
  const extras = openRouterExtras(sp);
  return {
    providerId,
    id: String(raw.id),
    name,
    privacy: 'unknown',
    traits: [],
    ...promptStyleOf(name, typeof raw.description === 'string' ? raw.description : ''),
    constraints: {
      sizes: sizeGrid(aspects?.length ? aspects : DEFAULT_ASPECTS, resolutions ?? []),
      defaultSize: [aspects?.includes('1:1') || !aspects?.length ? '1:1' : aspects[0], resolutions?.includes('1K') ? '1K' : resolutions?.[0]].filter(Boolean).join(' '),
      tierLabel: 'resolution'
    },
    pricing: {},
    ...(refs ? { references: { content: { max: Number(refs.max), ...(refs.min >= 1 ? { required: true as const } : {}) } } } : {}),
    options: { seed: sp.seed?.type === 'boolean' || !!sp.seed, negativePrompt: false, styles: false, enhance: false },
    ...(extras.length ? { extras } : {})
  };
}

/**
 * Prices out of the first endpoint's pricing lines: per image made (per-image or per-request lines only), and per
 * image put in (per image; by size or by tokens it is not known before)
 */
export function pricingFromEndpoints(json: any): ImageModelInfo['pricing'] {
  const ep = Array.isArray(json?.endpoints) ? json.endpoints[0] : json?.data?.endpoints?.[0];
  const lines: any[] = Array.isArray(ep?.pricing) ? ep.pricing : [];
  const cost = (l: any) => (typeof l?.cost_usd === 'number' ? l.cost_usd : undefined);
  const out = lines.find((l) => l?.billable === 'output_image' && (l.unit === 'image' || l.unit === 'request')) ?? lines.find((l) => l?.unit === 'request');
  const input = lines.find((l) => l?.billable === 'input_image' || l?.billable === 'input_reference');
  const each = input?.unit === 'image' ? cost(input) : undefined;
  return {
    ...(cost(out) !== undefined ? { generation: cost(out) } : {}),
    ...(each !== undefined ? { perReference: { usd: each, included: 0 } } : input ? { referencesUnpriced: true as const } : {})
  };
}

/** The images (and reported cost) of a POST /images answer */
async function readImages(res: Response): Promise<{ images: Blob[]; cost?: number }> {
  const data = await res.json();
  const items: any[] = Array.isArray(data?.data) ? data.data : [];
  const images = items.filter((x) => typeof x?.b64_json === 'string').map((x) => base64ToBlob(x.b64_json, typeof x.media_type === 'string' ? x.media_type : 'image/png'));
  return { images, cost: typeof data?.usage?.cost === 'number' ? data.usage.cost : undefined };
}

export const openrouterImageProvider: ImageProvider = {
  id: 'openrouter',
  label: 'OpenRouter',
  account: 'openrouter',
  params: {
    ...OPENROUTER_ROUTING_PARAMS,
    'provider.sort': { offered: "the connection's setting to take the cheapest endpoint" },
    model: { auto: 'the chosen model' },
    prompt: { auto: 'the prompt' },
    response_format: { auto: 'b64_json: the image comes in the answer (a URL would be on a host the app does not reach)' },
    output_format: { offered: 'the format chosen' },
    aspect_ratio: { offered: 'the aspect ratios the model list gives (supported_parameters)' },
    resolution: { offered: 'the resolutions the model list gives' },
    seed: { offered: 'the models the list says take one' },
    quality: { offered: 'the levels the model list gives' },
    background: { offered: 'the values the model list gives' },
    output_compression: { offered: 'the range the model list gives, for JPEG and WebP' },
    input_references: { offered: 'reference images, as many as the model list says (input_references)' },
    n: { out: 'single-image endpoints refuse it above 1: one request per image' },
    size: { out: 'the size goes as aspect ratio and resolution' },
    'provider.options': { out: "not yet offered: one endpoint's own options" },
    markup: { out: 'not yet offered' },
    frame_count: { out: 'not yet offered: animated GIFs' },
    frame_duration_ms: { out: 'not yet offered: animated GIFs' },
    stream: { out: 'not used: the whole image is awaited' }
  },
  listModels: (cfg, transport) => fetchModelList(transport, joinUrl(cfg.baseUrl, 'images/models'), undefined, (r) => mapOpenRouterImageModel(r, cfg.id)),
  async loadPricing(m, cfg, transport) {
    const res = await sendImageRequest(transport, joinUrl(cfg.baseUrl, `images/models/${m.id}/endpoints`), { method: 'GET', headers: { Accept: 'application/json' } }, undefined);
    const pricing = pricingFromEndpoints(await res.json());
    return Object.keys(pricing).length ? { ...m, pricing } : m;
  },
  async generate(p, m, c, refs = []) {
    const body: Record<string, unknown> = { model: p.model, prompt: p.prompt, response_format: 'b64_json', output_format: p.format, provider: openrouterRouting(c.settings, 'image') };
    if (refs.length) body.input_references = await Promise.all(refs.map(async (r) => ({ type: 'image_url', image_url: { url: await blobToDataUrl(r.image) } })));
    const { aspect, tier } = aspectAndTier(m, p);
    if (aspect) body.aspect_ratio = aspect;
    if (tier) body.resolution = tier;
    if (p.seed !== undefined) body.seed = p.seed;
    if (p.extra?.quality) body.quality = p.extra.quality;
    if (p.extra?.background) body.background = p.extra.background;
    if (p.extra?.compression !== undefined) body.output_compression = p.extra.compression;
    // One image per request (single-image endpoints refuse n above 1); variants run in parallel
    const results = await perImage(p.variants, async (i) =>
      readImages(await sendImageRequest(c.transport, joinUrl(c.config.baseUrl, 'images'), jsonPost({ ...body, ...(p.seed !== undefined ? { seed: p.seed + i } : {}) }, c.signal), c.auth))
    );
    const images = results.flatMap((r) => r.images);
    if (!images.length) throw new ImageApiError({ kind: 'server', message: t('err.noImage') });
    const costs = results.map((r) => r.cost);
    return { images, costUsd: costs.every((x) => x !== undefined) ? costs.reduce((a, b) => a! + b!, 0) : undefined };
  },
  // No limit is documented; a request too large is refused (413)
  referenceLimit: { bytes: 4_000_000, pixels: 16_777_216 },
  privacyLabel: () => ({ tone: 'zinc', label: 'OpenRouter', title: t('privacy.openrouterTitle') })
};
