// The window for API keys (`nbl keys`): a provider to choose, and its form of the key vault in the vault's own frame.
// What is typed there never reaches this page
import { effect } from '@preact/signals';
import '../../vault/style.css';
import { ACCOUNTS } from '../../src/lib/keys/accounts';
import { VAULT_ORIGIN, vaultViewUrl } from '../../src/lib/vault/client';
import { parseFromVaultView } from '../../src/lib/vault/protocol';
import { connectKeys, keyStatus } from '../../src/state/keys';
import { h, pageRoot } from '../../vault/dom';
import { t } from '../messages';

export async function openKeys(provider?: string): Promise<{ error?: string }> {
  const ids = Object.keys(ACCOUNTS);
  if (provider !== undefined && !ids.includes(provider)) return { error: t('unknownProvider', { provider, all: ids.join(', ') }) };
  document.title = t('keysTitle');
  const frame = h('iframe', { title: t('keysTitle'), referrerpolicy: 'no-referrer' });
  frame.style.cssText = 'display:block;width:100%;border:0';
  const choose = h('select', { onChange: () => show(choose.value) }, ...ids.map((id) => h('option', { value: id }, ACCOUNTS[id]?.label)));
  const show = (id: string) => (frame.src = vaultViewUrl({ view: 'keys', provider: id }));
  addEventListener('message', (e) => {
    const m = e.origin === VAULT_ORIGIN && e.source === frame.contentWindow ? parseFromVaultView(e.data) : undefined;
    if (m?.type === 'vault-resize') frame.style.height = `${m.height}px`;
  });
  pageRoot().replaceChildren(h('div', { class: 'card stack' }, h('strong', {}, t('keysTitle')), h('label', {}, t('keysProvider'), choose)), frame);
  await connectKeys();
  // Beside each name, whether it has a key
  effect(() => {
    for (const o of choose.options) o.textContent = `${keyStatus(o.value).present ? '✓ ' : ''}${ACCOUNTS[o.value]?.label ?? o.value}`;
  });
  choose.value = provider ?? ids.find((id) => keyStatus(id).present) ?? ids[0] ?? '';
  show(choose.value);
  return {};
}

/** The names of what has a key */
export async function keysSet(): Promise<string[]> {
  await connectKeys();
  return Object.entries(ACCOUNTS).flatMap(([id, a]) => (keyStatus(id).present ? [a.label] : []));
}
