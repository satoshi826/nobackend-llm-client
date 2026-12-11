// Settings → コードの実行: the sandbox, for chat (the shell's python3 and node, "Run" on code blocks) and files (HTML / SVG),
// and the Python python3 runs, installed in this browser
import { useEffect, useState } from 'preact/hooks';
import { saveSettings, settings } from '../../state/settings';
import { allowSites, removeSite, sandboxSites, siteOf } from '../../state/sandbox-sites';
import { SANDBOX_NETWORKS } from '../../lib/sandbox/client';
import { installedPython, installPython, PYTHON_SIZE, removePython, type PythonInstall } from '../../lib/sandbox/python';
import { onTableWrite } from '../../lib/db/changes';
import { formatBytes, formatDate } from '../../lib/i18n';
import { messageOf } from '../../lib/parse';
import { PYODIDE_VERSION } from '../../../sandbox/shell-protocol';
import { Button, Icon, IconButton, Segmented, Spinner, TextField } from '../../components/ui';
import { Group, PermissionRow, Row, ToggleRow } from '../../components/settings/settings-ui';
import { RUN_CODE } from '../files';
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

/** The Python python3 runs: installed or not, what it takes and what each package takes; installed now, or removed with them */
function PythonGroup() {
  // undefined until read; null: not installed
  const [python, setPython] = useState<PythonInstall | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  useEffect(() => {
    const read = () => void installedPython().then((p) => setPython(p ?? null));
    read();
    return onTableWrite((table) => table === 'python' && read());
  }, []);
  const install = () => {
    setBusy(true);
    setFailed('');
    installPython()
      .catch((e: unknown) => setFailed(messageOf(e)))
      .finally(() => setBusy(false));
  };
  const control =
    python === undefined ? null : busy ? (
      <Spinner class="size-4" />
    ) : python ? (
      <Button variant="danger" onClick={() => void removePython()}>
        <Icon name="trash" />
        {t('settings.python.remove')}
      </Button>
    ) : (
      <Button variant="outline" onClick={install}>
        <Icon name="download" />
        {t('settings.python.install')}
      </Button>
    );
  return (
    <Group title="Python" footer={t('settings.python.note')}>
      <Row
        label={`Pyodide ${PYODIDE_VERSION}`}
        hint={
          python === undefined
            ? undefined
            : python
              ? t('settings.python.installed', { size: formatBytes(python.bytes), date: formatDate(python.at) })
              : t('settings.python.notInstalled', { size: formatBytes(PYTHON_SIZE) })
        }
        control={control}
      />
      {failed && <Row hint={t('settings.python.failed', { detail: failed })} />}
      {python && (
        <Row
          label={t('settings.python.packages')}
          hint={python.packages.length ? undefined : t('settings.python.noPackages')}
          below={
            python.packages.length > 0 && (
              <ul aria-label={t('settings.python.packages')} class="divide-y divide-line rounded-lg bg-sunken text-xs">
                {python.packages.map((p) => (
                  <li key={p.name} class="flex items-baseline justify-between gap-3 px-3 py-1.5">
                    <span class="min-w-0 font-mono break-all">{`${p.name} ${p.version}`}</span>
                    <span class="shrink-0 text-muted tabular-nums">{formatBytes(p.bytes)}</span>
                  </li>
                ))}
              </ul>
            )
          }
        />
      )}
    </Group>
  );
}

export function SandboxSettings() {
  const s = settings.value;
  return (
    <div class="space-y-8">
      <Group>
        <PermissionRow label={t('settings.tool')} help={sentences(t('settings.desc'), t('settings.toolDesc'))} tools={[RUN_CODE]} />
        <ToggleRow checked={s.codeRunButtons} onChange={(v) => saveSettings({ codeRunButtons: v })} label={t('settings.runButtons')} help={t('settings.runButtonsHelp')} />
        <ToggleRow checked={s.htmlFilePreview} onChange={(v) => saveSettings({ htmlFilePreview: v })} label={t('settings.htmlPreview')} help={t('settings.htmlPreviewHelp')} />
      </Group>
      <PythonGroup />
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
