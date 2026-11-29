// What every image provider shares: the model description, errors, and the request helper.
import type { AuthRef, ProviderError, Transport } from '../../../../lib/providers/types';
import type { ImageExtras, ImageParams } from '../../../../lib/db/schema';
import { classifyError, failureOf, isAbort } from '../../../../lib/providers/errors';
import { formatNumber, TranslatedError } from '../../../../lib/i18n';
import { t } from '../messages';

/** Anime model families prompted with Danbooru tags, each with its own recommended quality tags (presets.ts) */
export type TagFamily = 'animagine' | 'noobai' | 'pony' | 'illustrious';

export interface ImageModelInfo {
  providerId: string;
  id: string;
  name: string;
  privacy: 'private' | 'anonymized' | 'unknown';
  traits: string[];
  /** How the model wants its prompt: Danbooru-style tags (anime SDXL families) or natural sentences */
  promptStyle: 'tags' | 'natural';
  /** The tag family, when it is known */
  family?: TagFamily;
  /** Most characters a prompt may have, when the provider says */
  promptLimit?: number;
  constraints: {
    /** Venice models sized by width x height: what they must be divisible by */
    widthHeightDivisor?: number;
    /** Every size the model makes (see ImageSize); empty when the provider decides */
    sizes: ImageSize[];
    defaultSize?: string;
    /** What a size's tier is called in the menu ('quality' for OpenAI) */
    tierLabel?: 'resolution' | 'quality';
  };
  pricing: {
    /** USD per image when a size has no price of its own */
    generation?: number;
    /** USD per image made with reference images, when it differs from the size's price */
    withReferences?: number;
    /** USD per reference image beyond the `included` ones, for each image made */
    perReference?: { usd: number; included: number };
    /** Reference images add a cost the list does not give (billed by tokens or by size) */
    referencesUnpriced?: true;
  };
  /** Most images one request can make (default 4) */
  maxImages?: number;
  /** Images the model takes in, by role; left out when it takes none */
  references?: ReferenceCapability;
  /** Options image mode shows for this model (missing = all of them, as for Venice) */
  options?: { seed?: boolean; negativePrompt?: boolean; styles?: boolean; enhance?: boolean };
  /** The settings of its own the model takes (ImageExtras), as its list publishes them */
  extras?: ExtraParam[];
  offline?: boolean;
}

/**
 * A setting of a model's own: a number in a range, one of some values, or on/off, with the model's default (a choice
 * without one leaves it to the provider until the user picks a value). formats: it applies only to images saved in
 * one of these; withReferences: only to a request with reference images; prices: USD per image for a value, by the
 * size's tier (Venice prices its quality levels so)
 */
export type ExtraParam =
  | { key: 'steps' | 'guidance' | 'compression'; kind: 'range'; min: number; max: number; step: number; default: number; formats?: ImageParams['format'][] }
  | { key: 'quality' | 'background' | 'moderation' | 'fidelity'; kind: 'choice'; values: string[]; default?: string; withReferences?: true; prices?: Record<string, Record<string, number>> }
  | { key: 'promptRewrite'; kind: 'switch'; default: boolean };

/** Whether a value is one a model's setting takes */
function takes(s: ExtraParam, v: unknown): boolean {
  if (s.kind === 'range') return typeof v === 'number' && Number.isFinite(v) && v >= s.min && v <= s.max;
  if (s.kind === 'choice') return typeof v === 'string' && s.values.includes(v);
  return typeof v === 'boolean';
}

/** Whether a model's setting applies to a request (the format it saves in, its reference images) */
export const extraApplies = (s: ExtraParam, p: Pick<ImageParams, 'format' | 'references'>) => (s.kind !== 'range' || !s.formats || s.formats.includes(p.format)) && (s.kind !== 'choice' || !s.withReferences || !!p.references?.length);

/** A setting's value for a request: the one chosen, when the model takes it, else the model's default */
export const extraValue = (s: ExtraParam, chosen: ImageExtras | undefined) => (takes(s, chosen?.[s.key]) ? chosen![s.key] : s.default);

/**
 * The settings a request sends a model: those chosen that the model takes and that apply to the request, left out
 * where they are the model's default (undefined when none is left)
 */
export function extrasFor(m: ImageModelInfo | undefined, chosen: ImageExtras | undefined, p: Pick<ImageParams, 'format' | 'references'>): ImageExtras | undefined {
  const out: Record<string, unknown> = {};
  for (const s of m?.extras ?? []) {
    const v = chosen?.[s.key];
    if (takes(s, v) && v !== s.default && extraApplies(s, p)) out[s.key] = v;
  }
  return Object.keys(out).length ? (out as ImageExtras) : undefined;
}

