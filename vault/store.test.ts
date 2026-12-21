import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { clearAll, lastFour, revealKey, saveKey, status } from './store';

// tavily does no key check (network) on save, so only the store's behaviour is exercised
describe('key vault store', () => {
  it('stores a key as it is, shows it on the key page, and deletes every key', async () => {
    await clearAll();
    expect((await revealKey('tavily')).ok).toBe(false);
    expect((await saveKey('tavily', ' tvly-1 ')).ok).toBe(true);
    expect(await status('tavily')).toEqual({ present: true });
    expect(await lastFour('tavily')).toBe('vly-1'.slice(-4));
    expect(await revealKey('tavily')).toEqual({ ok: true, key: 'tvly-1' });
    await clearAll();
    expect((await status('tavily')).present).toBe(false);
  });
});
