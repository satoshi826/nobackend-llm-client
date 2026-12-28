// The file manager's entries: folders as tiles or rows, files as cards or rows. Each is drawn again only
// when it or its check changes; what they do goes through one EntryApi that stays the same for the screen's life.
import type { ComponentChildren } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { memo } from 'preact/compat';
import { MediaImage } from '../../../components/media/Thumb';
import { Checkbox, Icon, cx, type IconName } from '../../../components/ui';
import { formatBytes, formatNumber } from '../../../lib/i18n';
import { hasPageThumb } from '../../../lib/db/files';
import { previewText, type FilerItem, type FolderItem } from './items';
import { filerFolder, type FilerPrefs } from '../state';
import { ActionMenu, Actions, formatDate, PathName, type MenuAction } from '../components/common';
import { SortHead } from './SortMenu';
import { convTitle, KIND_ICONS, VIEW_ICONS } from './use-items';
import { carry, DRAG_TYPE, useDropTarget } from './drag';
import { t } from '../messages';

export const folderKey = (f: FolderItem) => `d:${f.path}`;
const kindIcon = (it: FilerItem): IconName => (it.kind === 'text' ? VIEW_ICONS[it.source] : KIND_ICONS[it.kind]);

/**
 * What the file manager can do with entries. One object for the screen's life (its methods reach the latest state),
 * so entries that did not change are not drawn again
 */
export interface EntryApi {
  /** The menu of an entry (built when it opens) */
  actions(key: string): MenuAction[];
  /** Move the entries with these keys into a folder ('' is the top) */
  dropInto(folder: string, keys: string[]): void;
  /** The keys a drag of this entry carries: every selected one when it is selected, else itself */
  dragKeys(key: string): string[];
  /** Pick or unpick an entry (range: up from the last one picked, as with Shift-click) */
  toggle(key: string, range: boolean): void;
  /** Open an entry: a folder, a file, an image */
  open(key: string): void;
  /** Whether this entry is picked */
  picked(key: string): boolean;
  /** Whether entries are being picked (a click picks then) */
  selecting(): boolean;
}

/**
 * Long press on touch screens starts selecting (there is no hover there to show the checks). consume() tells the
 * click that ends a long press not to open the item as well. Only the finger that presses ends the press: a mouse
 * resting on the entry sends events of its own whenever something moves under it.
 */
function useLongPress(onLong: (el: HTMLElement, down: PointerEvent) => void) {
  const timer = useRef(0);
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  const fired = useRef(false);
  const cancel = () => {
    clearTimeout(timer.current);
    start.current = null;
  };
  const end = (e: PointerEvent) => {
    if (e.pointerId === start.current?.id) cancel();
  };
  return {
    handlers: {
      onPointerDown: (e: PointerEvent) => {
        fired.current = false;
        const touch = e.pointerType === 'touch';
        // The browser's own drag is the mouse's: a finger carries entries itself (drag.ts)
        const el = e.currentTarget;
        if (!(el instanceof HTMLElement)) return;
        el.draggable = !touch;
        if (!touch) return;
        cancel();
        start.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
        timer.current = window.setTimeout(() => {
          fired.current = true;
          start.current = null;
          navigator.vibrate?.(10);
          onLong(el, e);
        }, 450);
      },
      onPointerMove: (e: PointerEvent) => {
        if (start.current && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 10) end(e);
      },
      onPointerUp: end,
      onPointerCancel: end,
      onPointerLeave: end
    },
    /** A long press already happened: the browser's own menu stays shut */
    pressed: () => fired.current || !!start.current,
    consume: () => {
      const f = fired.current;
      fired.current = false;
      return f;
    }
  };
}

/**
 * What every entry does: a long press, a Ctrl / Cmd / Shift-click or any click while selecting picks it, another
 * click opens it, it can be dragged onto a folder, and a right click opens its menu (the browser's own otherwise)
 */
