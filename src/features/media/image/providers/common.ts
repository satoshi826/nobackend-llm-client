// What every image provider shares: the model description, its sizes, prices, reference images and options.
import { IMAGE_FORMATS, type ImageExtras, type ImageParams } from '../../records';
import { MODEL_PRIVACIES, type ModelPrivacy } from '../../api';
import { booleanOf, fieldsOf, finiteOf, isOneOf, isRecord, listOf, recordOf, stringOf, stringsOf } from '../../../../lib/parse';
import { formatNumber, TranslatedError } from '../../../../lib/i18n';
import { t } from '../messages';

/** Anime model families prompted with Danbooru tags, each with its own recommended quality tags (presets.ts) */
export const TAG_FAMILIES = ['animagine', 'noobai', 'pony', 'illustrious'] as const;
export type TagFamily = (typeof TAG_FAMILIES)[number];

/** What a provider's own list marks a model as */
export const MODEL_MARKS = ['highest quality', 'recommended', 'featured', 'fastest'] as const;
export type ModelMark = (typeof MODEL_MARKS)[number];

export interface ImageModelInfo {
  providerId: string;
  id: string;
  name: string;
  privacy: ModelPrivacy;
  traits: string[];
  /** What its provider's list says of it, in the app's words (undefined: nothing); a price or an age says nothing of quality */
  marks?: ModelMark[];
  /** When it came out or was added, as the list gives it (ms) */
  releasedAt?: number;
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
  /** The options of image mode the model takes (none when left out) */
  options?: ImageOption[];
  /** The settings of its own the model takes (ImageExtras), as its list publishes them */
  extras?: ExtraParam[];
  offline?: boolean;
}

/**
 * A setting of a model's own: a number in a range, one of some values, or on/off, with the model's default (a choice
 * without one leaves it to the provider until the user picks a value). formats: it applies only to images saved in
 * one of these; prices: USD per image for a value, by the size's tier (Venice prices its quality levels so)
 */
export type ExtraParam =
  | { key: 'steps' | 'guidance' | 'compression'; kind: 'range'; min: number; max: number; step: number; default: number; formats?: ImageParams['format'][] }
  | { key: 'quality' | 'background' | 'moderation'; kind: 'choice'; values: string[]; default?: string; prices?: Record<string, Record<string, number>> }
  | { key: 'promptRewrite'; kind: 'switch'; default: boolean };

type Extra<K extends ExtraParam['kind']> = Extract<ExtraParam, { kind: K }>;

/** A model as the app stored it (its cached list): undefined when a field it must have is missing or of another type */
export function imageModelInfoOf(v: unknown): ImageModelInfo | undefined {
  const f = fieldsOf(v);
  const providerId = stringOf(f.providerId);
  const id = stringOf(f.id);
  const name = stringOf(f.name);
  if (providerId === undefined || id === undefined || name === undefined || !isOneOf(MODEL_PRIVACIES, f.privacy) || !isOneOf(['tags', 'natural'], f.promptStyle) || !isRecord(f.constraints) || !isRecord(f.pricing)) return undefined;
  const c = f.constraints;
  const p = f.pricing;
  const perReference = fieldsOf(p.perReference);
  const usd = finiteOf(perReference.usd);
  const included = finiteOf(perReference.included);
  return {
    providerId,
    id,
    name,
    privacy: f.privacy,
    traits: stringsOf(f.traits),
    marks: Array.isArray(f.marks) ? f.marks.filter((x) => isOneOf(MODEL_MARKS, x)) : undefined,
    releasedAt: finiteOf(f.releasedAt),
    promptStyle: f.promptStyle,
    family: isOneOf(TAG_FAMILIES, f.family) ? f.family : undefined,
    promptLimit: finiteOf(f.promptLimit),
    constraints: {
      widthHeightDivisor: finiteOf(c.widthHeightDivisor),
      sizes: listOf(c.sizes).flatMap((x) => {
        const s = fieldsOf(x);
        const sizeId = stringOf(s.id);
        return sizeId === undefined ? [] : [{ id: sizeId, aspect: stringOf(s.aspect), tier: stringOf(s.tier), price: finiteOf(s.price) }];
      }),
      defaultSize: stringOf(c.defaultSize),
      tierLabel: isOneOf(['resolution', 'quality'], c.tierLabel) ? c.tierLabel : undefined
    },
    pricing: {
      generation: finiteOf(p.generation),
      withReferences: finiteOf(p.withReferences),
      perReference: usd === undefined || included === undefined ? undefined : { usd, included },
      referencesUnpriced: p.referencesUnpriced === true ? true : undefined
    },
    maxImages: finiteOf(f.maxImages),
    references: isRecord(f.references) ? referencesOf(f.references) : undefined,
    options: Array.isArray(f.options) ? f.options.filter((x) => isOneOf(IMAGE_OPTIONS, x)) : undefined,
    extras: Array.isArray(f.extras) ? f.extras.flatMap((x) => extraParamOf(x) ?? []) : undefined,
    offline: booleanOf(f.offline)
  };
}

