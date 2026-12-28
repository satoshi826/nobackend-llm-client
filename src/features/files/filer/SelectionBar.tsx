// What can be done with the entries picked, at the bottom of the file manager (near the thumb on a phone), and the mark
// under a finger that carries entries
import type { FileEntry } from '../../../lib/db/catalog';
import { formatNumber } from '../../../lib/i18n';
import { useState } from 'preact/hooks';
import { Icon, IconButton, cx, type IconName } from '../../../components/ui';
import { ConversationPicker } from '../../../components/ConversationPicker';
import { ActionMenu, type MenuAction } from '../components/common';
import { attachTo, downloadFile } from '../state';
import { carried } from './drag';
import { t } from '../messages';

/** An action: on a phone its icon over its name, elsewhere beside it */
function Act({ icon, label, danger, disabled, onClick }: { icon: IconName; label: string; danger?: boolean; disabled?: boolean; onClick(): void }) {
  return (
    <button
      type="button"
      disabled={disabled}
      class={cx(
        'flex min-w-0 flex-1 flex-col items-center gap-1 rounded-xl py-2 text-[10px] not-disabled:hover:bg-glass-strong disabled:cursor-not-allowed disabled:opacity-40 sm:flex-none sm:flex-row sm:gap-1.5 sm:px-3 sm:text-sm',
        danger ? 'text-danger' : 'text-ink'
      )}
      onClick={onClick}
    >
      <Icon name={icon} class="size-5 shrink-0 sm:size-4" />
      <span class="max-w-full truncate">{label}</span>
    </button>
  );
}

export function SelectionBar({ n, all, files, one, onClear, onAll, onMove, onRemove }: {
  n: number;
  /** Everything shown is picked */
  all: boolean;
  /** The files among what is picked (folders are neither attached nor downloaded) */
  files: FileEntry[];
  /** The menu of the entry picked, when it is the only one */
  one: MenuAction[];
  onClear(): void;
  onAll(): void;
  onMove(): void;
  onRemove(): void;
}) {
  const [choosing, setChoosing] = useState(false);
  return (
    <div class="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-center p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <div class="panel fade-in pointer-events-auto flex w-full flex-col rounded-2xl p-1.5 whitespace-nowrap sm:w-auto sm:flex-row sm:items-center sm:gap-1" role="toolbar" aria-label={t('filer.selectionActions')}>
        <div class="flex items-center gap-1 text-sm">
          <IconButton label={t('filer.clearSelection')} onClick={onClear}>
            <Icon name="x" />
          </IconButton>
          <span class="font-medium text-ink-strong tabular-nums">{t('filer.selected', { n: formatNumber(n) })}</span>
          <button type="button" class="ml-auto rounded-lg px-2.5 py-1.5 text-xs text-muted hover:bg-glass-strong hover:text-ink sm:ml-1" onClick={onAll}>
            {t(all ? 'filer.deselectAll' : 'filer.selectAll')}
          </button>
        </div>
        <div class="flex items-stretch sm:items-center">
          <Act icon="paperclip" label={t('useInChat')} disabled={!files.length} onClick={() => setChoosing(true)} />
          <Act icon="folder" label={t('filer.move')} onClick={onMove} />
          <Act icon="download" label={t('download')} disabled={!files.length} onClick={() => void Promise.all(files.map((f) => downloadFile(f)))} />
          <Act icon="trash" label={t('delete')} danger onClick={onRemove} />
          {one.length > 0 && <ActionMenu class="grid flex-1 place-items-center sm:flex-none" actions={one} />}
        </div>
      </div>
      {choosing && <ConversationPicker title={t('attachTo')} onPick={(to) => void attachTo(files, to)} onClose={() => setChoosing(false)} />}
    </div>
  );
}

/** What a finger carries, beside it */
export function Carried() {
  const at = carried.value;
  if (!at) return null;
  return (
    <div class="panel pointer-events-none fixed top-0 left-0 z-50 flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium text-ink-strong" style={{ translate: `calc(${at.x}px - 50%) calc(${at.y}px - 160%)` }}>
      <Icon name="files" class="size-4" />
      {t('filer.count', { n: formatNumber(at.keys.length) })}
    </div>
  );
}
