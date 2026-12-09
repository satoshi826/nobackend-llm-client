import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import * as repo from '../lib/db/repo';
import { defineFeatureSettings, loadFeatureSettings } from './feature-settings';

describe('feature settings', () => {
  it('read their own record over the defaults, and save there', async () => {
    const s = defineFeatureSettings('test-images', { imageTool: false, imageFormat: 'webp' as 'webp' | 'png' });
    await repo.setSetting('settings:test-images', { imageFormat: 'png' });
    await loadFeatureSettings();
    expect(s.value.value).toEqual({ imageTool: false, imageFormat: 'png' });
    await s.save({ imageTool: true });
    expect(await repo.getSetting('settings:test-images', null)).toEqual({ imageTool: true, imageFormat: 'png' });
  });
  it('keep the defaults when nothing is stored', async () => {
    const s = defineFeatureSettings('test-empty', { on: true });
    await loadFeatureSettings();
    expect(s.value.value).toEqual({ on: true });
    expect(await repo.getSetting('settings:test-empty', null)).toBeNull();
  });
});
