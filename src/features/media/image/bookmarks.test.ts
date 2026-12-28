import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../../index';
import * as repo from '../../../lib/db/repo';
import type { Conversation } from '../../../lib/db/schema';
import { setLang } from '../../../lib/i18n';
import { containing, fake } from '../../../test-fakes';
import { DEFAULT_SETTINGS, settings } from '../../../state/settings';
import { keyInfos } from '../../../state/keys';
import { EMPTY_KEY_STATUS } from '../../../lib/keys/accounts';
import { contributedTools, permissionOf } from '../../../state/tool-registry';
import type { ModelInfo } from '../../../lib/providers/types';
import { imageCallInWords, imageToolNote } from './planned';
import { loadRuntime } from '../lazy';
import { imageModels, loadImageModels, namedImageModel, setDefaultImageModel } from './models';
import { toolParams } from './tool-run';
import type { ImageModelInfo } from './providers/common';
import { bookmarkImage, imageBookmarks, imageSettings, NOTE_MAX, setImageDefaults, unbookmarkImage } from './settings';
import { GENERATE_IMAGE } from './tool';

const image = (providerId: string, id: string, name: string, extra: Partial<ImageModelInfo> = {}): ImageModelInfo => ({
  providerId,
  id,
  name,
  privacy: 'private',
  traits: [],
  promptStyle: 'natural',
  constraints: { sizes: [] },
  pricing: { generation: 0.01 },
  ...extra
});
const conv = fake<Conversation>({ id: 'c-bookmarks' });
const model = fake<ModelInfo>({ providerId: 'venice', id: 'chat', name: 'chat', capabilities: { tools: true } });
const tool = () => contributedTools({ conv, messageId: 'm', model, history: [] }).find((x) => x.name === GENERATE_IMAGE)!;
const refused = (words: string): unknown => expect.objectContaining({ english: containing(words) });

beforeEach(async () => {
  setLang('en');
  settings.value = { ...DEFAULT_SETTINGS, enabledProviders: ['venice', 'nanogpt'], toolPermissions: { [GENERATE_IMAGE]: 'allow' } };
  keyInfos.value = { venice: { ...EMPTY_KEY_STATUS, present: true }, nanogpt: { ...EMPTY_KEY_STATUS, present: true } };
  const venice = [
    image('venice', 'flux', 'Flux', { traits: ['default'] }),
    image('venice', 'wai', 'WAI Anime', { promptStyle: 'tags', family: 'illustrious' }),
    image('venice', 'both', 'Both', { pricing: { generation: 0.5 } }),
    image('venice', 'editor', 'Editor', { references: { content: { max: 1, required: true } } }),
    image('venice', 'off', 'Off', { offline: true })
  ];
  await repo.setSetting('cache:imageModels:v7:venice', { at: Date.now(), list: venice });
  await repo.setSetting('cache:imageModels:v7:nanogpt', { at: Date.now(), list: [image('nanogpt', 'both', 'Both')] });
  await loadRuntime();
  await loadImageModels(true);
});
afterEach(async () => {
  await imageSettings.save({ bookmarks: {} });
  settings.value = DEFAULT_SETTINGS;
});

describe('image bookmarks', () => {
  it('are kept with a note of one short line, and removed', async () => {
    await bookmarkImage('venice|wai');
    await bookmarkImage('venice|wai', 'x'.repeat(200));
    expect(imageBookmarks.value['venice|wai']).toHaveLength(NOTE_MAX);
    await unbookmarkImage('venice|wai');
    expect(imageBookmarks.value).toEqual({});
  });
});

it('lists the models of a provider set up while the others are read', async () => {
  keyInfos.value = { venice: { ...EMPTY_KEY_STATUS, present: true } };
  const loading = loadImageModels();
  keyInfos.value = { ...keyInfos.value, nanogpt: { ...EMPTY_KEY_STATUS, present: true } };
  await loading;
  expect(new Set(imageModels.value.map((m) => m.providerId))).toEqual(new Set(['venice', 'nanogpt']));
});

describe('the model a generate_image call names', () => {
  const named = (name?: string) => {
    const m = namedImageModel(conv, name);
    return m && `${m.providerId}|${m.id}`;
  };

  it('is the one set when left out, and any usable one by id, listed form or name', () => {
    expect(named()).toBe('venice|flux');
    for (const name of ['wai', 'WAI', 'wai [venice]', 'venice|wai', 'wai anime']) expect(named(name)).toBe('venice|wai');
    expect(named('both [nanogpt]')).toBe('nanogpt|both');
  });

  it('is refused when it is none, offline or several, with what to do next', async () => {
    for (const name of ['dall-e-9', 'off']) expect(() => named(name)).toThrow(refused(`No image model the user can use is called "${name}". No image was made. Look for it with list_models`));
    expect(() => named('both')).toThrow(refused('"both [venice]", "both [nanogpt]"'));
    await bookmarkImage('nanogpt|both');
    expect(named('both')).toBe('nanogpt|both');
    expect(() => tool().prepare({ prompt: 'a cat', model: 'dall-e-9' })).toThrow(refused('list_models'));
    expect(() => tool().prepare({ prompt: 'a cat', model: 'editor' })).toThrow(refused('only from reference images'));
  });

  it('runs by "always allow" only when it is set or bookmarked', async () => {
    const asks = (name?: string) => permissionOf(tool(), tool().prepare({ prompt: 'a cat', ...(name ? { model: name } : {}) }));
    expect([asks(), asks('flux'), asks('wai')]).toEqual(['allow', 'allow', 'ask']);
    await bookmarkImage('venice|wai', 'anime');
    expect(asks('wai')).toBe('allow');
    // No longer a usable model by the time it is asked about
    expect(permissionOf(tool(), { prompt: 'a cat', model: 'gone' })).toBe('ask');
    await setDefaultImageModel(namedImageModel(conv, 'both [venice]')!);
    expect([asks('both [venice]'), asks('flux')]).toEqual(['allow', 'ask']);
    await setImageDefaults({ providerId: '', model: '' });
  });

  it('is what the approval card and the request are for', async () => {
    const note = (name?: string) => imageToolNote(conv, { prompt: 'a cat', ...(name ? { model: name } : {}) });
    expect(note()).toMatch(/^The prompt is sent to Flux .*\$0\.010\.$/);
    expect(note('both [venice]')).toMatch(/^The prompt is sent to Both .*\$0\.50*\. Asked because it is neither/);
    const said = await imageCallInWords(conv, { prompt: 'a cat', model: 'both [venice]' });
    expect(said.note).toBe(note('both [venice]'));
    expect(said.rows.map((r) => `${r.label}: ${r.value}`)).toEqual(['Model: Both（Venice）', 'Prompt: a cat', 'Aspect ratio / resolution: 1:1', 'Saved to: Files tab']);
    expect(toolParams(namedImageModel(conv, 'wai'), { prompt: '1girl' })).toMatchObject({ providerId: 'venice', model: 'wai', prompt: '1girl' });
  });
});
