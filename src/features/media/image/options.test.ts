// Image mode's options as a request takes them: a model's own settings, chosen per model
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { imageDefaults, loadImageModels, modeParams, setExtra, setImageDefaults } from './state';
import { DEFAULT_SETTINGS, settings } from '../../../state/settings';
import { keyInfos } from '../../../state/keys';
import { EMPTY_KEY_STATUS } from '../../../lib/keys/accounts';
import { updateConversation } from '../../../state/conversations';
import * as repo from '../../../lib/db/repo';
import { mapImageModel } from './providers/venice';
import lists from './fixtures/model-lists.json';

const gpt = mapImageModel(lists.veniceImage[2])!;
const krea = mapImageModel(lists.veniceImage[0])!;

beforeEach(async () => {
  settings.value = { ...DEFAULT_SETTINGS, enabledProviders: ['venice'] };
  keyInfos.value = { venice: { ...EMPTY_KEY_STATUS, present: true } };
  await repo.setSetting('cache:imageModels:v5:venice', { at: Date.now(), list: [gpt, krea] });
  await loadImageModels(true);
  await setImageDefaults({ extras: {} });
  await updateConversation({ imageModel: 'venice|gpt-image-2' });
});

afterEach(() => {
  settings.value = DEFAULT_SETTINGS;
  keyInfos.value = {};
});

describe("a model's own settings in image mode", () => {
  it('go with a request once changed, and are kept for each model apart', async () => {
    expect(modeParams('a cat').extra).toBeUndefined();
    await setExtra(gpt, 'steps', 30);
    await setExtra(gpt, 'quality', 'low');
    expect(modeParams('a cat').extra).toEqual({ steps: 30, quality: 'low' });
    await updateConversation({ imageModel: 'venice|krea-v2-large' });
    expect(modeParams('a cat').extra).toBeUndefined();
    await updateConversation({ imageModel: 'venice|gpt-image-2' });
    expect(modeParams('a cat').extra).toEqual({ steps: 30, quality: 'low' });
  });
  it('set back to the default are no longer sent', async () => {
    await setExtra(gpt, 'steps', 30);
    await setExtra(gpt, 'steps', 20);
    expect(imageDefaults.value.extras).toEqual({});
    await setExtra(gpt, 'quality', 'medium');
    await setExtra(gpt, 'quality', undefined);
    expect(modeParams('a cat').extra).toBeUndefined();
  });
});
