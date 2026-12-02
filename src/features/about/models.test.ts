import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import './index';
import { LIST_MODELS, listModels, MAX_MODELS } from './models';
import { ABOUT_APP } from './tool';
import { contributedTools } from '../../state/tool-registry';
import { DEFAULT_SETTINGS, settings, textSettings } from '../../state/settings';
import { keyInfos } from '../../state/keys';
import { models, modelsStates } from '../../state/models';
import { EMPTY_KEY_STATUS } from '../../lib/keys/accounts';
import { LOAD_TOOLS, stepTools } from '../../lib/tools/deferred';
import * as repo from '../../lib/db/repo';
import type { Conversation, MessageRecord } from '../../lib/db/schema';
import type { ModelInfo } from '../../lib/providers/types';
import type { ImageModelInfo } from '../media';

const chat = (id: string, extra: Partial<ModelInfo> = {}): ModelInfo => ({ providerId: 'venice', id, name: id, capabilities: {}, source: 'fetched', ...extra });
const image = (id: string, extra: Partial<ImageModelInfo> = {}): ImageModelInfo => ({
  providerId: 'venice',
  id,
  name: id,
  privacy: 'private',
  traits: [],
  promptStyle: 'natural',
  constraints: { sizes: [] },
  pricing: { generation: 0.01 },
  ...extra
});
const current = chat('mock-model', { capabilities: { tools: true } });
textSettings.value.value = { instructions: 'my own instructions' };
const ctx = { conv: { id: 'c-models' } as Conversation, messageId: 'm', model: current, history: [] as MessageRecord[] };
const step = (loaded: string[] = []) => stepTools(contributedTools(ctx), new Set(loaded));
const on = () => (settings.value = { ...DEFAULT_SETTINGS, appInfoTools: true, enabledProviders: ['venice', 'openrouter'] });

beforeEach(async () => {
  keyInfos.value = { venice: { ...EMPTY_KEY_STATUS, present: true }, openrouter: { ...EMPTY_KEY_STATUS, present: true } };
  models.value = [
    current,
    chat('vision-model', { name: 'Seeing Model', description: 'Reads charts', contextLength: 131072, pricing: { inputPerMTok: 0.5, outputPerMTok: 2, currency: 'USD' }, capabilities: { vision: true, tools: true }, releasedAt: Date.UTC(2026, 4, 2), privacy: 'anonymized' }),
    chat('old-model', { offline: true })
  ];
  modelsStates.value = { venice: { loading: false, error: null, fetchedAt: Date.now() }, openrouter: { loading: false, error: null, fetchedAt: null } };
  await repo.setSetting('cache:imageModels:v5:venice', {
    at: Date.now(),
    list: [
      image('flux', { constraints: { sizes: [{ id: '1:1 1K', aspect: '1:1', tier: '1K', price: 0.04 }, { id: '1:1 2K', aspect: '1:1', tier: '2K', price: 0.08 }] }, pricing: {} }),
      image('wai-anime', { name: 'WAI', promptStyle: 'tags', family: 'illustrious', privacy: 'unknown' }),
      image('styler', { references: { style: { max: 2 } } }),
      image('editor', { references: { content: { max: 3, required: true } } })
    ]
  });
});

afterEach(() => {
  settings.value = DEFAULT_SETTINGS;
  keyInfos.value = {};
  models.value = [];
  modelsStates.value = {};
});

describe('list_models', () => {
  it('is neither listed nor callable while the setting is off, even in a chat that loaded it', () => {
    settings.value = { ...DEFAULT_SETTINGS, enabledProviders: ['venice'] };
    const { sent, callable } = step([LIST_MODELS]);
    for (const name of [LIST_MODELS, ABOUT_APP]) {
      expect(sent.map((x) => x.name)).not.toContain(name);
      expect(callable.map((x) => x.name)).not.toContain(name);
    }
    expect(sent.find((x) => x.name === LOAD_TOOLS)?.description ?? '').not.toContain(LIST_MODELS);
  });

  it('is a line in load_tools with about_app once turned on, and takes only the providers in use', () => {
    on();
    const none = step();
    expect(none.sent.map((x) => x.name)).not.toContain(LIST_MODELS);
    expect(none.sent.find((x) => x.name === LOAD_TOOLS)!.description).toContain(`- ${LIST_MODELS}: `);
    const tool = step([LIST_MODELS]).sent.find((x) => x.name === LIST_MODELS)!;
    expect(tool.parameters).toMatchObject({ properties: { provider: { enum: ['openrouter', 'venice'] }, kind: { enum: ['chat', 'image', 'video'] } } });
    expect(tool.parameters).not.toHaveProperty('required');
  });

  it('lists every model the app can use, one line each, and says which lists are not loaded', async () => {
    on();
    const out = await listModels({});
    expect(out).toContain('- vision-model [venice] chat; context 131072; $0.5 in, $2 out per MTok; vision, tools; released 2026-05-02; privacy: relayed to its vendor, anonymized');
    expect(out).toContain('- mock-model [venice] chat; price unknown; tools; privacy: unknown');
    expect(out).toContain('- flux [venice] image; $0.04-$0.08 per image; privacy: no data retention');
    expect(out).toContain('- wai-anime [venice] image; $0.01 per image; prompt: Danbooru tags (illustrious); privacy: unknown');
    expect(out).toContain('- editor [venice] image; $0.01 per image; references: up to 3, needs one (edits); privacy: no data retention');
    expect(out).not.toContain('old-model');
    // OpenRouter's chat list was never fetched, and no video list was loaded
    expect(out).toContain('No chat models of openrouter: not loaded yet.');
    expect(out).toMatch(/^No video models of venice: not loaded yet; it loads when the user opens video mode\.$/m);
    expect(out).not.toMatch(/my own instructions|https?:|key/i);
  });

  it('narrows by kind, capability, provider and query', async () => {
    on();
    const ids = async (i: Parameters<typeof listModels>[0]) => [...(await listModels(i)).matchAll(/^- (\S+) /gm)].map((m) => m[1]);
    expect(await ids({ kind: 'image' })).toEqual(['flux', 'wai-anime', 'styler', 'editor']);
    expect(await ids({ capability: 'style_references' })).toEqual(['styler']);
    expect(await ids({ kind: 'image', capability: 'image_references' })).toEqual(['editor']);
    expect(await ids({ capability: 'vision' })).toEqual(['vision-model']);
    expect(await ids({ query: 'illustrious' })).toEqual(['wai-anime']);
    expect(await ids({ query: 'reads CHARTS' })).toEqual(['vision-model']);
    expect(await ids({ query: 'seeing missing' })).toEqual([]);
    expect((await listModels({ provider: 'openrouter', kind: 'chat' })).split('\n')).toEqual(['No model matches.', 'No chat models of openrouter: not loaded yet.']);
    expect(await listModels({ kind: 'image', provider: 'venice' })).not.toContain('not loaded');
  });

  it(`lists at most ${MAX_MODELS} models, then says how many more there are`, async () => {
    on();
    models.value = Array.from({ length: MAX_MODELS + 12 }, (_, i) => chat(`m${i}`));
    const out = (await listModels({ kind: 'chat' })).split('\n');
    expect(out.filter((l) => l.startsWith('- '))).toHaveLength(MAX_MODELS);
    expect(out).toContain('12 more; narrow with query/kind/capability/provider');
  });
});
