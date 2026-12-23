// Providers (LLM providers) and model lists
import { batch, computed, signal } from '@preact/signals';
import * as repo from '../lib/db/repo';
import type { ModelInfo, ProviderConfig, ProviderError } from '../lib/providers/types';
import { getAdapter, getPreset, PRESET_ORDER } from '../lib/providers/registry';
import { plainTransport } from '../lib/providers/transport';
import { vaultTransport } from '../lib/vault/client';
import { authFor, keyReady, keyStatus } from './keys';
import { ProviderFailure } from '../lib/providers/errors';
import { providerConfigOf } from '../lib/keys/accounts';
import { ENDPOINTS } from '../lib/providers/endpoints';
import { compareModels } from '../lib/model-list';
import { saveSettings, settings } from './settings';
import { needsListPrices, priceDay, readPricesOf, withListPrices, type ReadPrices } from '../lib/providers/prices';
import { addressOf } from './addresses';

type ModelsState = { loading: boolean; error: ProviderError | null; fetchedAt: number | null; needsKey?: boolean };
const EMPTY_MODELS_STATE: ModelsState = { loading: false, error: null, fetchedAt: null };

/** Providers are determined by presets (not stored); one on the user's machine goes to the address set for it */
export const providers = computed<ProviderConfig[]>(() =>
  // Every preset is of an endpoint, so each has a connection
  PRESET_ORDER.flatMap((id) => {
    const cfg = providerConfigOf(id);
    if (!cfg) return [];
    // A fresh object: set in place, so its name stays the one that follows the language
    if (ENDPOINTS[id]?.loopback) cfg.baseUrl = addressOf(id);
    return [cfg];
  })
);
export const models = signal<ModelInfo[]>([]);
export const modelsStates = signal<Record<string, ModelsState>>({});

/** Where the prices read from models.dev are kept: a cache, which the copy in localStorage leaves out (lib/db/mirror.ts) */
const PRICES_KEY = 'cache:prices';
let readPrices: ReadPrices | undefined;
/** Whether they are being read (refreshPrices) */
export const pricesLoading = signal(false);

const needsNoKey = (p: ProviderConfig) => ENDPOINTS[p.id]?.keyOptional === true;

/**
 * Connections the user added (on or off), in on-screen order: a provider is one while its key is stored (locked or
 * not); one that needs no key, while it is turned on. There is no connection without a key
 */
export const connections = computed(() => providers.value.filter((p) => (needsNoKey(p) ? settings.value.enabledProviders.includes(p.id) : keyStatus(p.id).present)));

/** Connections turned on: their models are offered, and features use their keys (in on-screen order) */
export const enabledProviders = computed(() => connections.value.filter((p) => settings.value.enabledProviders.includes(p.id)));

/** Selectable models (those offered by enabled providers) */
export const visibleModels = computed(() => {
  const enabled = new Set(enabledProviders.value.map((p) => p.id));
  return models.value.filter((m) => enabled.has(m.providerId) && !m.offline);
});

/**
 * Whether an account can be used now. A connection: turned on, and its key set (or it needs none). A service
 * (web search, ...): its key is set. Every feature asks this, so a connection turned off is used nowhere
 */
export function accountInUse(id: string): boolean {
  const p = providers.value.find((x) => x.id === id);
  if (!p) return keyReady(id);
  return enabledProviders.value.includes(p) && (keyReady(id) || needsNoKey(p));
}

export function providerById(id: string): ProviderConfig | undefined {
  return providers.value.find((p) => p.id === id);
}

export function hostOfProvider(id: string): string {
  const p = providerById(id);
  return p ? new URL(p.baseUrl).host : '';
}

export function modelOf(providerId: string | undefined, id: string | undefined): ModelInfo | undefined {
  if (!id) return undefined;
  return models.value.find((m) => m.id === id && (!providerId || m.providerId === providerId));
}

