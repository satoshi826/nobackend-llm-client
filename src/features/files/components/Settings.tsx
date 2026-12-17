// Settings → ファイル
import { useEffect, useState } from 'preact/hooks';
import { Group, PermissionRow, Row, ToggleRow } from '../../../components/settings/settings-ui';
import { Button, Icon, Select } from '../../../components/ui';
import { DELETE_FILES, FILE_TOOLS, FILE_TOOLS_DEFAULT, PREVIEW_PAGE } from '../tools';
import { saveSettings, settings } from '../../../state/settings';
import { TRASH_DAYS } from '../../../lib/db/trash';
import { allowFolder, canKeepInFolder, fileSettings, saveVersions, VERSION_CHOICES, filesFolder, folderAccess, folderChoice, moveToBrowser, moveToFolder, moving, showInFinder } from '../state';
import { formatDateTime, formatNumber } from '../../../lib/i18n';
import { copyState, takeOverCopy } from '../../../state/folder-copy';
import { t } from '../messages';
import { sentences, t as tc } from '../../../components/messages';

export function FilesSettings() {
  const f = filesFolder();
  const [folder, setFolder] = useState('');
  useEffect(() => {
    void f?.location().then(setFolder);
  }, [f]);
  return (
    <div class="space-y-8">
      <Group footer={t('settings.attachNote')}>
        <ToggleRow
          checked={fileSettings.value.value.fileTools}
          onChange={(v) => void fileSettings.save({ fileTools: v })}
          label={t('settings.toggle')}
          hint={t('settings.toggleDesc', { before: formatNumber(700), after: formatNumber(2000) })}
          // What files are for, and where they are kept: this browser, or the folder below
          help={sentences(t('settings.desc'), !f && t('settings.stored'), t('settings.toggleHelp'))}
        >
          <PermissionRow label={t('settings.permission')} tools={FILE_TOOLS} fallback={FILE_TOOLS_DEFAULT} />
          <ToggleRow
            checked={settings.value.toolPermissions[DELETE_FILES] === 'allow'}
            onChange={(v) => void saveSettings({ toolPermissions: { ...settings.value.toolPermissions, [DELETE_FILES]: v ? 'allow' : 'ask' } })}
            label={t('settings.deleteFreely')}
            hint={t('settings.deleteFreelyHint', { days: formatNumber(TRASH_DAYS) })}
          />
          {/* Trying a page runs the model's scripts (in the sandbox): asked like running code, until the user chooses */}
          <PermissionRow label={t('settings.previewPermission')} tools={[PREVIEW_PAGE]} />
          <ToggleRow
            checked={fileSettings.value.value.preview3d}
            onChange={(v) => void fileSettings.save({ preview3d: v })}
            label={t('settings.preview3d')}
            hint={t('settings.preview3dHint', { tokens: formatNumber(80) })}
            help={t('settings.preview3dHelp')}
          />
        </ToggleRow>
      </Group>
      <Group>
        <Row
          label={t('settings.versions')}
          hint={t('settings.versionsHint')}
          help={t('settings.versionsHelp')}
          control={
            <Select aria-label={t('settings.versions')} value={String(fileSettings.value.value.versions)} onChange={(e) => void saveVersions(Number(e.currentTarget.value))}>
              {VERSION_CHOICES.map((n) => (
                <option key={n} value={n}>
                  {t('settings.versionsOption', { n: formatNumber(n) })}
                </option>
              ))}
            </Select>
          }
        />
      </Group>
      {/* Where the browser forgets a folder's leave, the files stay in the app (a folder is a backup: Settings → Privacy and data) */}
      {canKeepInFolder ? (
        <Group title={t('settings.folder')} help={t('where.help')}>
          {f ? <PickedFolder name={folder} /> : <Row label={t('where.browser')} hint={moving.value ?? t('where.browserHint')} control={<MoveButton onClick={() => void moveToFolder()} label={tc('where.toFolder')} />} />}
        </Group>
      ) : (
        !folderChoice &&
        f && (
          <Group title={t('settings.folder')} help={t('settings.folderHelp')}>
            <Row
              label={folder}
              control={
                <Button variant="outline" class="text-xs" onClick={() => showInFinder()}>
                  <Icon name="folder" class="size-3.5" />
                  {t('showInFinder')}
                </Button>
              }
            />
          </Group>
        )
      )}
    </div>
  );
}

function MoveButton({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <Button variant="outline" class="text-xs" disabled={!!moving.value} onClick={onClick}>
      <Icon name="folder" class="size-3.5" />
      {label}
    </Button>
  );
}

/**
 * The folder the user picked: its name, how the copy of the data there stands, the leave to use it when the browser
 * asks again, and the way back
 */
function PickedFolder({ name }: { name: string }) {
  const needed = folderAccess.value === 'needed';
  const copy = copyState.value;
  const copyNote = copy === 'other' ? t('where.copyOther') : copy && t('where.copyAt', { time: formatDateTime(copy.at) });
  return (
    <Row
      label={name}
      hint={moving.value ?? (needed ? t('where.needsAccess') : sentences(t('where.pickedHint'), copyNote))}
      control={
        <div class="flex flex-wrap justify-end gap-2">
          {needed && (
            <Button variant="primary" class="text-xs" disabled={!!moving.value} onClick={() => void allowFolder()}>
              {t('where.allow')}
            </Button>
          )}
          {copy === 'other' && (
            <Button variant="outline" class="text-xs" disabled={!!moving.value} onClick={() => void takeOverCopy()}>
              {t('where.takeOver')}
            </Button>
          )}
          <MoveButton onClick={() => void moveToBrowser(name)} label={tc('where.toBrowser')} />
        </div>
      }
    />
  );
}
