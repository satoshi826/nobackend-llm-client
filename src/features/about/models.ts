// list_models: the models this app can use now, one line each, from the model lists it has loaded (only a price a
// provider lists apart is asked for), so a model can compare them, suggest one, or name one to generate_image. Of the
// user's it holds the image model they set and their bookmarked image models with the notes they wrote: no key, no
// conversation
import type { ModelCapabilities, ModelInfo } from '../../lib/providers/types';
import type { Conversation } from '../../lib/db/schema';
import type { Tool } from '../../lib/tools/types';
import { args, boolean, oneOf, optional, string } from '../../lib/tools/args';
import { enabledProviders, modelsStates, visibleModels } from '../../state/models';
import { AS_TAGS, imageChoices, loadedImageModels, loadedVideoModels, loadImagePrice, type ImageModelInfo, type VideoModelInfo } from '../media/logic';
import { t } from './messages';

export const LIST_MODELS = 'list_models';
/** Most models one call lists */
export const MAX_MODELS = 50;

const KINDS = ['chat', 'image', 'video'] as const;
type Kind = (typeof KINDS)[number];

/** The chat capabilities, by the names the tool takes */
const CHAT_CAPABILITIES = {
  vision: 'vision',
  tools: 'tools',
  reasoning: 'reasoning',
  web_search: 'webSearch',
  json_schema: 'jsonSchema',
  image_output: 'imageOutput'
} as const satisfies Record<string, keyof ModelCapabilities>;
/** image_references: images to draw from; style_references: images of how to draw; first_frame: a video from an image */
const CAPABILITIES = [...Object.keys(CHAT_CAPABILITIES), 'image_references', 'style_references', 'first_frame', 'audio'];

export interface ListModelsInput {
  query?: string;
  kind?: Kind;
  capability?: string;
  provider?: string;
  /** Image models: also those not bookmarked */
  all?: boolean;
}

/** One model as the tool lists it */
interface Entry {
  kind: Kind;
  providerId: string;
  /** What a query is matched against: id, name, description, family (lower case) */
  text: string;
  capabilities: string[];
  line: string;
  /** An image model prompted with tags */
  tags?: boolean;
}

const usd = (n: number) => `$${+n.toPrecision(4)}`;
const range = (xs: number[]) => {
  const lo = Math.min(...xs);
  const hi = Math.max(...xs);
  return lo === hi ? usd(lo) : `${usd(lo)}-${usd(hi)}`;
};
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const PRIVACY = { private: 'no data retention', anonymized: 'relayed to its vendor, anonymized', device: "runs on the user's machine", cloud: "passed on by the user's server to its maker's cloud", unknown: 'unknown' } as const;
const privacy = (p: keyof typeof PRIVACY | undefined) => `privacy: ${PRIVACY[p ?? 'unknown']}`;
const line = (parts: (string | false | 0 | undefined)[]) => parts.filter(Boolean).join('; ');

function chatEntry(m: ModelInfo): Entry {
  const caps = Object.entries(CHAT_CAPABILITIES)
    .filter(([, key]) => m.capabilities[key])
    .map(([name]) => name);
  const p = m.pricing;
  return {
    kind: 'chat',
    providerId: m.providerId,
    text: `${m.id} ${m.name} ${m.description ?? ''}`.toLowerCase(),
    capabilities: caps,
    line: line([
      `${m.id} [${m.providerId}] chat`,
      m.contextLength && `context ${m.contextLength}`,
      p && (p.inputPerMTok !== undefined || p.outputPerMTok !== undefined) ? `${p.inputPerMTok === undefined ? '?' : usd(p.inputPerMTok)} in, ${p.outputPerMTok === undefined ? '?' : usd(p.outputPerMTok)} out per MTok` : 'price unknown',
      caps.length > 0 && caps.join(', '),
      m.releasedAt && `released ${day(m.releasedAt)}`,
      privacy(m.privacy),
      m.deprecated && `deprecated${m.deprecated.date ? ` ${m.deprecated.date}` : ''}`
    ])
  };
}

/** The user's choices among the image models: the one used when a call names none, and the bookmarked ones with their notes */
type Choices = Awaited<ReturnType<typeof imageChoices>>;

const refOf = (m: ImageModelInfo) => `${m.providerId}|${m.id}`;

