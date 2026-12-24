// The providers and model lists of image and video work, one pattern for both kinds: the adapters by id, what a call
// to one takes, each provider's model list (every provider in use, each list cached for 6 hours), a model by its id or
// its reference, who sees the prompt, and what an answer keeps of an error.
import { computed, effect, signal, type ReadonlySignal } from '@preact/signals';
import * as repo from '../../lib/db/repo';
import type { MessageError } from '../../lib/db/schema';
import type { ProviderError } from '../../lib/providers/types';
import { ENDPOINTS } from '../../lib/providers/endpoints';
import { ProviderFailure } from '../../lib/providers/errors';
import { providerConfigOf } from '../../lib/keys/accounts';
import { plainTransport } from '../../lib/providers/transport';
import { vaultTransport } from '../../lib/vault/client';
import { authFor } from '../../state/keys';
import { readCurrent } from '../../state/read-current';
import { connectionSettingsOf } from '../../state/request-helpers';
import { showToast } from '../../state/toast';
import type { CallContext, PrivacyLabel } from './api';
import { providerName, type ImageProviderId, type VideoProviderId } from './state';
import type { ImageProvider } from './image/providers/types';
import type { VideoProvider } from './video/providers/types';
import { veniceImageProvider } from './image/providers/venice';
import { openrouterImageProvider } from './image/providers/openrouter';
import { geminiImageProvider } from './image/providers/gemini';
import { openaiImageProvider } from './image/providers/openai';
import { deepinfraImageProvider, nanogptImageProvider, togetherImageProvider } from './image/providers/hosts';
import { veniceVideoProvider } from './video/providers/venice';
import { openrouterVideoProvider } from './video/providers/openrouter';
import { geminiVideoProvider } from './video/providers/gemini';
import { fieldsOf, finiteOf, listOf, messageOf } from '../../lib/parse';

/** Each provider's adapter, by its id (state.ts lists them in menu order) */
export const PROVIDERS: { image: Record<ImageProviderId, ImageProvider>; video: Record<VideoProviderId, VideoProvider> } = {
  image: {
    venice: veniceImageProvider,
    openrouter: openrouterImageProvider,
    gemini: geminiImageProvider,
    openai: openaiImageProvider,
    nanogpt: nanogptImageProvider,
    deepinfra: deepinfraImageProvider,
    together: togetherImageProvider
  },
  video: { venice: veniceVideoProvider, openrouter: openrouterVideoProvider, gemini: geminiVideoProvider }
};

/** What a call to a provider takes: its connection and that connection's settings, its key (through the vault), the signal that stops it */
export function callContext(id: string, signal?: AbortSignal): CallContext {
  const config = providerConfigOf(id);
  if (!config) throw new Error(`Unknown provider: ${id}`);
  return { config, settings: connectionSettingsOf(id), auth: authFor(id), transport: vaultTransport, signal };
}

/** A model list (or a model's prices) that needs no key is fetched by the app itself; one that does goes through the vault with the key */
export const listContext = (id: string): CallContext => (ENDPOINTS[id]?.publicModels ? { ...callContext(id), transport: plainTransport, auth: undefined } : callContext(id));

/** What an answer keeps of an error: a provider's as it is, anything else as the provider's trouble */
export function messageErrorOf(e: unknown): MessageError {
  const err: ProviderError = e instanceof ProviderFailure ? e.error : { kind: 'server', message: messageOf(e) };
  return { kind: err.kind, message: err.message, hint: err.hint, detail: err.detail, status: err.status };
}

type Cached<M> = { at: number; list: M[] };

/** A cached list as stored: null when it has no time or a model in it does not read */
function cachedOf<M>(v: unknown, modelOf: (v: unknown) => M | undefined): Cached<M> | null {
  const f = fieldsOf(v);
  const at = finiteOf(f.at);
  if (at === undefined) return null;
  const list: M[] = [];
  for (const x of listOf(f.list)) {
    const m = modelOf(x);
    if (m === undefined) return null;
    list.push(m);
  }
  return { at, list };
}