function useEntry(key: string, api: EntryApi) {
  const press = useLongPress((el, down) => {
    if (!api.picked(key)) api.toggle(key, false);
    carry(el, down, () => api.dragKeys(key), api.dropInto);
  });
  const [menu, setMenu] = useState(false);
  return {
    menu,
    setMenu,
    click: (e: MouseEvent) => {
      if (press.consume()) return;
      if (api.selecting() || e.ctrlKey || e.metaKey || e.shiftKey) {
        e.preventDefault();
        api.toggle(key, e.shiftKey);
      } else api.open(key);
    },
    pick: (e: MouseEvent) => api.toggle(key, e.shiftKey),
    actions: () => api.actions(key),
    handlers: {
      ...press.handlers,
      draggable: true,
      onDragStart: (e: DragEvent) => {
        e.dataTransfer?.setData(DRAG_TYPE, JSON.stringify(api.dragKeys(key)));
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
      },
      onContextMenu: (e: MouseEvent) => {
        e.preventDefault();
        if (!press.pressed()) setMenu(true);
      }
    }
  };
}

/**
 * An entry's "…" menu, named after the entry: always there on a card (`always`, at its left), else shown under the
 * pointer, while open, and always on touch screens. A function, not a component, so an entry mounts and draws nothing
 * more for it
 */
