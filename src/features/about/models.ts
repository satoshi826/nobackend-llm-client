// list_models: the models this app can use now, one line each, from the model lists it has loaded (no request is
// made), so a model can compare them or suggest one. It holds what the app knows of each model and nothing of the
// user's: no key, no setting, no conversation
import type { ModelCapabilities, ModelInfo } from '../../lib/providers/types';
import type { Tool } from '../../lib/tools/types';
import { enabledProviders, modelsStates, visibleModels } from '../../state/models';
import { loadedImageModels, loadedVideoModels, type ImageModelInfo, type VideoModelInfo } from '../media';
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
}

/** One model as the tool lists it */
interface Entry {
  kind: Kind;
  providerId: string;
  /** What a query is matched against: id, name, description, family (lower case) */
  text: string;
  capabilities: string[];
  line: string;
}

const usd = (n: number) => `$${+n.toPrecision(4)}`;
const range = (xs: number[]) => {
  const lo = Math.min(...xs);
  const hi = Math.max(...xs);
  return lo === hi ? usd(lo) : `${usd(lo)}-${usd(hi)}`;
};
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const PRIVACY = { private: 'no data retention', anonymized: 'relayed to its vendor, anonymized', unknown: 'unknown' } as const;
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

function imageEntry(m: ImageModelInfo): Entry {
  const refs = m.references;
  const caps = [refs?.content && 'image_references', refs?.style && 'style_references'].filter((x): x is string => !!x);
  const prices = [m.pricing.generation, ...m.constraints.sizes.map((s) => s.price)].filter((x): x is number => x !== undefined);
  const extra = m.pricing.perReference;
  return {
    kind: 'image',
    providerId: m.providerId,
    text: `${m.id} ${m.name} ${m.family ?? ''}`.toLowerCase(),
    capabilities: caps,
    line: line([
      `${m.id} [${m.providerId}] image`,
      prices.length ? `${range(prices)} per image` : 'price unknown',
      m.pricing.withReferences !== undefined && `${usd(m.pricing.withReferences)} per image with references`,
      extra && `+${usd(extra.usd)} per reference beyond ${extra.included}`,
      m.pricing.referencesUnpriced && 'references cost extra (not listed)',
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

/** Why a provider in use has no list to read, for each one that has none */
type NotLoaded = { kind: Kind; providerId: string; why: string };

/** Every model the app can use now, and the providers in use whose list is not there */
async function catalog(): Promise<{ entries: Entry[]; notLoaded: NotLoaded[] }> {
  const [images, videos] = await Promise.all([loadedImageModels(), loadedVideoModels()]);
  const chat = visibleModels.value;
  const chatWhy = (id: string) => {
    const st = modelsStates.value[id];
    return st?.loading ? 'it is loading now' : st?.error ? `it failed to load (${st.error.kind})` : st?.needsKey ? 'it loads once the key is unlocked' : 'not loaded yet';
  };
  const notLoaded: NotLoaded[] = [
    ...enabledProviders.value.filter((p) => !chat.some((m) => m.providerId === p.id)).map((p) => ({ kind: 'chat' as const, providerId: p.id, why: chatWhy(p.id) })),
    ...images.filter((x) => !x.list).map((x) => ({ kind: 'image' as const, providerId: x.providerId, why: 'not loaded yet; it loads when the user opens image mode or Settings → Images' })),
    ...videos.filter((x) => !x.list).map((x) => ({ kind: 'video' as const, providerId: x.providerId, why: 'not loaded yet; it loads when the user opens video mode' }))
  ];
  const entries = [
    ...chat.map(chatEntry),
    ...images.flatMap((x) => (x.list ?? []).filter((m) => !m.offline).map(imageEntry)),
    ...videos.flatMap((x) => (x.list ?? []).filter((m) => !m.offline).map(videoEntry))
  ];
  return { entries, notLoaded };
}

export async function listModels(i: ListModelsInput): Promise<string> {
  const { entries, notLoaded } = await catalog();
  const terms = (i.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const matches = entries.filter(
    (e) =>
      (!i.kind || e.kind === i.kind) &&
      (!i.provider || e.providerId === i.provider) &&
      (!i.capability || e.capabilities.includes(i.capability)) &&
      terms.every((term) => e.text.includes(term))
  );
  const out = matches.length ? matches.slice(0, MAX_MODELS).map((e) => `- ${e.line}`) : ['No model matches.'];
  if (matches.length > MAX_MODELS) out.push(`${matches.length - MAX_MODELS} more; narrow with query/kind/capability/provider`);
  for (const n of notLoaded) if ((!i.kind || n.kind === i.kind) && (!i.provider || n.providerId === i.provider)) out.push(`No ${n.kind} models of ${n.providerId}: ${n.why}.`);
  return out.join('\n');
}

export function makeListModelsTool(): Tool<ListModelsInput> {
  const providers = enabledProviders.value.map((p) => p.id);
  return {
    name: LIST_MODELS,
    get label() {
      return t('listModels');
    },
    description: `Lists the models this app can use now, one line each, from the model lists it has loaded: id, [provider], kind, prices (USD per MTok in/out for chat, per image, per second of video), context length, capabilities, release date and privacy (no data retention, relayed, or unknown); for image models also reference images and prompt style. At most ${MAX_MODELS}; narrow with the arguments, all optional. Call it when the user asks which model to use, or about models' prices or features.`,
    deferred: 'the models the app can use now, with prices, capabilities and privacy, to compare or suggest one',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Words that must all appear in the id, name, description or family' },
        kind: { type: 'string', enum: [...KINDS] },
        capability: { type: 'string', enum: CAPABILITIES, description: 'image_references: images to draw from; style_references: images of a style; first_frame: a video from an image' },
        provider: providers.length ? { type: 'string', enum: providers } : { type: 'string' }
      }
    },
    risk: 'read',
    defaultPermission: 'allow',
    summarize: (i) => [i.kind, i.capability, i.provider, i.query].filter(Boolean).join(', '),
    prepare: (raw) => (raw ?? {}) as ListModelsInput,
    execute: async (i) => ({ content: await listModels(i) })
  };
}