function imageEntry(m: ImageModelInfo, { used, bookmarks }: Choices): Entry {
  const ref = refOf(m);
  const note = Object.hasOwn(bookmarks, ref) ? (bookmarks[ref] ?? '').trim() : undefined;
  // The largest named size: '4K' of '1K', '2K', '4K'
  const largest = m.constraints.tierLabel === 'resolution' ? m.constraints.sizes.flatMap((s) => (/^\d+K$/.test(s.tier ?? '') ? [parseInt(s.tier ?? '')] : [])).sort((a, b) => b - a)[0] : undefined;
  const refs = m.references;
  const caps = [refs?.content && 'image_references', refs?.style && 'style_references'].filter((x): x is string => !!x);
  const prices = [m.pricing.generation, ...m.constraints.sizes.map((s) => s.price)].filter((x): x is number => x !== undefined);
  const extra = m.pricing.perReference;
  return {
    kind: 'image',
    providerId: m.providerId,
    text: `${m.id} ${m.name} ${m.family ?? ''} ${note ?? ''}`.toLowerCase(),
    capabilities: caps,
    tags: m.promptStyle === 'tags',
    line: line([
      `${m.id} [${m.providerId}] image`,
      ref === used && 'the one the user set',
      note !== undefined && (note ? `bookmarked, the user's note: ${JSON.stringify(note)}` : 'bookmarked'),
      prices.length ? `${range(prices)} per image` : 'price unknown',
      m.pricing.withReferences !== undefined && `${usd(m.pricing.withReferences)} per image with references`,
      extra && `+${usd(extra.usd)} per reference beyond ${extra.included}`,
      m.pricing.referencesUnpriced && 'references cost extra (not listed)',
      m.marks && `marked by ${m.providerId}: ${m.marks.join(', ')}`,
      largest && `up to ${largest}K`,
      m.releasedAt && `released ${day(m.releasedAt)}`,
      refs?.content && `references: up to ${refs.content.max}${refs.content.required ? ', needs one (edits)' : ''}`,
      refs?.style && `style references: up to ${refs.style.max}`,
      m.promptStyle === 'tags' && `prompt: Danbooru tags${m.family ? ` (${m.family})` : ''}`,
      privacy(m.privacy)
    ])
  };
}

const VIDEO_INPUT = { text: 'from text', image: 'from a first frame', either: 'from text or a first frame' } as const;

function videoEntry(m: VideoModelInfo): Entry {
  const caps = [m.input !== 'text' && 'first_frame', m.audio !== 'none' && 'audio'].filter((x): x is string => !!x);
  const perSecond = Object.values(m.perSecond ?? {});
  return {
    kind: 'video',
    providerId: m.providerId,
    text: `${m.id} ${m.name}`.toLowerCase(),
    capabilities: caps,
    line: line([
      `${m.id} [${m.providerId}] video`,
      perSecond.length ? `${range(perSecond)} per second` : 'price unknown',
      VIDEO_INPUT[m.input],
      m.durations.length > 0 && m.durations.map((s) => `${s}s`).join('/'),
      m.resolutions.length > 0 && m.resolutions.join('/'),
      m.audio !== 'none' && `audio ${m.audio}`,
      privacy(m.privacy)
    ])
  };
}

/**
 * The image models to list: the one the user set, then those they bookmarked, then the others, which are only counted
 * (left) while there are bookmarks and the call narrows nothing down
 */
async function imageCatalog(conv: Conversation, i: ListModelsInput) {
  const choices = await imageChoices(conv);
  const usable = async () => (await loadedImageModels()).flatMap((x) => (x.list ?? []).filter((m) => !m.offline));
  const rank = (m: ImageModelInfo) => (refOf(m) === choices.used ? 0 : Object.hasOwn(choices.bookmarks, refOf(m)) ? 1 : 2);
  const all = await usable();
  const short = !i.all && !i.query && !i.capability && !i.provider && all.some((m) => rank(m) === 1);
  const listed = (m: ImageModelInfo) => !short || rank(m) < 2;
  // Prices some providers list apart
  if (i.kind === 'image') await Promise.all(all.filter((m) => listed(m) && (!i.provider || m.providerId === i.provider)).map(loadImagePrice));
  const images = await loadedImageModels();
  const list = (await usable()).filter(listed).sort((a, b) => rank(a) - rank(b));
  return { list, left: all.length - list.length, choices, images };
}

/** Why a provider in use has no list to read, for each one that has none */
type NotLoaded = { kind: Kind; providerId: string; why: string };

