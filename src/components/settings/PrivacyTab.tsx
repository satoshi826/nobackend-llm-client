// Settings → プライバシーとデータ: destinations, storage, backups, deleting keys and everything, the fetch log
import { useEffect, useRef, useState } from 'preact/hooks';
import { BackupPasswordNeeded, downloadExport, binaryUsage, importFromFile, storageBreakdown, wipeEverything, type StorageBreakdown } from '../../state/data';
import { vaultState } from '../../state/keys';
import { enabledProviders, hostOfProvider } from '../../state/models';
import { saveSettings, settings } from '../../state/settings';
import { showToast } from '../../state/ui';
import { dataKept } from '../../state/keep-data';
import { getPreset } from '../../lib/providers/registry';
import { SERVICES } from '../../lib/tools/services';
import { FETCH_ROUTES } from '../../lib/fetcher/config';
import { filesFolder, fileUsage } from '../../lib/db/files';
import { askConfirm } from '../ConfirmDialog';
import { canPickFolder, restoreFromFolder } from '../data-folder';
import { KeepDataGroup } from './KeepDataGroup';
import { FolderBackupGroup } from './FolderBackupGroup';
import { FetchLogGroup } from './FetchLogGroup';

import { Button, HelpTip, Icon, Spinner, TextField } from '../ui';
import { Group, Row, ToggleRow } from './settings-ui';
import { t } from './messages';
import { sentences, t as tc } from '../messages';
import { formatBytes, formatDateTime, formatNumber } from '../../lib/i18n';
import { fieldsOf, finiteOf, messageOf, recordOf } from '../../lib/parse';

const ONE_DECIMAL = { minimumFractionDigits: 1, maximumFractionDigits: 1 };

/** A destination, what goes there, and a second line where needed */
type Destination = [dest: string, what: string, more?: string];
/** A part of the storage and its size in bytes */
type Part = [name: string, bytes: number];

