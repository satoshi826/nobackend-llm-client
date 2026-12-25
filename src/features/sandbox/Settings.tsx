// Settings → コードの実行: the sandbox, for chat (the shell's python3 and node, each language turned on or off for
// models, "Run" on code blocks) and files (HTML / SVG), and what running code keeps in this browser (Python, the
// libraries the app carries)
import { useEffect, useState } from 'preact/hooks';
import { saveSettings, settings, switchLanguage } from '../../state/settings';
import { allowSites, removeSite, sandboxSites, siteOf } from '../../state/sandbox-sites';
import { SANDBOX_NETWORKS } from '../../lib/sandbox/client';
import { Bone, Button, Icon, IconButton, Later, Placeholder, Segmented, TextField } from '../../components/ui';
import { Group, PermissionRow, Row, ToggleRow } from '../../components/settings/settings-ui';
import { RUN_CODE } from '../files/logic';
import type { KeptGroup, KeptPart } from './kept/kept.on-use';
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

/**
 * What running code keeps in this browser (kept/kept.on-use.tsx), loaded with what each part keeps when this screen
 * shows; a placeholder shaped like its group until then
 */
function KeptParts() {
  const [kept, setKept] = useState<{ Shown: typeof KeptGroup; parts: KeptPart[] }>();
  useEffect(() => {
    let on = true;
    void import('./kept/kept.on-use').then(async ({ KeptGroup, readKept }) => {
      const parts = await readKept();
      if (on) setKept({ Shown: KeptGroup, parts });
    });
    return () => void (on = false);
  }, []);
  if (kept) return <kept.Shown parts={kept.parts} />;
  return (
    <Later>
      <Placeholder>
        <Bone class="mx-1 h-4 w-40" />
        <div class="mt-2.5 divide-y divide-line rounded-2xl border border-line">
          {[0, 1, 2].map((i) => (
            <div key={i} class="space-y-2 px-4 py-3">
              <Bone class="h-4 w-24" />
              <Bone class="h-3 w-48" />
              <Bone class="h-9 w-36 rounded-[10px]" />
            </div>
          ))}
        </div>
      </Placeholder>
    </Later>
  );
}

export function SandboxSettings() {
  const s = settings.value;
  const modelsRun = (s.toolPermissions[RUN_CODE] ?? 'ask') !== 'deny';
  return (
    <div class="space-y-8">
      <Group>
        <PermissionRow label={t('settings.tool')} help={t('settings.desc')} tools={[RUN_CODE]}>
          {/* The languages models may use, while they may run code: turning off the last one on sets "Don't use" */}
          {modelsRun && <ToggleRow checked={s.runJavaScript} onChange={(v) => saveSettings(switchLanguage(s, 'javascript', v))} label="JavaScript" />}
          {modelsRun && <ToggleRow checked={s.runPython} onChange={(v) => saveSettings(switchLanguage(s, 'python', v))} label="Python" />}
        </PermissionRow>
        <ToggleRow checked={s.codeRunButtons} onChange={(v) => saveSettings({ codeRunButtons: v })} label={t('settings.runButtons')} help={t('settings.runButtonsHelp')} />
        <ToggleRow checked={s.htmlFilePreview} onChange={(v) => saveSettings({ htmlFilePreview: v })} label={t('settings.htmlPreview')} help={t('settings.htmlPreviewHelp')} />
      </Group>
      <Group title={t('settings.network')} footer={sentences(t(`settings.network.${s.sandboxNetwork}Desc`), s.sandboxNetwork !== 'none' && t('settings.network.models'))}>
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
      <Group title={t('settings.developer')}>
        <ToggleRow checked={s.pageApi} onChange={(v) => saveSettings({ pageApi: v })} label={t('settings.pageApi')} hint={t('settings.pageApiDesc')} help={t('settings.pageApiHelp')} />
      </Group>
      {/* Last, as it comes a moment after the rest: above other groups it moved their controls as one was pressed */}
      <KeptParts />
    </div>
  );
}