/**
 * The images a model takes in. content: what to draw from, sent in order (an edit model needs one: `required`);
 * style: how to draw it. strength: it takes how strongly they apply
 */
export interface ReferenceCapability {
  content?: { max: number; required?: true; strength?: true };
  style?: { max: number; strength?: true };
}

/**
 * One size a model can make. aspect: its aspect ratio (left out when the provider names sizes its own way, as
 * NanoGPT does); tier: its level within the aspect (resolution "2K", quality "high"); price: USD per image.
 * Image mode offers the aspects and, when an aspect has several, its tiers; without aspects, one choice of size.
 */
export interface ImageSize {
  id: string;
  aspect?: string;
  tier?: string;
  price?: number;
}

/** Sizes for every pair of aspect ratio and tier (no tiers: one size per aspect) */
export function sizeGrid(aspects: string[], tiers: string[] = [], price?: (aspect: string, tier?: string) => number | undefined): ImageSize[] {
  const withPrice = (s: ImageSize): ImageSize => {
    const p = price?.(s.aspect!, s.tier);
    return p === undefined ? s : { ...s, price: p };
  };
  return tiers.length ? aspects.flatMap((aspect) => tiers.map((tier) => withPrice({ id: `${aspect} ${tier}`, aspect, tier }))) : aspects.map((aspect) => withPrice({ id: aspect, aspect }));
}

/**
 * The size a request asks for: its size id, else its aspect ratio and tier (requests saved before size ids, or a
 * size chosen for another model), else the default tier of that aspect, else the model's default
 */
export function sizeOf(m: ImageModelInfo | undefined, p: Pick<ImageParams, 'size' | 'aspectRatio' | 'resolution'>): ImageSize | undefined {
  const sizes = m?.constraints.sizes ?? [];
  const byId = sizes.find((s) => s.id === p.size);
  if (byId) return byId;
  const def = sizes.find((s) => s.id === m?.constraints.defaultSize) ?? sizes[0];
  const sameAspect = p.aspectRatio ? sizes.filter((s) => s.aspect === p.aspectRatio) : [];
  return sameAspect.find((s) => s.tier === p.resolution) ?? sameAspect.find((s) => s.tier === def?.tier) ?? sameAspect[0] ?? def;
}

/** The aspect ratio and tier to send: those of the request's size (see sizeOf), else the ones the request saved */
export function aspectAndTier(m: ImageModelInfo | undefined, p: Pick<ImageParams, 'size' | 'aspectRatio' | 'resolution'>): { aspect?: string; tier?: string } {
  const s = sizeOf(m, p);
  return { aspect: s?.aspect ?? p.aspectRatio, tier: s?.tier ?? p.resolution };
}

/** Images one request makes for a model */
export const imageCount = (p: Pick<ImageParams, 'variants'>, m: ImageModelInfo | undefined) => Math.min(m?.maxImages ?? 4, 4, Math.max(1, p.variants));

/**
 * Estimated USD for generating, times the images made: the price with references when the model has one, else the
 * chosen size's price (or the model's), plus each reference beyond those included (undefined when unknown). What
 * references cost may still be left out (referencesUnpriced)
 */
export function generationCost(p: ImageParams, m: ImageModelInfo | undefined): number | undefined {
  const refs = p.references?.length ?? 0;
  const each = (refs ? m?.pricing.withReferences : undefined) ?? extraPrice(p, m) ?? sizeOf(m, p)?.price ?? m?.pricing.generation;
  if (each === undefined) return undefined;
  const extra = refs && m?.pricing.perReference ? Math.max(0, refs - m.pricing.perReference.included) * m.pricing.perReference.usd : 0;
  return (each + extra) * imageCount(p, m);
}

/** USD per image a model's priced setting (its quality level) sets for the request's size tier, when it has one */
function extraPrice(p: ImageParams, m: ImageModelInfo | undefined): number | undefined {
  const tier = sizeOf(m, p)?.tier;
  for (const s of m?.extras ?? []) {
    if (s.kind !== 'choice' || !s.prices || !tier) continue;
    const price = s.prices[String(extraValue(s, p.extra))]?.[tier];
    if (price !== undefined) return price;
  }
  return undefined;
}

/** The request's references cost something the estimate leaves out */
export const referencesUnpriced = (p: ImageParams, m: ImageModelInfo | undefined) => !!p.references?.length && !!m?.pricing.referencesUnpriced;