export function PrivacyTab() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [usage, setUsage] = useState<{ used: number; quota: number } | null>(null);
  const kept = dataKept.value;
  // Encrypted backups: on by default when the vault has a passphrase
  const [encrypt, setEncrypt] = useState(vaultState.value.hasPassphrase);
  const [pw1, setPw1] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [importPw, setImportPw] = useState('');
  const doImport = async (f: File, password?: string) => {
    try {
      const r = await importFromFile(f, password);
      setPendingFile(null);
      setImportPw('');
      const items = [t('privacy.importItemConversations', { n: formatNumber(r.conversations) })];
      if (r.skills) items.push(t('privacy.importItemSkills', { n: formatNumber(r.skills) }));
      if (r.tables.files) items.push(t('privacy.importItemFiles', { n: formatNumber(r.tables.files) }));
      const list = items.join(t('privacy.importItemSep'));
      showToast(r.skipped ? t('privacy.importedSkipped', { items: list, skipped: formatNumber(r.skipped) }) : t('privacy.imported', { items: list }));
    } catch (err) {
      if (err instanceof BackupPasswordNeeded) setPendingFile(f);
      else showToast(messageOf(err), 'error');
    }
  };
  const [binUsage, setBinUsage] = useState<{ count: number; bytes: number } | null>(null);
  // The folder the files are kept in (the desktop app's Files folder, or one picked in the browser): on disk, apart
  // from what the browser's storage holds
  const [folder, setFolder] = useState<{ location: string; count: number; bytes: number } | null>(null);
  useEffect(() => {
    void binaryUsage().then(setBinUsage);
    const f = filesFolder();
    if (f) void Promise.all([f.location(), fileUsage()]).then(([location, use]) => setFolder({ location, ...use }));
  }, []);
  const s = settings.value;
  useEffect(() => {
    void navigator.storage?.estimate?.().then((est) => setUsage({ used: est?.usage ?? 0, quota: est?.quota ?? 0 }));
  }, []);
  const rows: Destination[] = [
    ...enabledProviders.value.map(
      (p): Destination => {
        const preset = getPreset(p.id);
        const note = preset.copy?.destinationNote;
        return [
          hostOfProvider(p.id),
          note ? t('privacy.destProviderNote', { name: p.name, note }) : t('privacy.destProvider', { name: p.name }),
          // The provider's own web search: queries go to the provider too (what it costs is told in the Web tab)
          preset.nativeWebSearch ? t('privacy.destSearch') : undefined
        ];
      }
    ),
    [new URL(SERVICES.tavily.baseUrl).host, t('privacy.destTavily')],
    [t('privacy.destPages'), t('privacy.destPagesText', { jina: new URL(FETCH_ROUTES.jina).host })],
    ...(FETCH_ROUTES.relay ? [[new URL(FETCH_ROUTES.relay).host, t('privacy.destRelay')] satisfies Destination] : []),
    ...enabledProviders.value.flatMap((p) => getPreset(p.id).copy?.extraDestinations ?? []),
    [t('privacy.destOrigin'), t('privacy.destOriginText')]
  ];
  return (
    <div class="space-y-8 text-sm">
      <KeepDataGroup />
      <Group title={t('privacy.destinations')} help={t('privacy.destinationsHelp')}>
        {/* Two columns where there is room; on a phone the description goes under the destination */}
        {rows.map(([dest, what, more]) => (
          <div key={dest} class="px-4 py-3 text-xs sm:grid sm:grid-cols-[minmax(0,13rem)_1fr] sm:gap-3">
            <div class="font-mono text-ink [overflow-wrap:anywhere]">{dest}</div>
            <div class="mt-0.5 text-muted sm:mt-0">
              {what}
              {more && <span class="mt-0.5 block">{more}</span>}
            </div>
          </div>
        ))}
      </Group>

      <Group title={t('privacy.storage')}>
        {usage && (
          <Row
            label={t('privacy.usage', { used: formatBytes(usage.used), quota: formatBytes(usage.quota) })}
            hint={kept ? t('privacy.persisted') : t('privacy.notPersisted')}
            help={t('privacy.persistHelp')}
          />
        )}
        {folder && <Row label={t('privacy.folderUsage', { size: formatBytes(folder.bytes), n: formatNumber(folder.count) })} hint={folder.location} />}
        <Row below={<StorageParts />} />
      </Group>

      <Group title={t('privacy.backup')} footer={sentences(s.lastBackupAt ? t('privacy.lastExport', { date: formatDateTime(s.lastBackupAt) }) : t('privacy.notExportedYet'), t('privacy.noKeysInBackup'))}>
        <ToggleRow checked={encrypt} onChange={setEncrypt} label={t('privacy.encrypt')} hint={t('privacy.encryptDesc')}>
          <Row
            below={
              <div class="space-y-2">
                <div class="grid gap-2 sm:grid-cols-2">
                  <TextField type="password" autocomplete="new-password" placeholder={t('privacy.passwordPlaceholder')} value={pw1} onInput={(e) => setPw1(e.currentTarget.value)} aria-label={t('privacy.passwordLabel')} />
                  <TextField type="password" autocomplete="new-password" placeholder={t('privacy.passwordConfirmPlaceholder')} value={pw2} onInput={(e) => setPw2(e.currentTarget.value)} aria-label={t('privacy.passwordConfirmLabel')} />
                </div>
                {pw1.length >= 8 && pw2 && pw1 !== pw2 && <p class="text-xs text-danger">{t('privacy.passwordMismatch')}</p>}
              </div>
            }
          />
        </ToggleRow>
        <ToggleRow
          checked={s.backupIncludeImages}
          onChange={(v) => void saveSettings({ backupIncludeImages: v })}
          label={t('privacy.includeBinary')}
          hint={sentences(t('privacy.includeBinaryOff'), binUsage && t('privacy.includeBinaryNow', { count: formatNumber(binUsage.count), size: formatBytes(binUsage.bytes) }))}
          help={t('privacy.includeBinaryHelp')}
        />
        <Row
          below={
            <div class="space-y-3">
              <div class="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  disabled={busy || (encrypt && (pw1.length < 8 || pw1 !== pw2))}
                  aria-busy={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await downloadExport(encrypt ? pw1 : undefined);
                      showToast(encrypt ? t('privacy.exportedEncrypted') : t('privacy.exported'));
                      setPw1('');
                      setPw2('');
                    } catch (err) {
                      showToast(messageOf(err), 'error');
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  {busy ? <Spinner class="size-4" /> : <Icon name="download" />}
                  {t('privacy.export')}
                </Button>
                <Button variant="outline" onClick={() => fileRef.current?.click()}>
                  <Icon name="upload" />
                  {t('privacy.import')}
                </Button>
                {canPickFolder && (
                  <Button variant="outline" onClick={() => void restoreFromFolder()}>
                    <Icon name="folder" />
                    {tc('app.restoreFolder')}
                  </Button>
                )}
              </div>
              {pendingFile && (
                <form
                  class="flex flex-wrap items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void doImport(pendingFile, importPw);
                  }}
                >
                  <span class="text-xs text-muted">{t('privacy.fileEncrypted', { name: pendingFile.name })}</span>
                  <TextField type="password" autocomplete="current-password" placeholder={t('privacy.password')} value={importPw} onInput={(e) => setImportPw(e.currentTarget.value)} aria-label={t('privacy.passwordLabel')} data-autofocus />
                  <Button variant="primary" type="submit" disabled={!importPw}>
                    <Icon name="key" />
                    {t('privacy.decryptImport')}
                  </Button>
                  <Button onClick={() => setPendingFile(null)}>{t('privacy.cancel')}</Button>
                </form>
              )}
              <input
                ref={fileRef}
                type="file"
                class="hidden"
                onChange={async (e) => {
                  const input = e.currentTarget;
                  const f = input.files?.[0];
                  input.value = '';
                  if (f) await doImport(f);
                }}
              />
            </div>
          }
        />
      </Group>

      <FolderBackupGroup />

      <Group title={t('privacy.wipe')} note={t('privacy.wipeText')}>
        <Row
          below={
            <Button
              variant="danger"
              onClick={async () => {
                const files = filesFolder();
                const ok = await askConfirm({
                  title: t('privacy.wipeTitle'),
                  // The files the user keeps in a folder on disk are theirs: deleting the app's data leaves them
                  message: files ? t('privacy.wipeConfirmFolder', { folder: await files.location() }) : t('privacy.wipeConfirm'),
                  confirmLabel: t('privacy.wipeButton'),
                  danger: true,
                  requireText: t('privacy.deleteWord')
                });
                if (ok) void wipeEverything();
              }}
            >
              <Icon name="trash" />
              {t('privacy.wipeTitle')}
            </Button>
          }
        />
      </Group>

      <FetchLogGroup />
    </div>
  );
}


