import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import './index';
import { LIST_MODELS, listModels, MAX_MODELS } from './models';
import { ABOUT_APP } from './tool';
import { contributedTools, type ToolProviderContext } from '../../state/tool-registry';
import { DEFAULT_SETTINGS, settings, textSettings } from '../../state/settings';
import { keyInfos } from '../../state/keys';
import { models, modelsStates } from '../../state/models';
import { EMPTY_KEY_STATUS } from '../../lib/keys/accounts';
import { LOAD_TOOLS, stepTools } from '../../lib/tools/deferred';
import * as repo from '../../lib/db/repo';
import type { Conversation } from '../../lib/db/schema';
import type { ModelInfo } from '../../lib/providers/types';
import type { ImageModelInfo } from '../media/logic';
import { imageSettings } from '../media/image/settings';
import { fake } from '../../test-fakes';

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
const conv = fake<Conversation>({ id: 'c-models' });
const ctx: ToolProviderContext = { conv, messageId: 'm', model: current, history: [] };
const step = (loaded: string[] = []) => stepTools(contributedTools(ctx), new Set(loaded));
const use = () => (settings.value = { ...DEFAULT_SETTINGS, enabledProviders: ['venice', 'openrouter'] });

beforeEach(async () => {
  keyInfos.value = { venice: { ...EMPTY_KEY_STATUS, present: true }, openrouter: { ...EMPTY_KEY_STATUS, present: true } };
  models.value = [
    current,
    chat('vision-model', { name: 'Seeing Model', description: 'Reads charts', contextLength: 131072, pricing: { inputPerMTok: 0.5, outputPerMTok: 2, currency: 'USD' }, capabilities: { vision: true, tools: true }, releasedAt: Date.UTC(2026, 4, 2), privacy: 'anonymized' }),
    chat('old-model', { offline: true })
  ];
  modelsStates.value = { venice: { loading: false, error: null, fetchedAt: Date.now() }, openrouter: { loading: false, error: null, fetchedAt: null } };
  await repo.setSetting('cache:imageModels:v7:venice', {
    at: Date.now(),
    list: [
      image('flux', { constraints: { tierLabel: 'resolution', sizes: [{ id: '1:1 1K', aspect: '1:1', tier: '1K', price: 0.04 }, { id: '1:1 2K', aspect: '1:1', tier: '2K', price: 0.08 }] }, pricing: {} }),
      image('wai-anime', { name: 'WAI', promptStyle: 'tags', family: 'illustrious', privacy: 'unknown' }),
      image('styler', { marks: ['highest quality', 'recommended'], releasedAt: Date.UTC(2026, 6, 1), references: { style: { max: 2 } } }),
      image('editor', { references: { content: { max: 3, required: true } } })
    ]
  });
});

afterEach(() => {
  settings.value = DEFAULT_SETTINGS;
  keyInfos.value = {};
  models.value = [];
  modelsStates.value = {};
  void imageSettings.save({ imageTool: true, bookmarks: {} });
});

