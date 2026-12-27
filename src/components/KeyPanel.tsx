// Screens for registering and deleting keys. The content is the key vault page (iframe), so typed keys never reach the main app.
// - KeyPanel: the key for one provider
// - MakeKey: where to make one
// - ClearKeysPanel: deleting all keys
// - KeysNotRead: why the keys set before are not known
import { useEffect, useRef, useState } from 'preact/hooks';
import { VAULT_ORIGIN, vaultViewUrl } from '../lib/vault/client';
import { parseFromVaultView } from '../lib/vault/protocol';
import { getPreset } from '../lib/providers/registry';
import { connectKeys, keysUnread, vaultStatusKnown } from '../state/keys';
import { modal } from '../state/screen/ui';
import { t } from './messages';

function VaultFrame({ params, title }: { params: Record<string, string>; title: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(280);
  const dark = document.documentElement.classList.contains('dark');

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.origin !== VAULT_ORIGIN || e.source !== ref.current?.contentWindow) return;
      const m = parseFromVaultView(e.data);
      if (m?.type === 'vault-resize') setHeight(Math.min(1200, Math.max(100, m.height)));
      // When Esc is pressed inside the frame, close the open settings screen
      if (m?.type === 'vault-escape') modal.value = null;
    };
    window.addEventListener('message', onMsg);
    return () => {
      window.removeEventListener('message', onMsg);
      void connectKeys();
    };
  }, []);

  // The vault page keeps 4 px around its content for focus rings. That margin spills over (and collapses with the
  // spacing around the frame), so the page's cards line up with the app's
  return (
    <div>
      <iframe
        ref={ref}
        src={vaultViewUrl({ ...params, theme: dark ? 'dark' : 'light' })}
        title={title}
        referrerpolicy="no-referrer"
        class="-m-1 block w-[calc(100%+0.5rem)] max-w-none border-0"
        style={{ height: `${height}px` }}
      />
    </div>
  );
}

/** Key setup form. compact: inside a card of the settings, where it does not say where keys are kept */
export function KeyPanel({ accountId, compact }: { accountId: string; compact?: boolean }) {
  return <VaultFrame params={{ view: 'keys', provider: accountId, ...(compact ? { compact: '1' } : {}) }} title={t('keys.frameKeys')} />;
}

/** For someone with no key yet: the provider's page where one is made, and the one thing to set there */
export function MakeKey({ providerId }: { providerId: string }) {
  const { keyUrl } = getPreset(providerId);
  return (
    <div class="space-y-1">
      {keyUrl && (
        <p class="text-sm">
          <a href={keyUrl} target="_blank" rel="noopener noreferrer" class="text-accent-text underline">
            {t('keys.make', { host: new URL(keyUrl).host })}
          </a>
        </p>
      )}
      <p class="text-xs leading-5 text-muted">{t('keys.limit')}</p>
    </div>
  );
}

/** Deleting all keys */
export function ClearKeysPanel() {
  return <VaultFrame params={{ view: 'clear' }} title={t('keys.frameClear')} />;
}

/** While the vault has not said which keys there are: that they are being read, or why they could not be. Nothing once it has */
export function KeysNotRead() {
  if (vaultStatusKnown.value) return null;
  if (!keysUnread.value)
    return (
      <p role="status" class="px-1 text-xs leading-5 text-muted">
        {t('keys.reading')}
      </p>
    );
  return (
    <p role="alert" class="rounded-lg border border-danger/40 bg-danger-soft px-3 py-2 text-sm text-danger">
      {keysUnread.value}
    </p>
  );
}
