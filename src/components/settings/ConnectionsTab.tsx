// Settings → 接続とキー: where keys are kept, the connections the user added (on or off), auto-lock, and the vault's
// passphrase and keys (deleting all keys last)
import { useState } from 'preact/hooks';
import { currentConv } from '../../state/conversations';
import { vaultState } from '../../state/keys';
import { connections, enabledProviders, hostOfProvider, providers, setProviderEnabled } from '../../state/models';
import { providerSettingsOf, saveSettings, setProviderSetting, settings } from '../../state/settings';
import { vaultIsolated, VAULT_ORIGIN } from '../../lib/vault/client';
import { getPreset } from '../../lib/providers/registry';
import { accountById } from '../../lib/keys/accounts';
import { KeyPanel, VaultSecurityPanel } from '../KeyPanel';
import { Badge, Button, HelpTip, Icon, Select, cx, useInPlace } from '../ui';
import { Group, Row, Switch, ToggleRow } from './settings-ui';
import { AccountRow } from './AccountRow';
import { AddConnection } from '../AddConnection';
import { AddressField } from '../AddressField';
import { connectionFeatures, textOf } from '../extensions';
import { t } from './messages';

/** A connection's address (one on the user's machine), its key, what it offers, and its own settings */
function ConnectionDetails({ id }: { id: string }) {
  const preset = getPreset(id);
  const values = providerSettingsOf(id, preset.settings);
  const offers = [t('conn.chat'), ...connectionFeatures.filter((f) => f.offeredBy(id)).map((f) => textOf(f.label))];
  return (
    <div class="space-y-3">
      <div class="flex flex-wrap items-center gap-1.5 text-xs text-muted">
        <span>{t('conn.offers')}</span>
        {offers.map((o) => (
          <Badge key={o}>{o}</Badge>
        ))}
      </div>
      {accountById(id)?.loopback && <AddressField id={id} />}
      <KeyPanel accountId={id} compact />
      {!!preset.settings?.length && (
        <div class="divide-y divide-line rounded-xl bg-sunken [&>div]:px-3">
          {preset.settings.map((d) => (
            <ToggleRow key={d.key} checked={values[d.key]} onChange={(v) => setProviderSetting(id, d.key, v)} label={d.label} hint={d.desc} />
          ))}
        </div>
      )}
      <p class="text-xs text-muted">{accountById(id)?.keyOptional ? t('conn.removeKeyless') : t('conn.removeHint')}</p>
    </div>
  );
}

export function ConnectionsTab() {
  const list = connections.value;
  const [open, setOpen] = useState<string>(() => (list.some((p) => p.id === currentConv.value.providerId) ? currentConv.value.providerId : (list[0]?.id ?? '')));
  // Adding opens in place of its button; the keyboard comes back to it
  const add = useInPlace<HTMLButtonElement>();
  const enabled = new Set(enabledProviders.value.map((p) => p.id));
  const vault = vaultIsolated ? t('conn.vaultIsolated', { host: new URL(VAULT_ORIGIN).host }) : t('conn.vaultSameOrigin');
  return (
    <div class="space-y-8">
      <div data-tip-around class={cx('flex items-center gap-1 rounded-2xl px-4 py-3 text-xs leading-5 font-semibold', vaultIsolated ? 'bg-ok-soft text-ok' : 'bg-glass-strong text-ink')}>
        <Icon name={vaultIsolated ? 'shield' : 'key'} class="size-3.5 shrink-0" />
        {vault}
        <HelpTip label={vault} text={vaultIsolated ? t('conn.vaultIsolatedText') : t('conn.vaultSameOriginText')} />
      </div>
      <Group title={t('conn.providers')}>
        {list.map((p) => {
          const on = enabled.has(p.id);
          return (
            <AccountRow
              key={p.id}
              id={p.id}
              title={p.name}
              host={hostOfProvider(p.id)}
              open={open === p.id}
              onToggle={() => setOpen(open === p.id ? '' : p.id)}
              right={
                <Switch checked={on} label={t('conn.onLabel', { name: p.name })} onChange={(v) => void setProviderEnabled(p.id, v)} />
              }
            >
              <ConnectionDetails id={p.id} />
            </AccountRow>
          );
        })}
        {list.length === 0 && !add.open && <Row hint={t('conn.none')} />}
        {add.open ? (
          <Row
            below={
              <div ref={add.area} tabIndex={-1} role="group" aria-label={t('conn.add')} class="space-y-3 outline-none">
                <AddConnection
                  compact
                  onAdded={(id) => {
                    add.close(true);
                    setOpen(id);
                  }}
                />
                <Button variant="outline" class="text-xs" onClick={() => add.close(true)}>
                  {t('conn.cancelAdd')}
                </Button>
              </div>
            }
          />
        ) : (
          list.length < providers.value.length && (
            <Row
              below={
                <Button ref={add.control} variant="outline" class="w-full justify-start" onClick={add.show}>
                  <Icon name="plus" />
                  {t('conn.add')}
                </Button>
              }
            />
          )
        )}
      </Group>
      {/* Before the vault's groups, whose last one deletes every key */}
      {vaultState.value.hasPassphrase && (
        <Group>
          <Row
            label={t('conn.autoLock')}
            help={t('conn.autoLockHelp')}
            control={
              <Select aria-label={t('conn.autoLock')} value={String(settings.value.autoLockMinutes)} onChange={(e) => saveSettings({ autoLockMinutes: Number((e.target as HTMLSelectElement).value) })}>
                {[0, 5, 15, 30, 60].map((m) => (
                  <option key={m} value={m}>
                    {m ? t('conn.autoLockMinutes', { n: m }) : t('conn.autoLockNever')}
                  </option>
                ))}
              </Select>
            }
          />
        </Group>
      )}
      <VaultSecurityPanel />
    </div>
  );
}