/** Read the stored list and refetch it if stale */
export async function loadModels() {
  const cached: ModelInfo[] = [];
  const states: Record<string, ModelsState> = {};
  // One read for every provider's cached list
  const [all, prices] = await Promise.all([repo.listAllModels(), repo.getSetting(PRICES_KEY, readPricesOf)]);
  readPrices = prices;
  for (const p of providers.value) {
    const list = all.filter((m) => m.providerId === p.id);
    cached.push(...withListPrices(list, readPrices));
    states[p.id] = { ...EMPTY_MODELS_STATE, fetchedAt: list[0]?.fetchedAt ?? null };
  }
  batch(() => {
    models.value = cached.sort(compareModels('recommended'));
    modelsStates.value = states;
  });
  for (const p of enabledProviders.value) {
    const at = modelsStates.value[p.id]?.fetchedAt;
    if (!at || Date.now() - at > 6 * 3600_000) void refreshModels(p.id);
    else void rereadLocal(p.id);
  }
}

/** The longest an answer waits for a server on the user's machine to say what its models are now */
const REREAD_MS = 1000;

/**
 * Read again what a server on the user's machine says of its models (every such connection's, without an id): what it
 * loads, and with how long a context, changes while the app is open. Asked often (it answers in milliseconds), so
 * nothing shows meanwhile. Ends when the list is here, or after REREAD_MS
 */
export async function rereadLocal(providerId?: string) {
  const ids = enabledProviders.value.map((p) => p.id).filter((id) => ENDPOINTS[id]?.loopback && (!providerId || id === providerId));
  if (ids.length) await Promise.race([Promise.all(ids.map((id) => refreshModels(id, true))), new Promise((r) => setTimeout(r, REREAD_MS))]);
}

/** A provider's list as compared: without when it was read, which only the stored one has */
const asListed = (list: ModelInfo[]) => JSON.stringify(list, (k, v: unknown) => (k === 'fetchedAt' ? undefined : v));

/** Fetch a provider's model list; quiet: without showing that it is on its way */
export async function refreshModels(providerId: string, quiet = false) {
  const cfg = providerById(providerId);
  if (!cfg) return;
  const setState = (st: ModelsState) => (modelsStates.value = { ...modelsStates.value, [providerId]: st });
  const preset = getPreset(cfg.id);
  // For providers whose model list requires a key, do not fetch until a key is set
  if (preset.modelsNeedKey && !keyReady(providerId)) {
    setState({ ...(modelsStates.value[providerId] ?? EMPTY_MODELS_STATE), loading: false, error: null, needsKey: true });
    return;
  }
  if (!quiet) setState({ ...(modelsStates.value[providerId] ?? EMPTY_MODELS_STATE), loading: true, error: null, needsKey: false });
  try {
    // Public model lists are fetched without a key (unless one is set for a connection that may take one). For ones
    // that need a key, have the vault attach it
    const said = preset.modelsNeedKey || (needsNoKey(cfg) && keyReady(providerId))
      ? await getAdapter(cfg).listModels(cfg, preset, vaultTransport, authFor(providerId))
      : await getAdapter(cfg).listModels(cfg, preset, plainTransport);
    // Of a server at another address, or a provider removed, since
    if (providerById(providerId)?.baseUrl !== cfg.baseUrl) return;
    // The list seldom says that a server refuses tools (noteToolsRefused): what it did stands while the list is only read
    // again (quiet). Asked for by the user, or saying something else of the model, the server is tried again
    const refusing = quiet ? models.value.filter((m) => m.providerId === providerId && m.refusesTools) : [];
    const list = said.map((m) => (refusing.some((x) => x.id === m.id && x.local?.server === m.local?.server && x.tags?.includes('tools') === m.tags?.includes('tools')) ? { ...m, refusesTools: true as const } : m));
    await repo.replaceModels(cfg.id, list);
    // List prices are added on reading, so a scheduled or newly read price applies without refetching
    const priced = withListPrices(list, readPrices).sort(compareModels('recommended'));
    batch(() => {
      // The same list leaves what shows its models as it is
      if (asListed(priced) !== asListed(models.value.filter((m) => m.providerId === providerId)))
        models.value = [...models.value.filter((m) => m.providerId !== providerId), ...priced].sort(compareModels('recommended'));
      setState({ loading: false, error: null, fetchedAt: Date.now() });
    });
  } catch (e) {
    const err: ProviderError = e instanceof ProviderFailure ? e.error : { kind: 'server', message: String(e) };
    setState({ ...(modelsStates.value[providerId] ?? EMPTY_MODELS_STATE), loading: false, error: err });
  }
}