function referencesOf(r: Record<string, unknown>): ReferenceCapability {
  const content = fieldsOf(r.content);
  const style = fieldsOf(r.style);
  const contentMax = finiteOf(content.max);
  const styleMax = finiteOf(style.max);
  return {
    content: contentMax === undefined ? undefined : { max: contentMax, required: content.required === true ? true : undefined, strength: content.strength === true ? true : undefined },
    style: styleMax === undefined ? undefined : { max: styleMax, strength: style.strength === true ? true : undefined }
  };
}

function extraParamOf(v: unknown): ExtraParam | undefined {
  const f = fieldsOf(v);
  if (f.kind === 'range' && isOneOf(['steps', 'guidance', 'compression'], f.key)) {
    const [min, max, step, def] = [f.min, f.max, f.step, f.default].map(finiteOf);
    if (min === undefined || max === undefined || step === undefined || def === undefined) return undefined;
    return { key: f.key, kind: 'range', min, max, step, default: def, formats: Array.isArray(f.formats) ? f.formats.filter((x) => isOneOf(IMAGE_FORMATS, x)) : undefined };
  }
  if (f.kind === 'choice' && isOneOf(['quality', 'background', 'moderation'], f.key)) {
    return { key: f.key, kind: 'choice', values: stringsOf(f.values), default: stringOf(f.default), prices: isRecord(f.prices) ? recordOf(f.prices, (x) => recordOf(x, finiteOf)) : undefined };
  }
  if (f.kind === 'switch' && f.key === 'promptRewrite') {
    const def = booleanOf(f.default);
    return def === undefined ? undefined : { key: 'promptRewrite', kind: 'switch', default: def };
  }
  return undefined;
}

/** The value chosen for a model's setting, when the model takes it */
function taken(s: ExtraParam, chosen: ImageExtras | undefined): number | string | boolean | undefined {
  switch (s.kind) {
    case 'range': {
      const v = chosen?.[s.key];
      return typeof v === 'number' && Number.isFinite(v) && v >= s.min && v <= s.max ? v : undefined;
    }
    case 'choice': {
      const v = chosen?.[s.key];
      return typeof v === 'string' && s.values.includes(v) ? v : undefined;
    }
    case 'switch': {
      const v = chosen?.[s.key];
      return typeof v === 'boolean' ? v : undefined;
    }
  }
}

/** Whether a model's setting applies to a request (the format it saves in) */
export const extraApplies = (s: ExtraParam, p: Pick<ImageParams, 'format'>) => s.kind !== 'range' || !s.formats || s.formats.includes(p.format);

/** A setting's value for a request: the one chosen, when the model takes it, else the model's default */
export function extraValue(s: Extra<'range'>, chosen: ImageExtras | undefined): number;
export function extraValue(s: Extra<'choice'>, chosen: ImageExtras | undefined): string | undefined;
export function extraValue(s: Extra<'switch'>, chosen: ImageExtras | undefined): boolean;
export function extraValue(s: ExtraParam, chosen: ImageExtras | undefined): number | string | boolean | undefined;
export function extraValue(s: ExtraParam, chosen: ImageExtras | undefined) {
  return taken(s, chosen) ?? s.default;
}

/**
 * The settings a request sends a model: those chosen that the model takes and that apply to the request, left out
 * where they are the model's default (undefined when none is left)
 */
export function extrasFor(m: ImageModelInfo | undefined, chosen: ImageExtras | undefined, p: Pick<ImageParams, 'format'>): ImageExtras | undefined {
  const out: Record<string, unknown> = {};
  for (const s of m?.extras ?? []) {
    const v = taken(s, chosen);
    if (v !== undefined && v !== s.default && extraApplies(s, p)) out[s.key] = v;
  }
  return Object.keys(out).length ? out : undefined;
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
  const size = (aspect: string, tier?: string): ImageSize => {
    const p = price?.(aspect, tier);
    return { ...(tier === undefined ? { id: aspect, aspect } : { id: `${aspect} ${tier}`, aspect, tier }), ...(p === undefined ? {} : { price: p }) };
  };
  return tiers.length ? aspects.flatMap((aspect) => tiers.map((tier) => size(aspect, tier))) : aspects.map((aspect) => size(aspect));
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
export const referenceMax = (m: ImageModelInfo | undefined) => m?.references?.content?.max ?? m?.references?.style?.max ?? 0;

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

const IMAGE_OPTIONS = ['seed', 'negativePrompt', 'styles', 'enhance'] as const;
export type ImageOption = (typeof IMAGE_OPTIONS)[number];

/** Whether image mode should offer an option for this model (every one while the model is not known) */
export const hasOption = (m: ImageModelInfo | undefined, k: ImageOption) => !m || !!m.options?.includes(k);

/** Run one request per image for providers that make one image per call (in parallel, at most 4) */
export async function perImage<T>(count: number, run: (i: number) => Promise<T>): Promise<T[]> {
  return Promise.all(Array.from({ length: Math.min(4, Math.max(1, count)) }, (_, i) => run(i)));
}
