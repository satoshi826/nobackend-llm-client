// The Files tab in the sidebar: the file manager's three ways of showing things, by folder (from the top), by type
// (with the trash after the types) and by chat
import { useMemo, useRef } from 'preact/hooks';
import { conversationTitles } from '../../../state/conversations';
import { mainView } from '../../../state/screen/ui';
import { towardIn, type Toward } from '../../../state/screen/motion';
import { Icon, MoreMark, RowHighlight, cx, useBatches, useSelectedBox, type IconName } from '../../../components/ui';
import { conversationsWithItems, foldersIn, inView } from '../filer/items';
import { filerConversation, filerFolder, filerView, folderList, openFiler, openFolder, trashList, type FilerView } from '../state';
import { useFilerItems, viewLabel, VIEW_ICONS } from '../filer/use-items';
import { formatNumber } from '../../../lib/i18n';
import { t } from '../messages';

/** The types listed, each across every folder ('all' is the top of the folders) */
const VIEWS: FilerView[] = ['text', 'image', 'other', 'document', 'upload'];
/** Folders and chats drawn at once (more as the panel scrolls: a chat that made files makes a folder, so both run to thousands) */
const BATCH = 100;

/**
 * A view in the list. As the settings tabs and the conversation list: its name and icon are muted until hovered and
 * strong while open; its count stays secondary, in ink while open so it keeps its contrast on the highlight
 */
function ViewRow({ active, icon, label, count, onClick }: { active: boolean; icon: IconName; label: string; count: string; onClick(toward: Toward): void }) {
  return (
    <li>
      <button
        type="button"
        aria-current={active ? 'page' : undefined}
        class={cx('flex w-full items-center gap-2 rounded-[10px] px-2.5 py-1.5 text-left text-sm', active ? 'text-ink-strong' : 'text-muted hover:text-ink')}
        // Where it is from the view shown: what it shows comes from there
        onClick={(e) => onClick(towardIn(e.currentTarget.closest('nav')?.querySelector('[aria-current="page"]'), e.currentTarget, 'y'))}
      >
        <Icon name={icon} class="size-4 shrink-0" />
        <span class="flex-1 truncate">{label}</span>
        <span class={cx('text-xs tabular-nums', active ? 'text-ink' : 'text-muted')}>{count}</span>
      </button>
    </li>
  );
}

export function FilesPanel() {
  const items = useFilerItems();
  const navRef = useRef<HTMLElement>(null);
  // The open view's background slides to it (like the conversation list)
  const current = useSelectedBox(navRef, '[aria-current="page"]');
  const onFiler = mainView.value.kind === 'files';
  const view = filerView.value;
  const conv = filerConversation.value;
  const folder = filerFolder.value;
  const titles = conversationTitles.value;
  const dirs = folderList.value;
  const trash = trashList.value;
  // Counted again only when the items, the folders or the titles change, not when a view is chosen
  const { counts, folders, convs } = useMemo(() => {
    const list = items ?? [];
    return {
      counts: new Map(VIEWS.map((v) => [v, list.filter((it) => inView(it, v)).length])),
      // The top folders, empty ones too, most recent first
      folders: foldersIn(dirs, list, '').sort((a, b) => b.updatedAt - a.updatedAt),
      // Only chats that still exist (items of deleted chats stay, without a chat filter)
      convs: conversationsWithItems(list).flatMap((c) => {
        const title = titles.get(c.id);
        return title === undefined ? [] : [{ ...c, title }];
      })
    };
  }, [items, dirs, titles]);
  const batches = useBatches(folders.length + convs.length, BATCH, navRef, []);
  const shownConvs = Math.max(0, batches.limit - folders.length);
  return (
    <nav ref={navRef} class="scroll-thin relative isolate min-h-0 flex-1 space-y-3 overflow-y-auto px-2 pb-2" aria-label={t('panel.nav')}>
      <RowHighlight box={current} class="inset-x-2" />
      <section>
        <h3 class="px-2.5 py-1 text-xs font-medium text-ink">{t('panel.byFolder')}</h3>
        <ul>
          <ViewRow active={onFiler && view === 'all' && !conv && !folder} icon={VIEW_ICONS.all} label={viewLabel('all')} count={items ? formatNumber(items.length) : ''} onClick={(to) => openFolder(null, to)} />
          {folders.slice(0, batches.limit).map((f) => (
            <ViewRow key={f.path} active={onFiler && folder === f.path && !conv && view === 'all'} icon="folder" label={f.name} count={formatNumber(f.count)} onClick={(to) => openFolder(f.path, to)} />
          ))}
        </ul>
      </section>
      <section>
        <h3 class="px-2.5 py-1 text-xs font-medium text-ink">{t('panel.byType')}</h3>
        <ul>
          {VIEWS.map((v) => (
            <ViewRow key={v} active={onFiler && view === v && !conv} icon={VIEW_ICONS[v]} label={viewLabel(v)} count={items ? formatNumber(counts.get(v) ?? 0) : ''} onClick={(to) => openFiler(v, null, null, to)} />
          ))}
          <ViewRow active={onFiler && view === 'trash'} icon={VIEW_ICONS.trash} label={viewLabel('trash')} count={trash ? formatNumber(trash.length) : ''} onClick={(to) => openFiler('trash', null, null, to)} />
        </ul>
      </section>
      {convs.length > 0 && shownConvs > 0 && (
        <section>
          <h3 class="px-2.5 py-1 text-xs font-medium text-ink">{t('panel.byConversation')}</h3>
          <ul>
            {convs.slice(0, shownConvs).map((c) => (
              <ViewRow key={c.id} active={onFiler && conv === c.id && !folder && view === 'all'} icon="chat" label={c.title} count={formatNumber(c.count)} onClick={(to) => openFiler('all', c.id, null, to)} />
            ))}
          </ul>
        </section>
      )}
      <MoreMark batches={batches} />
    </nav>
  );
}
