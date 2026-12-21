import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import * as repo from '../../../lib/db/repo';
import { loadFeatureSettings } from '../../../state/feature-settings';
import { imageSettings } from './settings';

describe('stored image settings', () => {
  it('read each field of another type as its default and keep the rest, in image mode’s options too', async () => {
    await repo.setSetting('settings:images', {
      imageFormat: 'gif',
      imageTool: false,
      imageDefaults: { model: 'm', variants: 'two', qualityTagsByFamily: { pony: 'masterpiece', other: 'x', noobai: 3 }, extras: { 'venice|a': { steps: 20, bogus: 1 }, 'venice|b': 'none' } }
    });
    await loadFeatureSettings();
    const s = imageSettings.value.value;
    expect(s).toMatchObject({ imageFormat: 'webp', imageTool: false, downloadParameters: true, tagSuggestions: 'auto' });
    expect(s.imageDefaults).toMatchObject({ model: 'm', variants: 1, aspectRatio: '1:1', qualityTagsByFamily: { pony: 'masterpiece' }, extras: { 'venice|a': { steps: 20 } } });
    expect(s.imageDefaults.qualityTagsByFamily).toEqual({ pony: 'masterpiece' });
    expect(s.imageDefaults.extras).toEqual({ 'venice|a': { steps: 20 } });
  });
});
