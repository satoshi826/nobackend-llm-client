// Recently deleted: the files in the trash, each with where it was, when it was deleted and its size, to restore (back
// at its path, with its id) or to delete for good; and emptying the trash. Both deletions ask first: they cannot be
// undone
import { useEffect } from 'preact/hooks';
import { askConfirm } from '../../../components/ConfirmDialog';
import { PageHeader } from '../../../components/PageHeader';
import { sentences } from '../../../components/messages';
import { Button, EmptyState, Icon, Later } from '../../../components/ui';
import { formatBytes, formatNumber } from '../../../lib/i18n';
import { baseName, folderOf } from '../../../lib/paths';
import { TRASH_DAYS, type TrashEntry } from '../../../lib/db/trash';
import { showToast } from '../../../state/toast';
import { deleteForGood, emptyTrash, refreshTrash, restoreTrashed, trashList } from '../state';
import { ActionMenu, formatDate, SubBar } from '../components/common';
import { EntriesPlaceholder } from '../components/placeholders';
import { KIND_ICONS, viewLabel, VIEW_ICONS } from './use-items';
import { t } from '../messages';

async function restore(e: TrashEntry) {
  const [f] = await restoreTrashed([e.id]);
  if (f) showToast(f.path === e.path ? t('trash.restored', { name: baseName(f.path) }) : t('trash.restoredAs', { path: f.path }));
}

async function deleteNow(e: TrashEntry) {
  const ok = await askConfirm({ title: t('trash.deleteNowTitle'), message: sentences(t('trash.deleteNowMessage', { name: baseName(e.path) }), t('filer.noUndo')), confirmLabel: t('trash.deleteNow'), danger: true });
  if (ok) await deleteForGood([e.id]);
}

async function empty(n: number) {
  const ok = await askConfirm({ title: t('trash.emptyTitle'), message: sentences(t('trash.emptyMessage', { n: formatNumber(n) }), t('filer.noUndo')), confirmLabel: t('trash.empty'), danger: true });
  if (ok) await emptyTrash();
}

/** A file in the trash as a row: its name and where it was, when it was deleted, its size, and what can be done */
function TrashRow({ e }: { e: TrashEntry }) {
  const name = baseName(e.path);
  const folder = folderOf(e.path);
  return (
    <tr class="border-b border-line hover:bg-glass">
      <td class="py-1.5 pl-1">
        <span class="flex min-w-0 items-center gap-2">
          <Icon name={KIND_ICONS[e.kind]} class="size-4 shrink-0 text-muted" />
          <span class="min-w-0">
            <span class="block truncate text-ink-strong">{name}</span>
            <span class="block truncate text-xs text-muted">{folder ? folder.slice(0, -1) : t('folder.top')}</span>
          </span>
        </span>
      </td>
      <td class="py-1.5 text-xs text-muted tabular-nums">{formatDate(e.at)}</td>
      <td class="hidden py-1.5 text-xs text-muted tabular-nums sm:table-cell">{formatBytes(e.bytes)}</td>
      <td class="py-1 text-right whitespace-nowrap">
        <Button class="text-xs" aria-label={t('trash.restoreName', { name })} onClick={() => void restore(e)}>
          <Icon name="history" class="size-3.5" />
          <span class="hidden sm:inline">{t('trash.restore')}</span>
        </Button>
        <ActionMenu compact label={t('filer.itemActions', { name })} actions={[{ icon: 'trash', label: t('trash.deleteNow'), run: () => void deleteNow(e), danger: true }]} />
      </td>
    </tr>
  );
}

export function Trash() {
  useEffect(() => {
    void refreshTrash();
  }, []);
  const list = trashList.value;
  return (
    <main class="motion-main relative flex min-w-0 flex-1 flex-col">
      <PageHeader>
        <div class="flex min-w-0 flex-1 items-center gap-1.5 px-2.5 text-sm">
          <Icon name={VIEW_ICONS.trash} class="size-4 shrink-0 text-muted" />
          <span class="truncate font-medium text-ink-strong">{viewLabel('trash')}</span>
        </div>
      </PageHeader>
      <SubBar
        start={<span class="px-1 text-xs text-muted tabular-nums">{list === null ? '' : list.length === 1 ? t('filer.countOne') : t('filer.count', { n: formatNumber(list.length) })}</span>}
        end={
          <Button variant="danger" class="py-1! text-xs" disabled={!list?.length} onClick={() => void empty(list?.length ?? 0)}>
            {t('trash.empty')}
          </Button>
        }
      />
      <div class="scroll-thin min-h-0 flex-1 overflow-y-auto px-3 pt-1 pb-3 sm:px-4 sm:pb-4 md:pr-4 md:pl-1">
        {!list ? (
          <Later>
            <EntriesPlaceholder />
          </Later>
        ) : list.length === 0 ? (
          <EmptyState icon="trash" class="mx-auto mt-16 max-w-sm">
            <p>{t('trash.none')}</p>
            <p class="mt-1">{t('trash.note', { days: formatNumber(TRASH_DAYS) })}</p>
          </EmptyState>
        ) : (
          <>
            <p class="px-1 pb-2 text-xs text-muted">{t('trash.note', { days: formatNumber(TRASH_DAYS) })}</p>
            <table class="w-full table-fixed text-sm">
              <thead class="text-left text-xs text-muted">
                <tr class="border-b border-line">
                  <th class="py-2 pl-1 font-medium">{t('trash.colName')}</th>
                  <th class="w-24 py-2 font-medium">{t('trash.colDeleted')}</th>
                  <th class="hidden w-24 py-2 font-medium sm:table-cell">{t('trash.colSize')}</th>
                  <th class="w-16 sm:w-32" />
                </tr>
              </thead>
              <tbody>
                {list.map((e) => (
                  <TrashRow key={e.id} e={e} />
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </main>
  );
}
