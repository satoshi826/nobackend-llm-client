import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountInUse, connections, defaultModel, enabledProviders, isFavorite, loadModels, modelOf, models, modelsStates, noteToolsRefused, pricesLoading, refreshAllModels, refreshModels, refreshPrices, rereadLocal, toggleFavorite, visibleModels } from './models';
import { authFor, keyInfos, keyReady } from './keys';
import { DEFAULT_SETTINGS, settings, type Settings } from './settings';
import * as repo from '../lib/db/repo';
import { EMPTY_KEY_STATUS } from '../lib/keys/accounts';
import { getPreset, PRESET_ORDER } from '../lib/providers/registry';
import type { ModelInfo } from '../lib/providers/types';

const model = (providerId: string, id: string, extra: Partial<ModelInfo> = {}): ModelInfo => ({ providerId, id, name: id, capabilities: {}, source: 'fetched', ...extra });
const withKeys = (...ids: string[]) => (keyInfos.value = Object.fromEntries(ids.map((id) => [id, { ...EMPTY_KEY_STATUS, present: true }])));
const use = (patch: Partial<Settings>) => (settings.value = { ...DEFAULT_SETTINGS, ...patch });

beforeEach(() => {
  use({});
  keyInfos.value = {};
  models.value = [];
  modelsStates.value = {};
});
afterEach(() => vi.unstubAllGlobals());

describe('keys', () => {
  it('a key is usable only when it is set', () => {
    keyInfos.value = { a: { ...EMPTY_KEY_STATUS, present: true }, b: EMPTY_KEY_STATUS };
    expect(keyReady('a')).toBe(true);
    expect(keyReady('b')).toBe(false);
    expect(keyReady('c')).toBe(false);
    expect(authFor('a')).toEqual({ keyId: 'a' });
    expect(authFor('b')).toBeUndefined();
  });
});

describe('accounts in use', () => {
  it('a connection’s key is in use only while the connection is on; a service’s key whenever it is set', () => {
    withKeys('venice', 'tavily');
    use({ enabledProviders: ['venice'] });
    expect(accountInUse('venice')).toBe(true);
    expect(accountInUse('tavily')).toBe(true);
    use({ enabledProviders: [] });
    expect(accountInUse('venice')).toBe(false);
    expect(accountInUse('tavily')).toBe(true);
    keyInfos.value = {};
    use({ enabledProviders: ['venice'] });
    expect(accountInUse('venice')).toBe(false);
  });
});

describe('providers and models', () => {
  it('lists connections turned on in on-screen order, whatever order they were turned on in', () => {
    withKeys('venice', 'anthropic', 'openrouter');
    use({ enabledProviders: ['venice', 'anthropic', 'openrouter'] });
    const order = enabledProviders.value.map((p) => p.id);
    expect(order).toEqual(PRESET_ORDER.filter((id) => ['venice', 'anthropic', 'openrouter'].includes(id)));
  });

  it('has a connection for each stored key, on or off, and none without a key', () => {
    withKeys('venice', 'openrouter');
    use({ enabledProviders: ['venice', 'anthropic'] });
    expect(connections.value.map((p) => p.id).sort()).toEqual(['openrouter', 'venice']);
    expect(enabledProviders.value.map((p) => p.id)).toEqual(['venice']);
  });

  it('offers only models of connections turned on that are online', () => {
    withKeys('venice', 'openrouter');
    use({ enabledProviders: ['venice'] });
    models.value = [model('venice', 'a'), model('venice', 'gone', { offline: true }), model('openrouter', 'b')];
    expect(visibleModels.value.map((m) => m.id)).toEqual(['a']);
  });

  it('finds a model by id, within one provider when given', () => {
    models.value = [model('venice', 'same'), model('openrouter', 'same', { name: 'OR' })];
    expect(modelOf('openrouter', 'same')?.name).toBe('OR');
    expect(modelOf(undefined, 'same')?.providerId).toBe('venice');
    expect(modelOf('venice', undefined)).toBeUndefined();
  });
});

describe('defaultModel', () => {
  beforeEach(() => {
    models.value = [model('venice', 'v1'), model('venice', 'v2', { tags: ['default'] }), model('openrouter', 'o1')];
  });

  it('starts with the last used model when its provider can be used', () => {
    use({ enabledProviders: ['venice', 'openrouter'], lastProviderId: 'openrouter', lastModelId: 'o1' });
    withKeys('openrouter');
    expect(defaultModel()).toEqual({ providerId: 'openrouter', modelId: 'o1' });
  });

  it('otherwise picks a provider with a usable key first, and its default model', () => {
    use({ enabledProviders: ['venice', 'openrouter'], lastProviderId: 'openrouter', lastModelId: 'o1' });
    withKeys('venice');
    expect(defaultModel()).toEqual({ providerId: 'venice', modelId: 'v2' });
  });

  it("otherwise starts with the first of the preset's default models that the provider lists", () => {
    const [first, second] = getPreset('openrouter').defaultModels!;
    models.value = [model('openrouter', 'a-first'), model('openrouter', second!), model('openrouter', first!)];
    use({ enabledProviders: ['openrouter'] });
    withKeys('openrouter');
    expect(defaultModel()).toEqual({ providerId: 'openrouter', modelId: first });
    models.value = [model('openrouter', 'a-first'), model('openrouter', second!)];
    expect(defaultModel().modelId).toBe(second);
  });

  it('skips a last used model that is no longer offered', () => {
    use({ enabledProviders: ['openrouter'], lastProviderId: 'openrouter', lastModelId: 'removed' });
    withKeys('openrouter');
    expect(defaultModel()).toEqual({ providerId: 'openrouter', modelId: 'o1' });
  });

  it('falls back to the first connection turned on with no model when nothing is listed', () => {
    models.value = [];
    withKeys('venice');
    use({ enabledProviders: ['venice'] });
    expect(defaultModel()).toEqual({ providerId: 'venice', modelId: '' });
    use({ enabledProviders: [] });
    expect(defaultModel()).toEqual({ providerId: '', modelId: '' });
  });
});

