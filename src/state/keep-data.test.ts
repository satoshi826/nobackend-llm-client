// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { fake } from '../test-fakes';

const DAY = 24 * 60 * 60 * 1000;

interface PageLoad {
  kept?: boolean;
  permission?: PermissionState;
  installed?: boolean;
  askedAt?: number | null;
}

/** A fresh page load: the browser's answers, and when the app last asked (in the stored settings) */
async function load({ kept = false, permission = 'prompt', installed = false, askedAt = null }: PageLoad = {}) {
  vi.resetModules();
  const persist = vi.fn(async () => false);
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { persisted: async () => kept, persist } });
  Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: async () => ({ state: permission }) } });
  window.matchMedia = (q) => fake<MediaQueryList>({ matches: installed && q === '(display-mode: standalone)' });
  const { DEFAULT_SETTINGS, settings } = await import('./settings');
  settings.value = { ...DEFAULT_SETTINGS, keepDataAskedAt: askedAt };
  const m = await import('./keep-data');
  await m.checkDataKept();
  return { ...m, persist, settings };
}

describe('asking the browser to keep the data', () => {
  it('asks when something is saved, once a page load, and remembers when', async () => {
    const { keepData, persist, settings } = await load();
    expect(persist).not.toHaveBeenCalled();
    await keepData();
    await keepData();
    expect(persist).toHaveBeenCalledTimes(1);
    expect(settings.value.keepDataAskedAt).toBeGreaterThan(0);
  });

  it('asks again a week after the browser said no, not sooner', async () => {
    const soon = await load({ askedAt: Date.now() - 6 * DAY });
    await soon.keepData();
    expect(soon.persist).not.toHaveBeenCalled();
    const later = await load({ askedAt: Date.now() - 8 * DAY });
    await later.keepData();
    expect(later.persist).toHaveBeenCalledTimes(1);
  });

  it('asks at once when the app runs installed or was just installed', async () => {
    const installed = await load({ askedAt: Date.now() - DAY, installed: true });
    await installed.keepData();
    expect(installed.persist).toHaveBeenCalledTimes(1);
    const justInstalled = await load({ askedAt: Date.now() - DAY });
    await justInstalled.keepData();
    await justInstalled.keepData(true);
    expect(justInstalled.persist).toHaveBeenCalledTimes(1);
  });

  it('never asks when the data is kept already, or after the user refused', async () => {
    const kept = await load({ kept: true });
    await kept.keepData();
    expect(kept.persist).not.toHaveBeenCalled();
    const refused = await load({ permission: 'denied' });
    await refused.keepData();
    expect(refused.persist).not.toHaveBeenCalled();
  });
});

describe('whether the data is at risk', () => {
  it('is while the browser does not keep it and the files are not in a folder', async () => {
    const notKept = await load();
    expect(notKept.dataAtRisk.value).toBe(true);
    notKept.filesInFolder.value = true;
    expect(notKept.dataAtRisk.value).toBe(false);
    const kept = await load({ kept: true });
    expect(kept.dataAtRisk.value).toBe(false);
  });

  it('is told about until the user turns that off', async () => {
    const { warnDataAtRisk, settings } = await load();
    expect(warnDataAtRisk.value).toBe(true);
    settings.value = { ...settings.value, dataRiskNotes: false };
    expect(warnDataAtRisk.value).toBe(false);
  });
});
