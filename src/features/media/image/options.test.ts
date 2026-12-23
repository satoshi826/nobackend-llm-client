// @vitest-environment jsdom
// Image mode's options as a request takes them: a model's own settings, chosen per model, and an answer's settings put back
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { imageDefaults, setExtra, setImageDefaults } from './settings';
import { loadImageModels } from './models';
import { modeReferences } from './references';
import { modeParams, reuseImageSettings } from './requests';
import { DEFAULT_SETTINGS, settings } from '../../../state/settings';
import { keyInfos } from '../../../state/keys';
import { EMPTY_KEY_STATUS } from '../../../lib/keys/accounts';
import { updateConversation } from '../../../state/conversations';
import { currentConv, currentDraft } from '../../../state/screen/open';
import { toast } from '../../../state/toast';
import { storeBytes } from '../../../lib/db/files';
import type { ImageParams } from '../records';
import * as repo from '../../../lib/db/repo';
import { mapImageModel } from './providers/venice';
import lists from './fixtures/model-lists.json';

const gpt = mapImageModel(lists.veniceImage[2])!;
const krea = mapImageModel(lists.veniceImage[0])!;

beforeEach(async () => {
  settings.value = { ...DEFAULT_SETTINGS, enabledProviders: ['venice'] };
  keyInfos.value = { venice: { ...EMPTY_KEY_STATUS, present: true } };
  // krea first: it is the default, so gpt-image-2 is stored in the conversation as a model chosen
  await repo.setSetting('cache:imageModels:v7:venice', { at: Date.now(), list: [krea, gpt] });
  await loadImageModels();
  await setImageDefaults({ extras: {} });
  await updateConversation({ imageModel: 'venice|gpt-image-2' }, currentConv.value.id);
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
    await updateConversation({ imageModel: 'venice|krea-v2-large' }, currentConv.value.id);
    expect(modeParams('a cat').extra).toBeUndefined();
    await updateConversation({ imageModel: 'venice|gpt-image-2' }, currentConv.value.id);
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

describe("an answer's settings put back into image mode", () => {
  const made = (o: Partial<ImageParams> = {}): ImageParams => ({ op: 'generate', providerId: 'venice', model: 'gpt-image-2', prompt: 'a lighthouse', variants: 2, safeMode: false, format: 'webp', ...o });
  it('load its model, options, own settings, the references still kept and its prompt, without sending', async () => {
    await updateConversation({ imageModel: 'venice|krea-v2-large', imageMode: false }, currentConv.value.id);
    await storeBytes({ id: 'kept', mime: 'image/png', origin: { kind: 'upload' }, name: 'room.png' }, new Blob(['png'], { type: 'image/png' }), false);
    const refs = [{ fileId: 'kept', role: 'content' as const }, { fileId: 'gone', role: 'content' as const }];
    await reuseImageSettings({ params: made({ size: '16:9 2K', aspectRatio: '16:9', resolution: '2K', negativePrompt: 'blur', extra: { steps: 30, quality: 'low' }, references: refs, strength: 0.3 }), seed: 42 });
    expect(currentConv.value).toMatchObject({ imageModel: 'venice|gpt-image-2', imageMode: true });
    expect(imageDefaults.value).toMatchObject({ size: '16:9 2K', variants: 2, seed: '42', negativePrompt: 'blur', strength: 0.3 });
    expect(modeReferences.value).toEqual([{ fileId: 'kept', name: 'room.png' }]);
    expect(modeParams('x')).toMatchObject({ size: '16:9 2K', variants: 2, seed: 42, extra: { steps: 30, quality: 'low' } });
    expect(currentDraft.value.text).toBe('a lighthouse');
  });
  it('keep the current model, and say so, when its own can no longer be used; an answer that made nothing gives no seed', async () => {
    await setImageDefaults({ seed: '7' });
    await reuseImageSettings({ params: made({ model: 'retired', seed: 9 }) });
    expect(currentConv.value.imageModel).toBe('venice|gpt-image-2');
    expect(toast.value?.text).toBe('retired は今は使えないため、モデルは今のままです。');
    expect(imageDefaults.value.seed).toBe('');
  });
});
