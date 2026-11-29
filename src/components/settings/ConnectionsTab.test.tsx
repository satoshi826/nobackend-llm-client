// @vitest-environment jsdom
// Settings → 接続とキー puts what the user came to fix first and what cannot be undone last
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { keyInfos, vaultState } from '../../state/keys';
import { DEFAULT_SETTINGS, settings } from '../../state/settings';
import { EMPTY_KEY_STATUS, EMPTY_VAULT_STATE } from '../../lib/keys/accounts';
import { setLang } from '../../lib/i18n';
import { ConnectionsTab } from './ConnectionsTab';

afterEach(() => {
  keyInfos.value = {};
  vaultState.value = EMPTY_VAULT_STATE;
});

describe('the Connections and keys tab', () => {
  it('lists the connections, then auto-lock, then the vault (whose last group deletes every key)', async () => {
    setLang('en');
    keyInfos.value = { venice: { ...EMPTY_KEY_STATUS, present: true } };
    settings.value = { ...DEFAULT_SETTINGS, enabledProviders: ['venice'] };
    vaultState.value = { ...EMPTY_VAULT_STATE, hasPassphrase: true };
    const box = document.createElement('div');
    document.body.append(box);
    await act(() => render(<ConnectionsTab />, box));
    const parts = [...(box.firstElementChild as HTMLElement).children];
    const at = (find: (el: Element) => boolean) => parts.findIndex(find);
    const providers = at((el) => el.textContent!.startsWith('Providers'));
    const autoLock = at((el) => !!el.querySelector('select[aria-label="Lock automatically when idle"]'));
    const vault = at((el) => el.matches('iframe[title="Key protection"]') || !!el.querySelector('iframe[title="Key protection"]'));
    expect(providers).toBe(1);
    expect(autoLock).toBe(2);
    expect(vault).toBe(3);
    render(null, box);
  });
});