/** Every model the app can use now (image models: see imageCatalog), and the providers in use whose list is not there */
async function catalog(conv: Conversation, i: ListModelsInput): Promise<{ entries: Entry[]; notLoaded: NotLoaded[]; left: number }> {
  const { list, left, choices, images } = await imageCatalog(conv, i);
  const videos = await loadedVideoModels();
  const chat = visibleModels.value;
  const chatWhy = (id: string) => {
    const st = modelsStates.value[id];
    return st?.loading ? 'it is loading now' : st?.error ? `it failed to load (${st.error.kind})` : st?.needsKey ? 'it loads once the key is set' : 'not loaded yet';
  };
  const notLoaded: NotLoaded[] = [
    ...enabledProviders.value.filter((p) => !chat.some((m) => m.providerId === p.id)).map((p) => ({ kind: 'chat' as const, providerId: p.id, why: chatWhy(p.id) })),
    ...images.filter((x) => !x.list).map((x) => ({ kind: 'image' as const, providerId: x.providerId, why: 'not loaded yet; it loads when the user opens image mode or Settings → Images' })),
    ...videos.filter((x) => !x.list).map((x) => ({ kind: 'video' as const, providerId: x.providerId, why: 'not loaded yet; it loads when the user opens video mode' }))
  ];
  const entries = [
    ...chat.map(chatEntry),
    ...list.map((m) => imageEntry(m, choices)),
    ...videos.flatMap((x) => (x.list ?? []).filter((m) => !m.offline).map(videoEntry))
  ];
  return { entries, notLoaded, left };
}

export async function listModels(conv: Conversation, i: ListModelsInput): Promise<string> {
  const { entries, notLoaded, left } = await catalog(conv, i);
  const terms = (i.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const matches = entries.filter(
    (e) =>
      (!i.kind || e.kind === i.kind) &&
      (!i.provider || e.providerId === i.provider) &&
      (!i.capability || e.capabilities.includes(i.capability)) &&
      terms.every((term) => e.text.includes(term))
  );
  const out = matches.length ? matches.slice(0, MAX_MODELS).map((e) => `- ${e.line}`) : [i.query ? 'No model matches: call again without query, or with fewer words.' : 'No model matches.'];
  if (matches.length > MAX_MODELS) out.push(`${matches.length - MAX_MODELS} more; narrow with query/kind/capability/provider`);
  if (left && (!i.kind || i.kind === 'image')) out.push(`${left} other image model${left > 1 ? 's' : ''} the user has not bookmarked: call again with all: true if none of these fits.`);
  if (i.kind === 'image' && matches.some((e) => e.tags)) out.push(`To a model prompted with Danbooru tags, ${AS_TAGS}`);
  for (const n of notLoaded) if ((!i.kind || n.kind === i.kind) && (!i.provider || n.providerId === i.provider)) out.push(`No ${n.kind} models of ${n.providerId}: ${n.why}.`);
  return out.join('\n');
}

/** deferred: sent as a line of load_tools (no other tool offered leads to it) */
export function makeListModelsTool(conv: Conversation, deferred: boolean): Tool<ListModelsInput> {
  const providers = enabledProviders.value.map((p) => p.id);
  const a = args(LIST_MODELS, {
    query: optional(string({ description: 'Words that must all be in the id, name, description or note.' })),
    kind: optional(oneOf(KINDS)),
    capability: optional(oneOf(CAPABILITIES, { description: 'image_references: makes an image from other images; style_references: takes the style of other images; first_frame: makes a video from an image.' })),
    provider: optional(providers.length ? oneOf(providers) : string()),
    all: optional(boolean({ description: 'Image models: true lists all, not only the bookmarked ones.' }))
  });
  return {
    name: LIST_MODELS,
    get label() {
      return t('listModels');
    },
    description:
      "List the models this app can use, each with its price, context length, capabilities, release date and privacy, and for image models what their provider marks them as and the user's own notes. Use it when the user asks which model to use, or what one costs or can do, and to choose a model for generate_image.",
    ...(deferred ? { deferred: 'the models this app can use, with prices and features: which model to use, what one costs or can do' } : {}),
    parameters: a.schema,
    risk: 'read',
    defaultPermission: 'allow',
    parallel: true,
    summarize: (i) => [i.kind, i.capability, i.provider, i.query].filter(Boolean).join(', '),
    prepare: a.parse,
    execute: async (i) => ({ content: await listModels(conv, i) })
  };
}