describe('model lists', () => {
  it('waits for a key before fetching a list that needs one', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await refreshModels('anthropic');
    expect(fetch).not.toHaveBeenCalled();
    expect(modelsStates.value.anthropic).toMatchObject({ loading: false, needsKey: true, error: null });
  });

  it('keeps the error of a failed fetch and the models it had', async () => {
    models.value = [model('venice', 'cached')];
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"down"}', { status: 500 })));
    await refreshModels('venice');
    expect(modelsStates.value.venice).toMatchObject({ loading: false, error: { kind: 'server', status: 500 } });
    expect(models.value.map((m) => m.id)).toEqual(['cached']);
  });
});

describe('prices from models.dev', () => {
  const priceOf = (id: string) => modelOf('openai', id)?.pricing;

  it('are not asked for while no connected provider needs them, nor when the lists are read again by themselves', async () => {
    const fetch = vi.fn(async (_url: string) => Response.json({ data: [] }));
    vi.stubGlobal('fetch', fetch);
    withKeys('venice', 'openai');
    use({ enabledProviders: ['venice'] });
    expect(await refreshPrices()).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
    use({ enabledProviders: ['venice', 'openai'] });
    await loadModels();
    await refreshAllModels();
    expect(fetch.mock.calls.map(([url]) => url).filter((url) => url.includes('models.dev'))).toEqual([]);
  });

  it('are put on the models shown and kept for the next start; when they cannot be read, the earlier ones stay', async () => {
    withKeys('openai');
    use({ enabledProviders: ['openai'] });
    await repo.replaceModels('openai', [model('openai', 'new-model')]);
    vi.stubGlobal('fetch', async () => Response.json({ openai: { models: { 'new-model': { cost: { input: 3, output: 9 } } } } }));
    models.value = [model('openai', 'new-model'), model('openai', 'other')];
    const read = refreshPrices();
    expect(pricesLoading.value).toBe(true);
    expect(await read).toBe(true);
    expect(pricesLoading.value).toBe(false);
    expect(priceOf('new-model')).toMatchObject({ inputPerMTok: 3, listedBy: 'models.dev' });
    expect(priceOf('other')).toBeUndefined();
    vi.stubGlobal('fetch', async () => new Response('', { status: 500 }));
    expect(await refreshPrices()).toBe(false);
    expect(pricesLoading.value).toBe(false);
    expect(priceOf('new-model')?.inputPerMTok).toBe(3);
    models.value = [];
    await loadModels();
    expect(priceOf('new-model')).toMatchObject({ inputPerMTok: 3, listedBy: 'models.dev' });
  });
});

describe('a server on this machine', () => {
  it('is read again with nothing shown meanwhile, and the same list changes nothing', async () => {
    use({ enabledProviders: ['local', 'venice'], addresses: { local: 'http://localhost:9999/v1' } });
    withKeys('venice');
    let context = 4096;
    const fetch = vi.fn(async (_url: string) => Response.json({ models: [{ model: 'm', capabilities: ['completion'], context_length: context }] }));
    vi.stubGlobal('fetch', fetch);
    models.value = [model('venice', 'v')];
    const seen: (boolean | undefined)[] = [];
    const stop = modelsStates.subscribe((s) => seen.push(s.local?.loading));
    await rereadLocal();
    expect(modelOf('local', 'm')?.contextLength).toBe(4096);
    expect(fetch.mock.calls.every(([url]) => url.startsWith('http://localhost:9999/'))).toBe(true);
    expect(seen).not.toContain(true);
    const before = models.value;
    await rereadLocal('local');
    expect(models.value).toBe(before);
    context = 8192;
    await rereadLocal('local');
    expect(modelOf('local', 'm')?.contextLength).toBe(8192);
    // Any other provider's list keeps its own time
    fetch.mockClear();
    await rereadLocal('venice');
    expect(fetch).not.toHaveBeenCalled();
    stop();
  });
});

describe('a server that refused tools', () => {
  it('is taken at its word while its list is only read again, and tried again once the user asks for the list or it says otherwise', async () => {
    use({ enabledProviders: ['local'], addresses: { local: 'http://localhost:9998/v1' } });
    let can = ['completion'];
    vi.stubGlobal('fetch', async () => Response.json({ models: [{ model: 'm', capabilities: can }, { model: 'n' }] }));
    can = ['completion', 'tools'];
    await rereadLocal('local');
    const refuses = () => models.value.filter((m) => m.refusesTools).map((m) => m.id);
    await noteToolsRefused('local', 'n');
    await rereadLocal('local');
    expect(refuses()).toEqual(['n']);
    await refreshModels('local');
    expect(refuses()).toEqual([]);
    await noteToolsRefused('local', 'm');
    can = ['completion', 'vision'];
    await rereadLocal('local');
    expect(refuses()).toEqual([]);
  });
});

describe('bookmarked models', () => {
  it('toggles a bookmark per provider and model', async () => {
    await toggleFavorite('venice', 'm');
    expect(isFavorite('venice', 'm')).toBe(true);
    expect(isFavorite('openrouter', 'm')).toBe(false);
    await toggleFavorite('venice', 'm');
    expect(isFavorite('venice', 'm')).toBe(false);
  });
});
