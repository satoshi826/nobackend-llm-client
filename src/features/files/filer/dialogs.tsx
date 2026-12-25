// The file manager's dialogs: a name to give, and where to move entries
import { useState } from 'preact/hooks';
import { Button, Modal, TextField } from '../../../components/ui';
import { FolderBrowser } from '../components/FolderBrowser';
import { formatNumber } from '../../../lib/i18n';
import { t } from '../messages';

/** A name to give: a folder's new path, a file's or image's new name, or a new folder's name */
export function RenameDialog({ title, label, note, initial, onClose, onSave }: { title: string; label: string; note?: string; initial: string; onClose(): void; onSave(value: string): Promise<boolean> }) {
  const [value, setValue] = useState(initial);
  return (
    <Modal title={title} onClose={onClose}>
      <form
        class="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await onSave(value)) onClose();
        }}
      >
        <label class="block space-y-1 text-xs text-muted">
          <span>{label}</span>
          <TextField class="w-full" value={value} onInput={(e) => setValue(e.currentTarget.value)} autoFocus />
        </label>
        {note && <p class="text-xs text-muted">{note}</p>}
        <div class="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="primary" type="submit" disabled={!value.trim() || value.trim() === initial}>
            {t('save')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Where to move entries (`moving`: their keys, all of `from`, the open folder): any folder but the ones that move */
export function MoveDialog({ moving, from, onClose, onMove }: { moving: string[]; from: string; onClose(): void; onMove(folder: string): Promise<void> }) {
  return (
    <FolderBrowser
      title={t('filer.moveTo', { n: formatNumber(moving.length) })}
      start={from}
      without={moving.filter((k) => k.startsWith('d:')).map((k) => k.slice(2))}
      none={t('browse.moveNone')}
      take={(to) => (to === from ? undefined : t('browse.moveHere'))}
      onPick={(to) => void onMove(to)}
      onClose={onClose}
    />
  );
}
