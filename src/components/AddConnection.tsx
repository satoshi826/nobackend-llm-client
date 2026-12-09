// Adding a connection: choose a provider, then save its key. The provider becomes a connection, turned on, once its
// key is stored (a provider that needs no key, at once; one on the user's machine, once its address is set). Used on
// the first screen and in Settings → 接続とキー
import { useEffect, useRef, useState } from 'preact/hooks';
import { getPreset } from '../lib/providers/registry';
import { accountById } from '../lib/keys/accounts';
import { keyStatus } from '../state/keys';
import { connections, hostOfProvider, providers, setProviderEnabled } from '../state/models';
import { KeyPanel } from './KeyPanel';
import { AddressField } from './AddressField';
import { Button, Icon } from './ui';
import { t } from './messages';

/**
 * compact: inside a card of the settings (the key's rows are recessed, and where keys are kept is told there already).
 * onChoose: told the provider chosen, and null on going back to the list
 */
export function AddConnection({ onAdded, onChoose, heading = true, compact }: { onAdded(id: string): void; onChoose?(id: string | null): void; heading?: boolean; compact?: boolean }) {
  const [chosen, setChosenState] = useState<string | null>(null);
  const [addressSet, setAddressSet] = useState(false);
  const setChosen = (id: string | null) => {
    setChosenState(id);
    setAddressSet(false);
    onChoose?.(id);
  };
  const account = chosen ? accountById(chosen) : undefined;
  const saved = chosen !== null && (account?.loopback ? addressSet : !!account?.keyOptional || keyStatus(chosen).present);
  // onAdded may change identity every render: the latest one is told, once per provider saved
  const latestOnAdded = useRef(onAdded);
  latestOnAdded.current = onAdded;
  useEffect(() => {
    if (!chosen || !saved) return;
    void setProviderEnabled(chosen, true).then(() => latestOnAdded.current(chosen));
  }, [chosen, saved]);

  const back = (
    <Button variant="outline" class="text-xs" onClick={() => setChosen(null)}>
      <Icon name="chevron-left" class="size-3.5" />
      {t('conn.back')}
    </Button>
  );
  if (chosen && !saved && account?.loopback)
    return (
      <div class="space-y-3">
        <p class="text-xs text-muted">{t('conn.addressNote')}</p>
        <AddressField id={chosen} connect onSaved={() => setAddressSet(true)} />
        {back}
      </div>
    );
  if (chosen && !saved) {
    const keyUrl = getPreset(chosen).keyUrl;
    return (
      <div class="space-y-3">
        <p class="text-xs text-muted">{t('conn.keyNote')}</p>
        {keyUrl && (
          <p class="text-sm">
            <a href={keyUrl} target="_blank" rel="noopener noreferrer" class="text-accent-text underline">
              {t('conn.makeKey', { host: new URL(keyUrl).host })}
            </a>
          </p>
        )}
        <KeyPanel accountId={chosen} compact={compact} />
        {back}
      </div>
    );
  }
  const added = new Set(connections.value.map((p) => p.id));
  const available = providers.value.filter((p) => !added.has(p.id));
  // Providers with a free tier first, each group A–Z; the groups are named only when there are two
  const groups = [
    { title: t('conn.freeTier'), list: available.filter((p) => getPreset(p.id).freeTier) },
    { title: t('conn.others'), list: available.filter((p) => !getPreset(p.id).freeTier) }
  ].filter((g) => g.list.length);
  const GroupHeading = heading ? 'h4' : 'h3';
  return (
    <div>
      {heading && <h3 class="mb-2 text-sm font-semibold">{t('conn.chooseHeading')}</h3>}
      <div class="space-y-4">
        {groups.map((g) => (
          <section key={g.title}>
            {groups.length > 1 && <GroupHeading class="mb-2 text-xs font-semibold text-muted">{g.title}</GroupHeading>}
            <ul class="space-y-2">
              {g.list.map((p) => {
                const preset = getPreset(p.id);
                return (
                  <li key={p.id}>
                    <button type="button" class="w-full rounded-xl border border-line p-3 text-left hover:border-line-strong hover:bg-glass" onClick={() => setChosen(p.id)}>
                      <div class="flex items-center gap-2">
                        <span class="shrink-0 font-medium">{preset.label}</span>
                        <span class="min-w-0 truncate text-xs text-muted">{hostOfProvider(p.id)}</span>
                        <Icon name="chevron-right" class="ml-auto size-4 shrink-0 text-faint" />
                      </div>
                      {preset.tagline && <p class="mt-1 text-xs leading-5 text-muted">{preset.tagline}</p>}
                      {preset.freeTier && <p class="mt-1 text-xs leading-5 text-muted">{preset.freeTier}</p>}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
