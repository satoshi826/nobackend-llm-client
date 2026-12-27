// The Files tab in the sidebar: the file manager's three ways of showing things, by folder (from the top), by type
// (with the trash after the types) and by chat
import { useMemo, useRef, useState } from 'preact/hooks';
import { conversationTitles } from '../../../state/conversations';
import { mainView } from '../../../state/screen/ui';
import { towardIn, type Toward } from '../../../state/screen/motion';
import { Icon, MoreMark, RowHighlight, cx, useBatches, useSelectedBox, type IconName } from '../../../components/ui';
import { conversationsWithItems, foldersIn, inView, type FilerItem } from '../filer/items';
import { useDropTarget } from '../filer/drag';
import type { FolderEntry } from '../../../lib/db/catalog';
import { baseName, isInside } from '../../../lib/paths';
import { filerConversation, filerFolder, filerView, folderList, moveEntries, openFiler, openFolder, trashList, type FilerView } from '../state';
import { useFilerItems, viewLabel, VIEW_ICONS } from '../filer/use-items';
import { formatNumber } from '../../../lib/i18n';
import { t } from '../messages';

/** The types listed, each across every folder ('all' is the top of the folders) */
const VIEWS: FilerView[] = ['text', 'image', 'other', 'document', 'upload'];
const NO_ITEMS: FilerItem[] = [];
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

/** Entries dropped on a folder of the sidebar move there (their keys: 'd:' and a folder's path, 'f:' and a file's id) */
const moveInto = (target: string, keys: string[]) => {
  const of = (kind: string) => keys.flatMap((k) => (k.startsWith(kind) ? [k.slice(kind.length)] : []));
  void moveEntries(of('d:').map((path) => ({ path, name: baseName(path.slice(0, -1)) })), of('f:'), target);
};

/** A folder in the sidebar, with those inside it when opened */
function FolderNode({ f, depth, active, dirs, items, opened, onOpen }: { f: { path: string; name: string; count: number }; depth: number; active: string | null; dirs: FolderEntry[]; items: FilerItem[]; opened: ReadonlyMap<string, boolean>; onOpen(path: string, open: boolean): void }) {
  const inside = useMemo(() => foldersIn(dirs, items, f.path).sort((a, b) => b.updatedAt - a.updatedAt), [dirs, items, f.path]);
  const within = !!active && active !== f.path && isInside(active, f.path);
  const open = opened.get(f.path) ?? within;
  const drop = useDropTarget(f.path, moveInto);
  const current = active === f.path;
  return (
    <>
      <li class={cx('flex items-center rounded-[10px]', drop.over && 'bg-accent-soft ring-1 ring-accent')} style={{ paddingLeft: `${depth * 14}px` }} {...drop.handlers}>
        {inside.length ? (
          <button type="button" class="grid h-8 w-5 shrink-0 place-items-center rounded-md text-faint hover:text-ink" aria-expanded={open} aria-label={t('panel.inside', { name: f.name })} onClick={() => onOpen(f.path, !open)}>
            <Icon name="chevron-right" class={cx('size-3.5 transition-transform', open && 'rotate-90')} />
          </button>
        ) : (
          <span class="w-5 shrink-0" />
        )}
        <button
          type="button"
          aria-current={current ? 'page' : undefined}
          class={cx('flex min-w-0 flex-1 items-center gap-2 py-1.5 pr-2.5 pl-0.5 text-left text-sm', current ? 'text-ink-strong' : 'text-muted hover:text-ink')}
          onClick={(e) => openFolder(f.path, towardIn(e.currentTarget.closest('nav')?.querySelector('[aria-current="page"]'), e.currentTarget, 'y'))}
        >
          <Icon name="folder" class="size-4 shrink-0" />
          <span class="flex-1 truncate">{f.name}</span>
          <span class={cx('text-xs tabular-nums', current ? 'text-ink' : 'text-muted')}>{formatNumber(f.count)}</span>
        </button>
      </li>
      {open && inside.map((x) => <FolderNode key={x.path} f={x} depth={depth + 1} active={active} dirs={dirs} items={items} opened={opened} onOpen={onOpen} />)}
    </>
  );
}

export function FilesPanel() {
  const items = useFilerItems();
  const navRef = useRef<HTMLElement>(null);
  // Folders the user opened or closed; one never touched is open while the open folder is in it
  const [opened, setOpened] = useState<ReadonlyMap<string, boolean>>(new Map());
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
            <FolderNode key={f.path} f={f} depth={0} active={onFiler && !conv && view === 'all' ? folder : null} dirs={dirs} items={items ?? NO_ITEMS} opened={opened} onOpen={(path, open) => setOpened((o) => new Map(o).set(path, open))} />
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
