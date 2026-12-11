import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import * as repo from '../lib/db/repo';
import { booleanOf, fieldsOf, isOneOf } from '../lib/parse';
import { defineFeatureSettings, loadFeatureSettings } from './feature-settings';

const asStored = (v: unknown) => v;
const imagesOf = (v: unknown) => {
  const f = fieldsOf(v);
  return { imageTool: booleanOf(f.imageTool) ?? false, imageFormat: isOneOf(['webp', 'png'], f.imageFormat) ? f.imageFormat : 'webp' };
};

describe('feature settings', () => {
  it('read their own record over the defaults, and save there', async () => {
    const s = defineFeatureSettings('test-images', imagesOf);
    await repo.setSetting('settings:test-images', { imageFormat: 'png' });
    await loadFeatureSettings();
    expect(s.value.value).toEqual({ imageTool: false, imageFormat: 'png' });
    await s.save({ imageTool: true });
    expect(await repo.getSetting('settings:test-images', asStored)).toEqual({ imageTool: true, imageFormat: 'png' });
  });
  it('keep the defaults when nothing is stored', async () => {
    const s = defineFeatureSettings('test-empty', (v) => ({ on: booleanOf(fieldsOf(v).on) ?? true }));
    await loadFeatureSettings();
    expect(s.value.value).toEqual({ on: true });
    expect(await repo.getSetting('settings:test-empty', asStored)).toBeUndefined();
  });
  it('read a field of another type as its default, keeping the others', async () => {
    const s = defineFeatureSettings('test-wrong', imagesOf);
    await repo.setSetting('settings:test-wrong', { imageTool: 'yes', imageFormat: 'png' });
    await loadFeatureSettings();
    expect(s.value.value).toEqual({ imageTool: false, imageFormat: 'png' });
  });
});