function entryMenu(entry: ReturnType<typeof useEntry>, name: string, cls?: string, always?: boolean) {
  return (
    <ActionMenu
      compact
      label={t('filer.itemActions', { name })}
      actions={entry.actions}
      open={entry.menu}
      onOpenChange={entry.setMenu}
      start={always}
      class={cx(cls, !always && !entry.menu && 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100')}
    />
  );
}

/** A tile's or card's check: under the pointer, or while selecting (on touch screens a long press starts it) */
const hoverCheck = (picked: boolean) => !picked && 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:hidden [.selecting_&]:inline-flex! [.selecting_&]:opacity-100!';

/** A folder among the entries: a compact tile above the cards, to open, select, drag or drop onto */
export const FolderTile = memo(function FolderTile({ f, picked, api }: { f: FolderItem; picked: boolean; api: EntryApi }) {
  const entry = useEntry(folderKey(f), api);
  const drop = useDropTarget(f.path, api.dropInto);
  return (
    <div
      data-entry={folderKey(f)}
      data-reflow
      class={cx(
        'lift group relative flex items-center gap-2 rounded-xl border bg-glass py-1.5 pr-1 pl-2.5 select-none [-webkit-touch-callout:none]',
        picked ? 'border-accent ring-2 ring-accent/40' : drop.over ? 'border-accent bg-accent-soft' : 'border-line hover:border-line-strong'
      )}
      {...entry.handlers}
      {...drop.handlers}
    >
      <Checkbox
        round
        checked={picked}
        label={t('filer.select', { name: f.name })}
        onChange={(_, e) => entry.pick(e)}
        // In place of the folder's icon, inside the tile (the scroll area would clip it outside)
        class={cx('absolute top-1/2 left-2.5 z-10 -translate-y-1/2', hoverCheck(picked))}
      />
      <button type="button" class="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={entry.click}>
        <Icon
          name="folder"
          class={cx('size-5 shrink-0 text-muted', picked ? 'opacity-0' : '[@media(hover:hover)]:group-focus-within:opacity-0 [@media(hover:hover)]:group-hover:opacity-0 [.selecting_&]:opacity-0')}
        />
        <span class="min-w-0">
          <span class="block truncate text-sm text-ink-strong">{f.name}</span>
          {/* The date goes to a second line where both do not fit */}
          <span class="flex flex-wrap gap-x-2 text-xs text-muted tabular-nums">
            <span>{f.count ? t('folder.count', { n: formatNumber(f.count) }) : t('folder.isEmpty')}</span>
            {!!f.count && <span>{formatDate(f.updatedAt)}</span>}
          </span>
        </span>
      </button>
      {entryMenu(entry, f.name)}
    </div>
  );
});

/** The files a card shows a picture of their view of, once one is taken: pages, and 3D models */
const PICTURED = new Set(['html', 'htm', 'glb', 'gltf', 'blend']);

/** An entry as a card; drawn again only when it or its check changes */
export const Card = memo(function Card({ it, picked, api }: { it: FilerItem; picked: boolean; api: EntryApi }) {
  const entry = useEntry(it.key, api);
  // An HTML page or a 3D model shows a picture of its view once it has one of its current version (taken as it is
  // shown), else its code or its kind
  const page = PICTURED.has(it.ext) && hasPageThumb(it.file);
  return (
    <div
      data-entry={it.key}
      data-reflow
      class={cx(
        'lift group relative flex flex-col overflow-hidden rounded-[18px] border bg-glass select-none [-webkit-touch-callout:none]',
        // A text's beginning takes a while to lay out: off screen it is skipped until it comes near (a picture is not:
        // skipping it costs more as it scrolls in)
        it.file.kind === 'text' && !page && '[content-visibility:auto] [contain-intrinsic-block-size:auto_200px]',
        picked ? 'border-accent ring-2 ring-accent/40' : 'border-line hover:border-line-strong'
      )}
      {...entry.handlers}
    >
      <Checkbox round checked={picked} label={t('filer.select', { name: it.name })} onChange={(_, e) => entry.pick(e)} class={cx('absolute top-2 left-2 z-10', hoverCheck(picked))} />
      {/* The picture or the text's beginning opens it too, under the pointer or a finger; for the keyboard and screen
          readers the name below is the card's one control */}
      <div aria-hidden="true" class={cx('relative aspect-[4/3] w-full cursor-pointer overflow-hidden', it.file.kind === 'text' && !page ? 'bg-sunken px-3 pt-3' : 'bg-glass-strong')} onClick={entry.click}>
        {page ? (
          <MediaImage fileId={it.id} alt="" version={it.file.current.at} top={it.ext === 'html' || it.ext === 'htm'} />
        ) : it.file.kind === 'text' ? (
          <pre
            class={cx(
              'h-full overflow-hidden text-[11px] leading-snug whitespace-pre-wrap text-muted [overflow-wrap:anywhere] [mask-image:linear-gradient(to_bottom,black_55%,transparent)]',
              it.ext === 'md' || it.ext === 'txt' ? 'font-sans' : 'font-mono'
            )}
          >
            {previewText(it.file.preview, it.ext)}
          </pre>
        ) : it.kind === 'image' || it.kind === 'video' ? (
          <MediaImage fileId={it.id} alt="" version={it.file.current.at} video={it.kind === 'video'} />
        ) : (
          // Nothing to show of it: its kind
          <span class="grid h-full place-items-center text-muted">
            <Icon name={KIND_ICONS[it.kind]} class="size-10" />
          </span>
        )}
        {/* Its kind, or where a text came from, with its extension */}
        <span class="absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-md bg-black/70 px-1.5 py-0.5 text-[11px] font-semibold tracking-wide text-white uppercase">
          <Icon name={kindIcon(it)} class="size-3 shrink-0" />
          {it.ext}
        </span>
      </div>
      <div class="relative flex min-w-0 flex-1">
        <button type="button" class="flex min-w-0 flex-1 flex-col gap-2.5 px-3 pt-2.5 pb-3 text-left" onClick={entry.click}>
          <span class="line-clamp-2 text-sm leading-snug text-ink-strong [overflow-wrap:anywhere]">
            <PathName name={it.name} from={filerFolder.value} />
          </span>
          <span class="mt-auto block truncate pl-6 text-right text-xs text-muted tabular-nums">
            {formatBytes(it.size)} · {formatDate(it.updatedAt)}
          </span>
        </button>
        {entryMenu(entry, it.name, 'absolute bottom-1.5 left-1.5 [&>button]:text-faint [&>button:hover]:text-ink', true)}
      </div>
    </div>
  );
});

/** What can be added to the open folder, at the end of its entries: as a card, or as a row under the list */
export function AddButton({ add, card }: { add: MenuAction[]; card?: boolean }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={button}
        type="button"
        class={cx(
          'hover:bg-glass hover:text-ink',
          card ? 'grid min-h-48 place-items-center rounded-[18px] border border-dashed border-line text-faint hover:border-line-strong' : 'flex w-full items-center gap-2 rounded-lg py-2.5 pl-9 text-left text-sm text-muted'
        )}
        aria-label={t('folder.addHere')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="plus" class={card ? 'size-6' : 'size-4'} />
        {!card && t('folder.addHere')}
      </button>
      {open && <Actions actions={add} anchor={button.current} onClose={() => setOpen(false)} placement="bottom-start" label={t('folder.addHere')} />}
    </>
  );
}

/** A row of the list: a folder or an item, with its check, its name, its details and its menu */
function ListRow({
  rowKey,
  label,
  name,
  icon,
  details,
  picked,
  api,
  dropFolder
}: {
  rowKey: string;
  /** Its name as text, for the check's label */
  label: string;
  name: ComponentChildren;
  icon: IconName;
  details: [string, string, string, string];
  picked: boolean;
  api: EntryApi;
  /** A folder's path: entries can be dropped on its row */
  dropFolder?: string;
}) {
  const entry = useEntry(rowKey, api);
  const drop = useDropTarget(dropFolder ?? '', api.dropInto);
  return (
    <tr
      data-entry={rowKey}
      class={cx('group border-b border-line select-none [-webkit-touch-callout:none]', picked ? 'bg-accent-soft' : dropFolder !== undefined && drop.over ? 'bg-accent-soft' : 'hover:bg-glass')}
      {...entry.handlers}
      {...(dropFolder !== undefined ? drop.handlers : {})}
    >
      <td class="py-1.5 pl-1">
        <Checkbox checked={picked} label={t('filer.select', { name: label })} onChange={(_, e) => entry.pick(e)} />
      </td>
      <td class="py-1.5 pr-2">
        <button type="button" class="flex w-full min-w-0 items-center gap-2 rounded-md text-left hover:text-ink-strong" onClick={entry.click}>
          <Icon name={icon} class="size-4 shrink-0 text-muted" />
          <span class="truncate">{name}</span>
        </button>
      </td>
      <td class="hidden py-1.5 text-xs text-muted uppercase sm:table-cell">{details[0]}</td>
      <td class="hidden py-1.5 text-xs text-muted tabular-nums sm:table-cell">{details[1]}</td>
      <td class="py-1.5 text-xs text-muted tabular-nums">{details[2]}</td>
      <td class="hidden truncate py-1.5 text-xs text-muted lg:table-cell">{details[3]}</td>
      <td class="w-9 py-1 text-right">
        {entryMenu(entry, label)}
      </td>
    </tr>
  );
}

export function ListView({
  folders,
  items,
  prefs,
  picked,
  all,
  onAll,
  api
}: {
  folders: FolderItem[];
  items: FilerItem[];
  prefs: FilerPrefs;
  picked: Set<string>;
  all: boolean;
  onAll(): void;
  api: EntryApi;
}) {
  return (
    <table class="w-full table-fixed text-sm">
      <thead class="text-left text-xs text-muted">
        <tr class="border-b border-line">
          <th class="w-8 py-2 pl-1">
            <Checkbox checked={all} label={t('filer.selectAll')} onChange={onAll} />
          </th>
          <SortHead k="name" prefs={prefs} />
          <SortHead k="type" prefs={prefs} class="hidden w-20 sm:table-cell" />
          <SortHead k="size" prefs={prefs} class="hidden w-24 sm:table-cell" />
          <SortHead k="updated" prefs={prefs} class="w-24" />
          <th class="hidden w-48 py-2 font-medium lg:table-cell">{t('filer.colConversation')}</th>
          <th class="w-9" />
        </tr>
      </thead>
      <tbody>
        {folders.map((f) => (
          <FolderRow key={f.path} f={f} picked={picked.has(folderKey(f))} api={api} />
        ))}
        {items.map((it) => (
          <ItemRow key={it.key} it={it} picked={picked.has(it.key)} api={api} />
        ))}
      </tbody>
    </table>
  );
}

/** A folder as a row; drawn again only when it or its check changes */
const FolderRow = memo(function FolderRow({ f, picked, api }: { f: FolderItem; picked: boolean; api: EntryApi }) {
  return (
    <ListRow
      rowKey={folderKey(f)}
      label={f.name}
      name={f.name}
      icon="folder"
      details={[t('folder.type'), f.count ? t('folder.count', { n: formatNumber(f.count) }) : t('folder.isEmpty'), f.count ? formatDate(f.updatedAt) : '', '']}
      picked={picked}
      api={api}
      dropFolder={f.path}
    />
  );
});

/** A file or an image as a row; drawn again only when it or its check changes */
const ItemRow = memo(function ItemRow({ it, picked, api }: { it: FilerItem; picked: boolean; api: EntryApi }) {
  return (
    <ListRow
      rowKey={it.key}
      label={it.name}
      name={<PathName name={it.name} from={filerFolder.value} />}
      icon={kindIcon(it)}
      details={[it.ext, formatBytes(it.size), formatDate(it.updatedAt), convTitle(it.conversationId) ?? '']}
      picked={picked}
      api={api}
    />
  );
});
