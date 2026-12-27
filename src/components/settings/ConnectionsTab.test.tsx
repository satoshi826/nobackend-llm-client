// @vitest-environment jsdom
// Settings → 接続とキー puts what the user came to fix first and what cannot be undone last
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { keyInfos, keysUnread, vaultStatusKnown } from '../../state/keys';
import { DEFAULT_SETTINGS, settings } from '../../state/settings';
import { EMPTY_KEY_STATUS } from '../../lib/keys/accounts';
import { setLang } from '../../lib/i18n';
import { ConnectionsTab } from './ConnectionsTab';

afterEach(() => {
  keyInfos.value = {};
  keysUnread.value = '';
  vaultStatusKnown.value = false;
});

describe('the Connections and keys tab', () => {
  it('lists the connections, folded, then the deletion of every key', async () => {
    setLang('en');
    vaultStatusKnown.value = true;
    keyInfos.value = { venice: { ...EMPTY_KEY_STATUS, present: true } };
    settings.value = { ...DEFAULT_SETTINGS, enabledProviders: ['venice'] };
    const box = document.createElement('div');
    document.body.append(box);
    await act(() => render(<ConnectionsTab />, box));
    // Folded until one is pressed: the page starts as the list of the connections
    expect(box.querySelectorAll('[aria-expanded="true"]')).toHaveLength(0);
    expect(box.querySelector('iframe[title="Key settings"]')).toBeNull();
    const parts = [...box.firstElementChild!.children];
    const at = (find: (el: Element) => boolean) => parts.findIndex(find);
    const providers = at((el) => el.textContent.startsWith('Providers'));
    const clear = at((el) => el.matches('iframe[title="Delete all keys"]') || !!el.querySelector('iframe[title="Delete all keys"]'));
    expect(providers).toBe(0);
    expect(clear).toBe(1);
    render(null, box);
  });

  it('says that the keys are not known yet, or why they could not be read, until they are', async () => {
    setLang('en');
    const box = document.createElement('div');
    document.body.append(box);
    await act(() => render(<ConnectionsTab />, box));
    expect(box.querySelector('[role="status"]')?.textContent).toMatch(/^Checking/);
    await act(() => void (keysUnread.value = 'Not read'));
    expect(box.querySelector('[role="alert"]')?.textContent).toBe('Not read');
    expect(box.textContent).not.toContain('No providers yet.');
    await act(() => void (vaultStatusKnown.value = true));
    expect(box.querySelector('[role="status"], [role="alert"]')).toBeNull();
    expect(box.textContent).toContain('No providers yet.');
    render(null, box);
  });
});