/** A model's server refused a request for the tools it carried: it is offered none from now on (chat-options.ts toolsHeldBack) */
export async function noteToolsRefused(providerId: string, modelId: string) {
  models.value = models.value.map((m) => (m.providerId === providerId && m.id === modelId ? { ...m, refusesTools: true } : m));
  await repo.replaceModels(providerId, models.value.filter((m) => m.providerId === providerId));
}

export async function refreshAllModels() {
  await Promise.all(enabledProviders.value.map((p) => refreshModels(p.id)));
}

/**
 * Read the prices of the connected providers whose lists have none (lib/providers/read-prices.on-use.ts), if there is
 * one, and keep them. Only when the user asks for the lists again: it reaches a site that is no provider's. Whether
 * they could be read; if not, the prices stay as they were
 */
export async function refreshPrices(): Promise<boolean> {
  if (!enabledProviders.value.some((p) => needsListPrices(p.id))) return true;
  pricesLoading.value = true;
  try {
    const { fetchPrices } = await import('../lib/providers/read-prices.on-use');
    const read = readPricesOf({ date: priceDay(), prices: await fetchPrices() });
    if (!read) return false;
    await repo.setSetting(PRICES_KEY, read);
    readPrices = read;
    models.value = withListPrices(models.value, read);
    return true;
  } catch {
    return false;
  } finally {
    pricesLoading.value = false;
  }
}

/** For a provider whose key just became usable, fetch the model list if there is none yet (providers that require a key) */
export function refreshModelsNeedingKey() {
  for (const p of enabledProviders.value) {
    const st = modelsStates.value[p.id];
    if (getPreset(p.id).modelsNeedKey && keyReady(p.id) && !st?.loading && (st?.needsKey || !st?.fetchedAt) && !st?.error) void refreshModels(p.id);
  }
}

export async function setProviderEnabled(id: string, enabled: boolean) {
  const set = new Set(settings.value.enabledProviders);
  if (enabled) set.add(id);
  else set.delete(id);
  await saveSettings({ enabledProviders: [...set] });
  if (enabled && !modelsStates.value[id]?.fetchedAt) void refreshModels(id);
}

/**
 * Model for a new chat: the last used one -> the first enabled provider's default (the model its list marks as
 * default, else the first of its preset's defaultModels it lists) -> its first model
 */
export function defaultModel(): { providerId: string; modelId: string } {
  const s = settings.value;
  const vis = visibleModels.value;
  // Connections that can be used right away (not locked) come first
  if (s.lastModelId && accountInUse(s.lastProviderId) && vis.some((m) => m.id === s.lastModelId && m.providerId === s.lastProviderId)) return { providerId: s.lastProviderId, modelId: s.lastModelId };
  const ordered = [...enabledProviders.value].sort((a, b) => Number(accountInUse(b.id)) - Number(accountInUse(a.id)));
  for (const p of ordered) {
    const list = vis.filter((m) => m.providerId === p.id);
    const hinted = (getPreset(p.id).defaultModels ?? []).map((id) => list.find((m) => m.id === id)).find((m) => m);
    const m = list.find((x) => x.tags?.includes('default')) ?? hinted ?? list[0];
    if (m) return { providerId: m.providerId, modelId: m.id };
  }
  return { providerId: enabledProviders.value[0]?.id ?? '', modelId: '' };
}

// ---- Bookmarked models ----
export const modelKey = (providerId: string, modelId: string) => `${providerId}|${modelId}`;

export function isFavorite(providerId: string, modelId: string): boolean {
  return settings.value.favoriteModels.includes(modelKey(providerId, modelId));
}

export async function toggleFavorite(providerId: string, modelId: string) {
  const k = modelKey(providerId, modelId);
  const cur = settings.value.favoriteModels;
  await saveSettings({ favoriteModels: cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k] });
}
