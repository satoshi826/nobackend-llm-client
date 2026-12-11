// Settings → コードの実行: the sandbox, for chat (the JavaScript tool, "Run" on code blocks) and files (HTML / SVG)
import { useState } from 'preact/hooks';
import { saveSettings, settings } from '../../state/settings';
import { allowSites, removeSite, sandboxSites, siteOf } from '../../state/sandbox-sites';
import { SANDBOX_NETWORKS } from '../../lib/sandbox/client';
import { Button, Icon, IconButton, Segmented, TextField } from '../../components/ui';
import { Group, PermissionRow, Row, ToggleRow } from '../../components/settings/settings-ui';
import { RUN_JAVASCRIPT, SAVE_SCRIPT_FILES } from '../files';
import { t } from './messages';
import { sentences } from '../../components/messages';

/** The sites the sandbox may reach on Ask: each removable, and a field to add one */
function Sites() {
  const hosts = sandboxSites.value.value.hosts;
  const [text, setText] = useState('');
  const [invalid, setInvalid] = useState(false);
  const add = () => {
    const host = siteOf(text);
    setInvalid(!host);
    if (!host) return;
    void allowSites([host]);
    setText('');
  };
  return (
    <>
      {hosts.length === 0 && <Row hint={t('settings.sites.empty')} />}
      {hosts.map((h) => (
        <Row
          key={h}
          label={h}
          control={
            <IconButton variant="remove" label={t('settings.sites.remove', { host: h })} onClick={() => void removeSite(h)}>
              <Icon name="trash" />
            </IconButton>
          }
        />
      ))}
      <Row
        below={
          <form
            class="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <TextField
              class="min-w-0 flex-1"
              aria-label={t('settings.sites.label')}
              placeholder={t('settings.sites.placeholder')}
              autocapitalize="off"
              spellcheck={false}
              value={text}
              aria-invalid={invalid || undefined}
              onInput={(e) => (setText(e.currentTarget.value), setInvalid(false))}
            />
            <Button type="submit" variant="outline" disabled={!text.trim()}>
              <Icon name="plus" />
              {t('settings.sites.add')}
            </Button>
          </form>
        }
      />
      {invalid && <Row hint={t('settings.sites.invalid')} />}
    </>
  );
}

export function SandboxSettings() {
  const s = settings.value;
  return (
    <div class="space-y-8">
      <Group>
        <PermissionRow label={t('settings.tool')} help={sentences(t('settings.desc'), t('settings.toolDesc'))} tools={[RUN_JAVASCRIPT]} />
        <ToggleRow
          checked={s.toolPermissions[SAVE_SCRIPT_FILES] === 'allow'}
          onChange={(v) => saveSettings({ toolPermissions: { ...s.toolPermissions, [SAVE_SCRIPT_FILES]: v ? 'allow' : 'ask' } })}
          label={t('settings.saveFreely')}
          hint={t('settings.saveFreelyHint')}
        />
        <ToggleRow checked={s.codeRunButtons} onChange={(v) => saveSettings({ codeRunButtons: v })} label={t('settings.runButtons')} help={t('settings.runButtonsHelp')} />
        <ToggleRow checked={s.htmlFilePreview} onChange={(v) => saveSettings({ htmlFilePreview: v })} label={t('settings.htmlPreview')} help={t('settings.htmlPreviewHelp')} />
      </Group>
      <Group title={t('settings.network')} footer={t(`settings.network.${s.sandboxNetwork}Desc`)}>
        <Row
          below={
            <Segmented
              label={t('settings.network')}
              items={SANDBOX_NETWORKS.map((n) => ({ id: n, label: t(`settings.network.${n}`) }))}
              value={s.sandboxNetwork}
              onChange={(v) => saveSettings({ sandboxNetwork: v })}
              stretch
            />
          }
        />
        {s.sandboxNetwork === 'allowlist' && <Sites />}
      </Group>
      <Group title={t('settings.developer')} footer={t('settings.pageApiNote')}>
        <ToggleRow checked={s.pageApi} onChange={(v) => saveSettings({ pageApi: v })} label={t('settings.pageApi')} hint={t('settings.pageApiDesc')} help={t('settings.pageApiHelp')} />
      </Group>
    </div>
  );
}
