// OpenRouter image API: keyless model list (/images/models),
// prices per model from /images/models/{id}/endpoints (fetched when the model is chosen),
// POST /images with response_format b64_json. The request's reported cost is recorded as spend.
// Models that take input_references make images from images (sent there as data: URLs); some need one.
import { joinUrl } from '../../../../lib/providers/send';
import { OPENROUTER_ROUTING_PARAMS, openrouterRouting } from '../../../../lib/providers/presets/openrouter';
import { blobToDataUrl } from '../../../../lib/base64';
import { ProviderFailure } from '../../../../lib/providers/errors';
import { b64Images, fetchModelList, getJson, jsonPost, send } from '../../api';
import { timeOf } from '../../../../lib/providers/presets/hosts';
import { fieldsOf, finiteOf, listOf, stringOf, stringsOf } from '../../../../lib/parse';
import type { ImageProvider } from './types';
import { aspectAndTier, perImage, promptStyleOf, sizeGrid, type ExtraParam, type ImageModelInfo } from './common';
import { ASPECTS } from '../settings';
import { t } from '../messages';

function enumOf(sp: Record<string, unknown>, k: string): string[] | undefined {
  const p = fieldsOf(sp[k]);
  return p.type === 'enum' && Array.isArray(p.values) ? stringsOf(p.values).filter((v) => v !== 'auto') : undefined;
}

/** The settings of its own a model lists: quality and background levels ('auto' leaves them to the model), JPEG and WebP compression */
function openRouterExtras(sp: Record<string, unknown>): ExtraParam[] {
  const out: ExtraParam[] = [];
  for (const key of ['quality', 'background'] as const) {
    const values = enumOf(sp, key);
    if (values?.length) out.push({ key, kind: 'choice', values });
  }
  const c = fieldsOf(sp.output_compression);
  const [min, max] = [finiteOf(c.min), finiteOf(c.max)];
  if (c.type === 'range' && min !== undefined && max !== undefined && max > min) out.push({ key: 'compression', kind: 'range', min, max, step: 5, default: max, formats: ['jpeg', 'webp'] });
  return out;
}

export function mapOpenRouterImageModel(raw: unknown, providerId = 'openrouter'): ImageModelInfo | null {
  const r = fieldsOf(raw);
  const id = stringOf(r.id);
  if (!id) return null;
  const sp = fieldsOf(r.supported_parameters);
  const aspects = enumOf(sp, 'aspect_ratio');
  const resolutions = enumOf(sp, 'resolution');
  // input_references: how many images the model takes in; at least one means it needs one
  const inputs = fieldsOf(sp.input_references);
  const maxRefs = inputs.type === 'range' ? finiteOf(inputs.max) : undefined;
  const name = stringOf(r.name) ?? id;
  const extras = openRouterExtras(sp);
  return {
    providerId,
    id,
    name,
    privacy: 'unknown',
    traits: [],
    releasedAt: timeOf(r.created),
    ...promptStyleOf(name, stringOf(r.description)),
    constraints: {
      sizes: sizeGrid(aspects?.length ? aspects : ASPECTS, resolutions ?? []),
      defaultSize: [aspects?.includes('1:1') || !aspects?.length ? '1:1' : aspects[0], resolutions?.includes('1K') ? '1K' : resolutions?.[0]].filter(Boolean).join(' '),
      tierLabel: 'resolution'
    },
    pricing: {},
    ...(maxRefs !== undefined && maxRefs > 0 ? { references: { content: { max: maxRefs, ...((finiteOf(inputs.min) ?? 0) >= 1 ? { required: true as const } : {}) } } } : {}),
    ...(sp.seed ? { options: ['seed' as const] } : {}),
    ...(extras.length ? { extras } : {})
  };
}

/**
 * Prices out of the first endpoint's pricing lines: per image made (per-image or per-request lines only), and per
 * image put in (per image; by size or by tokens it is not known before)
 */
export function pricingFromEndpoints(json: unknown): ImageModelInfo['pricing'] {
  const j = fieldsOf(json);
  const ep = fieldsOf(listOf(Array.isArray(j.endpoints) ? j.endpoints : fieldsOf(j.data).endpoints)[0]);
  const lines = listOf(ep.pricing).map(fieldsOf);
  const cost = (l: Record<string, unknown> | undefined) => finiteOf(l?.cost_usd);
  const out = lines.find((l) => l.billable === 'output_image' && (l.unit === 'image' || l.unit === 'request')) ?? lines.find((l) => l.unit === 'request');
  const input = lines.find((l) => l.billable === 'input_image' || l.billable === 'input_reference');
  const each = input?.unit === 'image' ? cost(input) : undefined;
  const generation = cost(out);
  return {
    ...(generation !== undefined ? { generation } : {}),
    ...(each !== undefined ? { perReference: { usd: each, included: 0 } } : input ? { referencesUnpriced: true as const } : {})
  };
}

/** The images (and reported cost) of a POST /images answer */
async function readImages(res: Response): Promise<{ images: Blob[]; cost?: number }> {
  const data: unknown = await res.json();
  const images = b64Images(data, (x) => stringOf(x.media_type) ?? 'image/png');
  return { images, cost: finiteOf(fieldsOf(fieldsOf(data).usage).cost) };
}

export const openrouterImageProvider: ImageProvider = {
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
  listModels: (c) => fetchModelList(c, joinUrl(c.config.baseUrl, 'images/models'), (r) => mapOpenRouterImageModel(r, c.config.id)),
  async loadPricing(m, c) {
    const pricing = pricingFromEndpoints(await getJson(c, joinUrl(c.config.baseUrl, `images/models/${m.id}/endpoints`)));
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
      readImages(await send(c, joinUrl(c.config.baseUrl, 'images'), jsonPost({ ...body, ...(p.seed !== undefined ? { seed: p.seed + i } : {}) }, c.signal)))
    );
    const images = results.flatMap((r) => r.images);
    if (!images.length) throw new ProviderFailure({ kind: 'server', message: t('err.noImage') });
    const costs = results.map((r) => r.cost);
    return { images, costUsd: costs.every((x) => x !== undefined) ? costs.reduce((a, b) => a + b, 0) : undefined };
  },
  // No limit is documented; a request too large is refused (413)
  referenceLimit: { bytes: 4_000_000, pixels: 16_777_216 },
  privacyLabel: () => ({ tone: 'zinc', label: 'OpenRouter', title: t('privacy.openrouterTitle') })
};