describe('list_models', () => {
  it('is offered without the setting for about_app: in full with generate_image, else as a line of load_tools', async () => {
    use();
    const full = step();
    expect(full.sent.map((x) => x.name)).toContain(LIST_MODELS);
    expect(full.sent.map((x) => x.name)).not.toContain(ABOUT_APP);
    expect(full.sent.find((x) => x.name === LOAD_TOOLS)?.description ?? '').not.toContain(LIST_MODELS);
    await imageSettings.save({ imageTool: false });
    const line = step();
    expect(line.sent.map((x) => x.name)).not.toContain(LIST_MODELS);
    expect(line.sent.find((x) => x.name === LOAD_TOOLS)?.description).toContain(`- ${LIST_MODELS}: `);
    expect(line.callable.map((x) => x.name)).toContain(LIST_MODELS);
  });

  it('takes only the providers in use', () => {
    use();
    const tool = step().sent.find((x) => x.name === LIST_MODELS)!;
    expect(tool.parameters).toMatchObject({ properties: { provider: { enum: ['openrouter', 'venice'] }, kind: { enum: ['chat', 'image', 'video'] } } });
    expect(tool.parameters).not.toHaveProperty('required');
  });

  it('lists every model the app can use, one line each, and says which lists are not loaded', async () => {
    use();
    const out = await listModels(conv, {});
    expect(out).toContain('- vision-model [venice] chat; context 131072; $0.5 in, $2 out per MTok; vision, tools; released 2026-05-02; privacy: relayed to its vendor, anonymized');
    expect(out).toContain('- mock-model [venice] chat; price unknown; tools; privacy: unknown');
    expect(out).toContain('- flux [venice] image; the one the user set; $0.04-$0.08 per image; up to 2K; privacy: no data retention');
    expect(out).toContain('- wai-anime [venice] image; $0.01 per image; prompt: Danbooru tags (illustrious); privacy: unknown');
    expect(out).toContain('- editor [venice] image; $0.01 per image; references: up to 3, needs one (edits); privacy: no data retention');
    expect(out).not.toContain('old-model');
    // OpenRouter's chat list was never fetched, and no video list was loaded
    expect(out).toContain('No chat models of openrouter: not loaded yet.');
    expect(out).toMatch(/^No video models of venice: not loaded yet; it loads when the user opens video mode\.$/m);
    expect(out).not.toMatch(/my own instructions|https?:|key/i);
  });

  it('narrows by kind, capability, provider and query', async () => {
    use();
    const ids = async (i: Parameters<typeof listModels>[1]) => [...(await listModels(conv, i)).matchAll(/^- (\S+) /gm)].map((m) => m[1]);
    expect(await ids({ kind: 'image' })).toEqual(['flux', 'wai-anime', 'styler', 'editor']);
    expect(await ids({ capability: 'style_references' })).toEqual(['styler']);
    expect(await ids({ kind: 'image', capability: 'image_references' })).toEqual(['editor']);
    expect(await ids({ capability: 'vision' })).toEqual(['vision-model']);
    expect(await ids({ query: 'illustrious' })).toEqual(['wai-anime']);
    expect(await ids({ query: 'reads CHARTS' })).toEqual(['vision-model']);
    expect(await ids({ query: 'seeing missing' })).toEqual([]);
    expect((await listModels(conv, { provider: 'openrouter', kind: 'chat' })).split('\n')).toEqual(['No model matches.', 'No chat models of openrouter: not loaded yet.']);
    expect(await listModels(conv, { kind: 'image', provider: 'venice' })).not.toContain('not loaded');
  });

  it('says what a provider marks an image model as, naming the provider', async () => {
    use();
    expect(await listModels(conv, { kind: 'image' })).toContain('- styler [venice] image; $0.01 per image; marked by venice: highest quality, recommended; released 2026-07-01; style references');
  });

  it('lists the image model set and the bookmarked ones with their notes, and counts the others until asked for all', async () => {
    use();
    await imageSettings.save({ bookmarks: { 'venice|wai-anime': 'アニメ用 "draft"', 'venice|styler': '', 'venice|gone': 'x' } });
    const out = (await listModels(conv, { kind: 'image' })).split('\n');
    expect(out.slice(0, 4)).toEqual([
      expect.stringMatching(/^- flux \[venice\] image; the one the user set; /),
      '- wai-anime [venice] image; bookmarked, the user\'s note: "アニメ用 \\"draft\\""; $0.01 per image; prompt: Danbooru tags (illustrious); privacy: unknown',
      expect.stringMatching(/^- styler \[venice\] image; bookmarked; /),
      '1 other image model the user has not bookmarked: call again with all: true if none of these fits.'
    ]);
    expect(out[4]).toMatch(/^To a model prompted with Danbooru tags, write the prompt as/);
    const all = await listModels(conv, { kind: 'image', all: true });
    expect([...all.matchAll(/^- (\S+) /gm)].map((m) => m[1])).toEqual(['flux', 'wai-anime', 'styler', 'editor']);
    expect(all).not.toContain('has not bookmarked');
    // A note is found by its words, and narrowing looks at every model
    expect(await listModels(conv, { query: 'アニメ用' })).toContain('- wai-anime ');
    expect(await listModels(conv, { capability: 'image_references' })).toContain('- editor ');
  });

  it(`lists at most ${MAX_MODELS} models, then says how many more there are`, async () => {
    use();
    models.value = Array.from({ length: MAX_MODELS + 12 }, (_, i) => chat(`m${i}`));
    const out = (await listModels(conv, { kind: 'chat' })).split('\n');
    expect(out.filter((l) => l.startsWith('- '))).toHaveLength(MAX_MODELS);
    expect(out).toContain('12 more; narrow with query/kind/capability/provider');
  });
});