const mb = (bytes: number) => formatNumber(bytes / 1024 / 1024, ONE_DECIMAL);

/** What takes the space, measured when asked (it reads every record once) */
function StorageParts() {
  const [parts, setParts] = useState<{ b: StorageBreakdown; used: number; caches: number } | 'loading' | null>(null);
  if (parts === null)
    return (
      <Button
        variant="outline"
        class="text-xs"
        onClick={async () => {
          setParts('loading');
          const [b, est] = await Promise.all([storageBreakdown(), navigator.storage?.estimate?.()]);
          // Chromium's per-store split, which lib.dom does not declare
          const details = recordOf(fieldsOf(est).usageDetails, finiteOf);
          setParts({ b, used: est?.usage ?? 0, caches: details.caches ?? 0 });
        }}
      >
        <Icon name="chart" class="size-3.5" />
        {t('privacy.breakdown')}
      </Button>
    );
  if (parts === 'loading')
    return (
      <p class="flex items-center gap-2 text-xs text-muted" role="status">
        <Spinner class="size-3.5" />
        {t('privacy.breakdownLoading')}
      </p>
    );
  const { b, used, caches } = parts;
  const known = b.conversations.bytes + b.texts.bytes + b.images.bytes + b.videos.bytes + b.others.bytes + b.versions + b.other + b.python + caches;
  const rows: Part[] = [
    [t('privacy.partConversations', { n: formatNumber(b.conversations.count) }), b.conversations.bytes],
    [t('privacy.partFiles', { n: formatNumber(b.texts.count) }), b.texts.bytes],
    [t('privacy.partImages', { n: formatNumber(b.images.count) }), b.images.bytes],
    ...(b.videos.count ? [[t('privacy.partVideos', { n: formatNumber(b.videos.count) }), b.videos.bytes] satisfies Part] : []),
    ...(b.others.count ? [[t('privacy.partOthers', { n: formatNumber(b.others.count) }), b.others.bytes] satisfies Part] : []),
    ...(b.versions ? [[t('privacy.partVersions'), b.versions] satisfies Part] : []),
    [t('privacy.partOther'), b.other],
    ...(b.python ? [[t('privacy.partPython'), b.python] satisfies Part] : []),
    ...(caches ? [[t('privacy.partApp'), caches] satisfies Part] : []),
    ...(used > known ? [[t('privacy.partBrowser'), used - known] satisfies Part] : [])
  ];
  return (
    <div class="space-y-1.5">
      <ul class="divide-y divide-line rounded-lg bg-sunken text-xs">
        {rows.map(([name, bytes]) => (
          <li key={name} class="flex items-baseline justify-between gap-3 px-3 py-1.5">
            <span class="min-w-0">{name}</span>
            <span class="shrink-0 tabular-nums text-muted">{t('privacy.partSize', { size: mb(bytes) })}</span>
          </li>
        ))}
      </ul>
      <p data-tip-around class="flex items-center gap-1 text-xs text-muted">
        {t('privacy.breakdownNote')}
        <HelpTip label={t('privacy.storage')} text={t('privacy.breakdownHelp')} />
      </p>
    </div>
  );
}
