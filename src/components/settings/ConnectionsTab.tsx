// Settings → 接続とキー: the connections the user added (on or off), and deleting all keys (last)
import { useState } from 'preact/hooks';
import { connections, enabledProviders, hostOfProvider, providers, setProviderEnabled } from '../../state/models';
import { vaultStatusKnown } from '../../state/keys';
import { providerSettingsOf, setProviderSetting } from '../../state/settings';
import { getPreset } from '../../lib/providers/registry';
import { accountById } from '../../lib/keys/accounts';
import { ClearKeysPanel, KeyPanel, KeysNotRead } from '../KeyPanel';
import { Badge, Button, Icon, useInPlace } from '../ui';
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
            <ToggleRow key={d.key} checked={values[d.key] ?? d.default} onChange={(v) => setProviderSetting(id, d.key, v)} label={d.label} hint={d.desc} />
          ))}
        </div>
      )}
    </div>
  );
}

export function ConnectionsTab() {
  const list = connections.value;
  // One just added opens: its key and settings come next
  const [open, setOpen] = useState('');
  // Adding opens in place of its button; the keyboard comes back to it
  const add = useInPlace<HTMLButtonElement>();
  const enabled = new Set(enabledProviders.value.map((p) => p.id));
  return (
    <div class="space-y-8">
      <KeysNotRead />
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
        {list.length === 0 && !add.open && vaultStatusKnown.value && <Row hint={t('conn.none')} />}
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
      <ClearKeysPanel />
    </div>
  );
}

