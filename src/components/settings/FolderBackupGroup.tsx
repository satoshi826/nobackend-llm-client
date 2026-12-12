// Settings → Privacy and data → Back up to a folder, where the browser forgets a folder's leave at every start
// (state/folder-backup.ts): the folder, when the last backup was made, Back up now, and picking another folder
import { backingUp, backsUpToFolder, backupFolder, backUpNow } from '../../state/folder-backup';
import { chooseBackupFolder, runBackup } from '../data-folder';
import { formatDateTime } from '../../lib/i18n';
import { Button, Icon, Spinner } from '../ui';
import { Group, Row } from './settings-ui';
import { t } from './messages';
import { sentences } from '../messages';

export function FolderBackupGroup() {
  if (!backsUpToFolder) return null;
  const b = backupFolder.value;
  const busy = backingUp.value;
  return (
    <Group title={t('folderBackup.title')} help={t('folderBackup.help')}>
      <Row
        label={b ? b.folder.name : t('folderBackup.none')}
        hint={sentences(b && (b.at ? t('folderBackup.at', { time: formatDateTime(b.at) }) : t('folderBackup.notYet')), t('folderBackup.plain'))}
        control={
          <div class="flex flex-wrap justify-end gap-2">
            {b && (
              <Button variant="primary" class="text-xs" disabled={busy} aria-busy={busy} onClick={() => void runBackup(backUpNow)}>
                {busy ? <Spinner /> : <Icon name="archive" class="size-3.5" />}
                {t('folderBackup.now')}
              </Button>
            )}
            <Button variant="outline" class="text-xs" disabled={busy} aria-busy={busy && !b} onClick={() => void chooseBackupFolder()}>
              {busy && !b ? <Spinner /> : <Icon name="folder" class="size-3.5" />}
              {b ? t('folderBackup.change') : t('folderBackup.choose')}
            </Button>
          </div>
        }
      />
    </Group>
  );
}
