// @vitest-environment jsdom
// Settings → 接続とキー puts what the user came to fix first and what cannot be undone last
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { keyInfos } from '../../state/keys';
import { DEFAULT_SETTINGS, settings } from '../../state/settings';
import { EMPTY_KEY_STATUS } from '../../lib/keys/accounts';
import { setLang } from '../../lib/i18n';
import { ConnectionsTab } from './ConnectionsTab';

afterEach(() => {
  keyInfos.value = {};
});

describe('the Connections and keys tab', () => {
  it('lists the connections, folded, then the deletion of every key', async () => {
    setLang('en');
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
});