/** The models and providers of one kind (images or videos) */
export function mediaModels<M extends { providerId: string; id: string }, P extends { listModels(c: CallContext): Promise<M[]>; privacyLabel(m: M | undefined): PrivacyLabel }>(o: {
  providers: Record<string, P>;
  /** The providers in use (state.ts): the loaded lists follow them */
  ready: ReadonlySignal<readonly string[]>;
  cacheKey(id: string): string;
  /** A model of its cached list, as stored (undefined: it does not read) */
  parseModel(v: unknown): M | undefined;
  /** A provider that is not one of this kind; no provider of it in use */
  text: { unsupported(id: string): string; needKey(): string };
}) {
  const providerOf = (id: string): P | undefined => (Object.hasOwn(o.providers, id) ? o.providers[id] : undefined);
  /** The provider of an id (refused when it is not one) */
  function providerFor(id: string): P {
    const p = providerOf(id);
    if (!p) throw new ProviderFailure({ kind: 'bad-request', message: o.text.unsupported(id) });
    return p;
  }

  const cacheOf = (v: unknown) => cachedOf(v, o.parseModel);
  const models = signal<M[]>([]);
  /** What failed in the last load, per provider ('' when nothing did) */
  const error = signal('');
  let loading: Promise<void> | null = null;
  const load = (force = false): Promise<void> => {
    if (loading) return loading;
    loading = (async () => {
      const { lists, errors } = await readCurrent(() => ids.peek(), async () => {
        const errors: string[] = [];
        const lists = await Promise.all(
          o.ready.value.map(async (id) => {
            const cached = await repo.getSetting(o.cacheKey(id), cacheOf);
            if (cached && !force && Date.now() - cached.at < 6 * 3600_000) return cached.list;
            try {
              const list = await providerFor(id).listModels(listContext(id));
              await repo.setSetting(o.cacheKey(id), { at: Date.now(), list });
              return list;
            } catch (e) {
              errors.push(`${providerName(id)}: ${messageOf(e)}`);
              return cached?.list ?? [];
            }
          })
        );
        return { lists, errors };
      });
      models.value = lists.flat();
      error.value = errors.join(' / ');
    })().finally(() => (loading = null));
    return loading;
  };
  // Turning a connection on or off, or setting, removing or locking a key, loads them again (from the caches)
  const ids = computed(() => o.ready.value.join(' '));
  effect(() => {
    void ids.value;
    if (models.peek().length) void load();
  });

  const modelOf = (providerId: string | undefined, id: string | undefined) => models.value.find((m) => m.id === id && (!providerId || m.providerId === providerId));
  return {
    providerOf,
    providerFor,
    models,
    error,
    load,
    /** Change the loaded list (e.g. prices fetched later for one model) */
    set: (list: M[]) => (models.value = list),
    /** Each provider in use with its list as loaded in this tab, else as cached (undefined: never loaded); fetches nothing */
    loaded: () => {
      const inTab = models.peek();
      return Promise.all(
        o.ready.value.map(async (id) => {
          const own = inTab.filter((m) => m.providerId === id);
          return { providerId: id, list: own.length ? own : (await repo.getSetting(o.cacheKey(id), cacheOf))?.list };
        })
      );
    },
    modelOf,
    /** A model by its reference ("provider|model") */
    byRef: (ref: string | undefined) => {
      const i = ref?.indexOf('|') ?? -1;
      return ref && i > 0 ? modelOf(ref.slice(0, i), ref.slice(i + 1)) : undefined;
    },
    /** Who sees the prompt for a model */
    privacyLabelOf: (m: M | undefined): PrivacyLabel => (m && providerOf(m.providerId)?.privacyLabel(m)) ?? { tone: 'zinc', label: '', title: '' },
    /** Whether a request can be sent (with a provider, or this one, in use); else the connections open, with why */
    ensureKey(providerId?: string): boolean {
      if (providerId ? o.ready.value.includes(providerId) : o.ready.value.length) return true;
      showToast(o.text.needKey(), 'error', { settings: 'connections' });
      return false;
    }
  };
}
