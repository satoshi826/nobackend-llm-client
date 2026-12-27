// Settings → Web: models' use of the web (on/off: search, fetching, curl and their code's network); while it is on,
// searching (on/off, the model's built-in search or Tavily, the route each connection ends up with, the Tavily key) and
// fetching pages (fetch_url on/off, the model that reads pages); and the ways the fetch page tries
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { saveSettings, settings } from '../../../state/settings';
import { enabledProviders } from '../../../state/models';
import { accountById } from '../../../lib/keys/accounts';
import { SERVICE_ORDER, SERVICES } from '../../../lib/tools/services';
import { getPreset } from '../../../lib/providers/registry';
import { FETCH_ROUTES } from '../../../lib/fetcher/config';
import { fetchSettingsOpen } from '../../../state/fetch-page';
import { KeyPanel } from '../../../components/KeyPanel';
import { AccountRow } from '../../../components/settings/AccountRow';
import { Button, Icon, Select, cx } from '../../../components/ui';
import { Group, ModelChoice, PermissionRow, Row, ToggleRow } from '../../../components/settings/settings-ui';
import { providerSearchRoute, SEARCH_ENGINES, webSettings } from '../state';
import { isOneOf } from '../../../lib/parse';
import { t } from '../messages';
import { sentences } from '../../../components/messages';

/** A row that only tells something (a search route, a fetch route): its mark, a name and what it means */
function InfoRow({ mark, name, desc }: { mark: ComponentChildren; name: string; desc: string }) {
  return (
    <div class="flex items-start gap-3 px-4 py-3">
      <span class="mt-0.5 flex w-4 shrink-0 justify-center text-xs text-muted">{mark}</span>
      <span class="min-w-0 flex-1">
        <span class="block text-sm text-ink">{name}</span>
        <span class="mt-0.5 block text-xs leading-5 text-muted">{desc}</span>
      </span>
    </div>
  );
}

export function SearchSettings() {
  const s = settings.value;
  const w = webSettings.value.value;
  const [open, setOpen] = useState('');
  const provs = enabledProviders.value;
  const anyNative = provs.some((p) => getPreset(p.id).nativeWebSearch);
  const reads = s.toolPermissions.fetch_url !== 'deny';
  const relay = FETCH_ROUTES.relay && new URL(FETCH_ROUTES.relay).host;
  const viaRelay: [string, string][] = relay ? [[t('settings.viaRelay'), t('settings.viaRelayDesc', { host: relay })]] : [];
  const ways: [string, string][] = [
    [t('settings.viaDirect'), t('settings.viaDirectDesc')],
    ...viaRelay,
    [t('settings.viaJina'), t('settings.viaJinaDesc', { host: new URL(FETCH_ROUTES.jina).host })]
  ];
  return (
    <div class="space-y-8">
      <Group>
        <ToggleRow checked={s.modelWeb} onChange={(v) => saveSettings({ modelWeb: v })} label={t('settings.modelWeb')} help={t('settings.modelWebHelp')} />
      </Group>
      {s.modelWeb && (
        <>
          <Group title={t('settings.searchTitle')} help={t('settings.routesNote')}>
            <ToggleRow checked={w.enabled} onChange={(v) => void webSettings.save({ enabled: v })} label={t('settings.enabled')}>
              {anyNative && (
                <Row
                  label={t('settings.engine')}
                  control={
                    <Select aria-label={t('settings.engine')} value={w.searchEngine} onChange={(e) => {
                        const v = e.currentTarget.value;
                        if (isOneOf(SEARCH_ENGINES, v)) void webSettings.save({ searchEngine: v });
                      }}>
                      <option value="builtin">{t('settings.engineNative')}</option>
                      <option value="tools">Tavily</option>
                    </Select>
                  }
                />
              )}
              {provs.map((p) => {
                const route = providerSearchRoute(p.id);
                const note = route === 'native' ? getPreset(p.id).nativeWebSearch?.note : undefined;
                return (
                  <InfoRow
                    key={p.id}
                    mark={<Icon name={route === 'native' ? 'globe' : 'search'} class={cx('size-4', route ? 'text-ink' : 'text-faint')} />}
                    name={p.name}
                    desc={[route === 'native' ? t('settings.routeNative') : route === 'tools' ? 'Tavily' : t('settings.routeNone'), note].filter(Boolean).join(' — ')}
                  />
                );
              })}
              <PermissionRow label={t('settings.tavilyPermission')} tools={['web_search']} />
            </ToggleRow>
            {SERVICE_ORDER.map((id) => {
              const a = accountById(id);
              if (!a) return null;
              return (
                <AccountRow key={id} id={id} title={a.label} host={a.host} open={open === id} onToggle={() => setOpen(open === id ? '' : id)}>
                  <div class="space-y-3">
                    <p class="text-xs leading-5 text-muted">{SERVICES[id].keyGuide}</p>
                    <KeyPanel accountId={id} compact />
                  </div>
                </AccountRow>
              );
            })}
          </Group>

          <Group title={t('settings.fetchTitle')}>
            <ToggleRow
              checked={reads}
              onChange={(v) => saveSettings({ toolPermissions: { ...s.toolPermissions, fetch_url: v ? 'ask' : 'deny' } })}
              label={t('settings.readToggle')}
              help={sentences(t('settings.readDesc'), t('settings.readNote'))}
            >
              <Row label={t('settings.readerModel')} below={<ModelChoice label={t('settings.readerModel')} value={w.readerModel} onChange={(v) => void webSettings.save({ readerModel: v })} />} />
            </ToggleRow>
          </Group>
        </>
      )}

      <Group title={t('settings.ways')} help={sentences(t('settings.waysDesc'), !relay && t('settings.relayBuild'))} footer={relay ? undefined : t('settings.noRelay')}>
        {ways.map(([name, desc], i) => (
          <InfoRow key={name} mark={i + 1} name={name} desc={desc} />
        ))}
        <Row
          label={t('settings.pageSettings')}
          hint={t('settings.pageSettingsDesc')}
          control={
            <Button variant="outline" onClick={() => (fetchSettingsOpen.value = true)}>
              {t('settings.open')}
            </Button>
          }
        />
      </Group>
    </div>
  );
}