/** What a model takes reference images as (content when it takes both); undefined when it takes none */
export const referenceRole = (m: ImageModelInfo | undefined) => (m?.references?.content ? 'content' : m?.references?.style ? 'style' : undefined);

/** How many reference images a model takes (0: none) */
export const referenceMax = (m: ImageModelInfo | undefined) => {
  const role = referenceRole(m);
  return role ? m!.references![role]!.max : 0;
};

/** Why a model cannot take this many reference images (needs: it takes none without one), else undefined */
export function referenceTrouble(m: ImageModelInfo | undefined, count: number): TranslatedError | undefined {
  const max = referenceMax(m);
  if (count && !max) return new TranslatedError(() => t('ref.none'));
  if (count > max) return new TranslatedError(() => t('ref.tooMany', { n: formatNumber(max) }));
  if (!count && m?.references?.content?.required) return new TranslatedError(() => t('ref.needs'));
  return undefined;
}


// Checked in this order: NoobAI is built on Illustrious and says so. "ILL" (Illustrious in model names) only in capitals
const FAMILIES: [TagFamily, RegExp][] = [
  ['animagine', /animagine/i],
  ['noobai', /noob/i],
  ['pony', /\bpony\b/i],
  ['illustrious', /illustrious|\bwai\b/i],
  ['illustrious', /\bILL\b/]
];

/**
 * How a model wants its prompt, from its name, else its description: tags for the anime families (and models
 * described as prompted with Danbooru tags), natural sentences otherwise
 */
export function promptStyleOf(name: string, description = ''): Pick<ImageModelInfo, 'promptStyle' | 'family'> {
  for (const text of [name, description]) {
    const family = FAMILIES.find(([, re]) => re.test(text))?.[0];
    if (family) return { promptStyle: 'tags', family };
  }
  return { promptStyle: /danbooru|booru|tag-driven/i.test(description) ? 'tags' : 'natural' };
}

/** A prompt's length as providers count it (code points, so an emoji is one) */
export const promptLength = (s: string) => [...s].length;

/** Whether image mode should offer an option for this model */
export const hasOption = (m: ImageModelInfo | undefined, k: keyof NonNullable<ImageModelInfo['options']>) => !m?.options || !!m.options[k];

/** Aspect ratios offered for models that take width/height instead of aspect_ratio */
export const DEFAULT_ASPECTS = ['1:1', '4:3', '3:4', '16:9', '9:16'];

/** Error from an image API, with the alternatives a provider may suggest after a content-policy rejection */
export class ImageApiError extends Error {
  constructor(
    public readonly error: ProviderError,
    public readonly suggestion?: { prompt?: string; model?: string }
  ) {
    super(error.message);
  }
}

/**
 * Send a request; network failures and non-2xx responses become ImageApiError. rejected: a provider's own reading
 * of an error response, tried first (undefined falls through to the shared one)
 */
export async function sendImageRequest(
  transport: Transport,
  url: string,
  init: RequestInit,
  auth: AuthRef | undefined,
  rejected?: (status: number, body: any) => ImageApiError | undefined
): Promise<Response> {
  let res: Response;
  try {
    res = await transport.fetch(url, init, auth);
  } catch (e) {
    if (isAbort(e)) throw e;
    throw new ImageApiError(failureOf(e));
  }
  if (!res.ok) {
    let body: any = null;
    try {
      body = await res.json();
    } catch {
      /* not JSON */
    }
    const own = rejected?.(res.status, body);
    if (own) throw own;
    throw new ImageApiError(classifyError(res.status, body, res.headers.get('retry-after')));
  }
  return res;
}

/** GET a model list and map its entries (found in data.data unless list says otherwise), dropping the ones map rejects */
export async function fetchModelList(
  transport: Transport,
  url: string,
  auth: AuthRef | undefined,
  map: (raw: unknown) => ImageModelInfo | null,
  list: (data: any) => unknown = (data) => data?.data
): Promise<ImageModelInfo[]> {
  const res = await sendImageRequest(transport, url, { method: 'GET', headers: { Accept: 'application/json' } }, auth);
  const items = list(await res.json());
  return (Array.isArray(items) ? items : []).map(map).filter((m): m is ImageModelInfo => !!m);
}

export const jsonPost = (body: unknown, signal?: AbortSignal): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
  body: JSON.stringify(body),
  signal
});

/** Run one request per image for providers that make one image per call (in parallel, at most 4) */
export async function perImage<T>(count: number, run: (i: number) => Promise<T>): Promise<T[]> {
  return Promise.all(Array.from({ length: Math.min(4, Math.max(1, count)) }, (_, i) => run(i)));
}
