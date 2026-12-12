// Settings → コードの実行: the sandbox, for chat (the shell's python3 and node, each language turned on or off for
// models, "Run" on code blocks) and files (HTML / SVG), and the Python python3 runs, installed in this browser
import { useEffect, useRef, useState } from 'preact/hooks';
import { saveSettings, settings, switchLanguage } from '../../state/settings';
import { reflow } from '../../state/motion';
import { allowSites, removeSite, sandboxSites, siteOf } from '../../state/sandbox-sites';
import { SANDBOX_NETWORKS } from '../../lib/sandbox/client';
import { installedPython, installPython, PYTHON_SIZE, removePython, type PythonInstall } from '../../lib/sandbox/python';
import { onTableWrite } from '../../lib/db/changes';
import { formatBytes, formatDate, formatNumber } from '../../lib/i18n';
import { messageOf } from '../../lib/parse';
import { PYODIDE_VERSION } from '../../../sandbox/shell-protocol';
import { Button, Disclosure, Icon, IconButton, Segmented, Spinner, TextField } from '../../components/ui';
import { Group, PermissionRow, Row, Switch, ToggleRow } from '../../components/settings/settings-ui';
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

/**
 * The Python python3 runs, in its row under the code permission: installed or not, installed now or removed, and the
 * packages kept with it (folded). switchable: models may run code, so its switch is there (else Run still uses it)
 */
function PythonRow({ switchable }: { switchable: boolean }) {
  const s = settings.value;
  const control = useRef<HTMLSpanElement>(null);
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
  const packages = python?.packages ?? [];
  const packagesLabel = t('settings.python.packages', { n: formatNumber(packages.length) });
  return (
    <Row
      label="Python"
      help={sentences(switchable && t('settings.languagesHelp'), t('settings.python.help'))}
      hint={
        python === undefined
          ? undefined
          : python
            ? t('settings.python.installed', { version: PYODIDE_VERSION, size: formatBytes(python.bytes), date: formatDate(python.at) })
            : t('settings.python.notInstalled', { version: PYODIDE_VERSION, size: formatBytes(PYTHON_SIZE) })
      }
      control={
        switchable && (
          // The last language turned off hides the JavaScript row, moving the rest (`reflow`)
          <span ref={control} class="contents">
            <Switch label="Python" checked={s.runPython} onChange={(v) => reflow(control.current, () => saveSettings(switchLanguage(s, 'python', v)))} />
          </span>
        )
      }
      below={
        python !== undefined && (
          <div class="space-y-2.5">
            {python ? (
              <Button variant="danger" onClick={() => void removePython()}>
                <Icon name="trash" />
                {t('settings.python.remove')}
              </Button>
            ) : (
              <Button variant="outline" disabled={busy} onClick={install}>
                {busy ? <Spinner class="size-4" /> : <Icon name="download" />}
                {t('settings.python.install')}
              </Button>
            )}
            {failed && <p class="text-xs leading-5 text-muted">{t('settings.python.failed', { detail: failed })}</p>}
            {packages.length > 0 && (
              <Disclosure class="text-xs" summary={packagesLabel}>
                <ul aria-label={packagesLabel} class="mt-2 divide-y divide-line rounded-lg bg-glass">
                  {packages.map((p) => (
                    <li key={p.name} class="flex items-baseline justify-between gap-3 px-3 py-1.5">
                      <span class="min-w-0 font-mono break-all">{`${p.name} ${p.version}`}</span>
                      <span class="shrink-0 text-muted tabular-nums">{formatBytes(p.bytes)}</span>
                    </li>
                  ))}
                </ul>
              </Disclosure>
            )}
          </div>
        )
      }
    />
  );
}

export function SandboxSettings() {
  const s = settings.value;
  const modelsRun = (s.toolPermissions[RUN_CODE] ?? 'ask') !== 'deny';
  return (
    <div class="space-y-8">
      <Group>
        <PermissionRow label={t('settings.tool')} help={sentences(t('settings.desc'), t('settings.toolDesc'))} tools={[RUN_CODE]}>
          {/* The languages models may use, while they may run code: turning off the last one on sets "Don't use".
              Python stays, for its install, which Run uses whatever models may */}
          {modelsRun && <ToggleRow checked={s.runJavaScript} onChange={(v) => saveSettings(switchLanguage(s, 'javascript', v))} label="JavaScript" help={t('settings.languagesHelp')} />}
          <PythonRow switchable={modelsRun} />
        </PermissionRow>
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
