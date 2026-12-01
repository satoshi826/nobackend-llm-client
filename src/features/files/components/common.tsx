// Small shared pieces of the Files feature UI
import type { ButtonHTMLAttributes, ComponentChildren } from 'preact';
import type { FileRecord } from '../../../lib/db/schema';
import type { FileEntry } from '../../../lib/db/catalog';
import { baseName, extOf, folderOf } from '../../../lib/paths';
import { formatDate as fmtDate, formatTime } from '../../../lib/i18n';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Badge, Button, Icon, IconButton, Spinner, TextField, WebLink, cx, useInPlace, type IconName } from '../../../components/ui';
import { MenuItem, MenuSeparator, Popover } from '../../../components/menu';
import { askConfirm } from '../../../components/ConfirmDialog';
import { deletedHow, deleteFiles, openFolder, renameFile } from '../state';
import { conversationTitles, openConversation } from '../../../state/conversations';
import { t } from '../messages';
import { sentences } from '../../../components/messages';

/** Something a menu offers. note: a short note after its name (what it costs); danger: deleting (last, apart, in red) */
export interface MenuAction {
  icon: IconName;
  label: string;
  run(): void;
  note?: string;
  danger?: boolean;
}

/**
 * The menus of the Files tab: on entries, beside a folder's path, and in a file's or an image's toolbar. Under "…" (or
 * another icon), or under a labelled button when text is given (pressed: what it opened is on screen). open and
 * onOpenChange: when the caller opens it too (an entry's, on a right click); else it keeps its own state. compact: the
 * small button of cards and rows. start: it opens to the right (for menus at the left)
 */
export function ActionMenu({
  actions,
  label = t('file.more'),
  icon = 'more',
  text,
  pressed,
  compact,
  start,
  open: shown,
  onOpenChange,
  class: cls
}: {
  /** The items, or a function that builds them when the menu opens (for menus on many entries) */
  actions: MenuAction[] | (() => MenuAction[]);
  label?: string;
  icon?: IconName;
  text?: string;
  pressed?: boolean;
  compact?: boolean;
  start?: boolean;
  open?: boolean;
  onOpenChange?(open: boolean): void;
  class?: string;
}) {
  const [own, setOwn] = useState(false);
  const open = shown ?? own;
  const set = onOpenChange ?? setOwn;
  const wrap = useRef<HTMLSpanElement>(null);
  if (Array.isArray(actions) && !actions.length) return null;
  const items = open ? (typeof actions === 'function' ? actions() : actions) : [];
  const toggle = (e: MouseEvent) => {
    // On a card or a row, the click opens the menu only
    e.stopPropagation();
    set(!open);
  };
  const firstDanger = items.findIndex((a) => a.danger);
  return (
    <span ref={wrap} class={cls}>
      {text ? (
        <Button class={cx('text-sm', pressed && 'bg-glass-strong')} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
          <Icon name={icon} />
          <span class="hidden sm:inline">{text}</span>
          <Icon name="chevron-down" class={cx('size-3.5 transition-transform', open && 'rotate-180')} />
        </Button>
      ) : (
        <IconButton label={label} aria-haspopup="menu" aria-expanded={open} class={cx(compact && 'size-7! p-1!', open && 'bg-glass-strong')} onClick={toggle}>
          <Icon name={icon} class={compact ? 'size-4' : undefined} />
        </IconButton>
      )}
      {open && (
        <Popover anchor={wrap.current} onClose={() => set(false)} placement={start ? 'bottom-start' : 'bottom-end'} label={text ?? label} class="w-64">
          {items.map((a, i) => (
            <span key={i}>
              {i === firstDanger && i > 0 && <MenuSeparator />}
              <MenuItem
                icon={<Icon name={a.icon} class="mt-0.5 size-4 shrink-0" />}
                class={a.danger ? 'text-danger! hover:bg-danger-soft! focus-visible:bg-danger-soft!' : undefined}
                onSelect={() => {
                  set(false);
                  a.run();
                }}
              >
                {a.label}
                {a.note && <span class="ml-1.5 text-xs text-muted">{a.note}</span>}
              </MenuItem>
            </span>
          ))}
        </Popover>
      )}
    </span>
  );
}

export function formatDate(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  return d.toDateString() === today.toDateString() ? formatTime(ts) : fmtDate(ts, { year: 'numeric', month: 'numeric', day: 'numeric' });
}

/** Short type label from the file's path */
export function typeLabel(f: Pick<FileRecord, 'path'>): string {
  return (extOf(f.path) || 'txt').toUpperCase();
}

/** One folder of a path, as a way back up to it ('' is the top); the Files tab's header and a file's header show paths with these */
export function Crumb({ folder, highlight, children, ...rest }: { folder: string; highlight?: boolean; children: ComponentChildren } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'class' | 'onClick'>) {
  return (
    <button
      type="button"
      class={cx('max-w-[12rem] shrink-0 truncate rounded-md px-1.5 py-0.5 hover:bg-glass-strong hover:text-ink', highlight && 'bg-accent-soft text-ink')}
      onClick={() => openFolder(folder || null)}
      {...rest}
    >
      {children}
    </button>
  );
}

/**
 * The row under the Files tab's header: its left end (start), what it shows in the middle (center; not on narrow
 * screens, where the ends need the room), what can be done on the right (end). The ends keep their room; the middle
 * gives way (its name is cut short)
 */
export function SubBar({ start, center, end }: { start: ComponentChildren; center?: ComponentChildren; end: ComponentChildren }) {
  return (
    <div class="mx-3 grid min-h-11 grid-cols-[minmax(max-content,1fr)_minmax(0,auto)_minmax(max-content,1fr)] items-center gap-3 pt-3 pb-2 sm:mx-4 md:mr-7 md:ml-1">
      <div class="flex items-center gap-1.5">{start}</div>
      {/* Kept as an empty cell on narrow screens, so the right end stays at the right */}
      <div class="flex min-w-0 justify-center">
        <div class="hidden min-w-0 items-center gap-1.5 sm:flex">{center}</div>
      </div>
      <div class="flex flex-wrap items-center justify-end gap-2">{end}</div>
    </div>
  );
}

/**
 * The path of the folder something is in ('' is the top), as the Files tab shows it there: each part leads back to that
 * folder. name: the file's own name, the last part on narrow screens, where the row below (SubBar) has no room for it
 */
export function FolderCrumbs({ folder, name }: { folder: string; name?: string }) {
  const parts = folder.slice(0, -1).split('/').filter(Boolean);
  return (
    <nav class="flex min-w-0 items-center gap-0.5 text-sm text-muted" aria-label={t('folder.path')}>
      <Crumb folder="">{t('folder.top')}</Crumb>
      {/* The folders keep their width (each is a button with its name); the file's name gives way */}
      {parts.map((p, i) => (
        <span key={i} class="flex shrink-0 items-center gap-0.5">
          <Icon name="chevron-right" class="size-3.5 shrink-0 text-faint" />
          <Crumb folder={`${parts.slice(0, i + 1).join('/')}/`}>{p}</Crumb>
        </span>
      ))}
      {name && (
        <span class="flex min-w-0 items-center gap-0.5 sm:hidden">
          <Icon name="chevron-right" class="size-3.5 shrink-0 text-faint" />
          <span class="min-w-0 truncate px-1.5 font-medium text-ink-strong" aria-current="page">
            {name}
          </span>
        </span>
      )}
    </nav>
  );
}

/** The chat something was made in, as a link to it (shown while that chat exists) */
export function SourceChat({ conversationId }: { conversationId?: string }) {
  const title = conversationId ? conversationTitles.value.get(conversationId) : undefined;
  if (!conversationId || title === undefined) return null;
  return (
    <button
      type="button"
      class="flex max-w-[16rem] min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted hover:bg-glass-strong hover:text-ink"
      data-tip={t('file.openSourceTitle', { title })}
      onClick={() => void openConversation(conversationId)}
    >
      <Icon name="chat" class="size-3.5 shrink-0" />
      <span class="truncate">{title}</span>
    </button>
  );
}

export function PathName({ name, from }: { name: string; from?: string | null }) {
  if (from && name.toLowerCase().startsWith(from.toLowerCase())) name = name.slice(from.length);
  const folder = folderOf(name);
  return (
    <>
      {folder && <span class="text-muted">{folder}</span>}
      {baseName(name)}
    </>
  );
}

export function FileIcon({ f, class: cls = 'size-4' }: { f: Pick<FileRecord, 'origin'>; class?: string }) {
  return <Icon name={f.origin.kind === 'made' ? 'sparkle' : 'upload'} class={cls} />;
}

/** A file's name on its page, renamed in place (pressed, it becomes a field), with its type and the chat it was made in */
export function FileName({ f }: { f: FileEntry }) {
  const rename = useInPlace<HTMLButtonElement>();
  const [name, setName] = useState('');
  const { close } = rename;
  useEffect(() => close(), [f.id, close]);
  return (
    <>
      {rename.open ? (
        <form
          class="min-w-0 flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            rename.close(true);
            if (name.trim() && name.trim() !== baseName(f.path)) void renameFile(f.id, folderOf(f.path) + name.trim());
          }}
        >
          <TextField
            compact
            class="w-full"
            value={name}
            autoFocus
            aria-label={t('file.name')}
            onInput={(e) => setName((e.target as HTMLInputElement).value)}
            onBlur={() => rename.close()}
            onKeyDown={(e) => e.key === 'Escape' && rename.close(true)}
          />
        </form>
      ) : (
        <button
          ref={rename.control}
          type="button"
          class="flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 text-left hover:bg-glass-strong"
          data-tip={t('file.rename')}
          onClick={() => {
            setName(baseName(f.path));
            rename.show();
          }}
        >
          <FileIcon f={f} class="size-4 shrink-0 text-muted" />
          <span class="truncate text-sm font-medium text-ink-strong">{baseName(f.path)}</span>
        </button>
      )}
      <Badge>{typeLabel(f)}</Badge>
      <SourceChat conversationId={f.conversationId} />
    </>
  );
}

/** A file's page while what it shows is read */
export function PageSpinner() {
  return (
    <main class="grid flex-1 place-items-center text-sm text-muted">
      <Spinner class="size-5" />
    </main>
  );
}

/** Delete the file of a page, once the user confirms */
export function DeleteFileButton({ f }: { f: FileEntry }) {
  return (
    <IconButton
      variant="remove"
      label={t('file.deleteTitle')}
      onClick={async () => {
        if (await askConfirm({ title: t('file.deleteTitle'), message: sentences(t('file.deleteMessage', { name: f.path }), deletedHow()), confirmLabel: t('delete'), danger: true })) await deleteFiles([f.id]);
      }}
    >
      <Icon name="trash" />
    </IconButton>
  );
}

/** Where a file fetched from the web came from, as a link */
export function WebSource({ f }: { f: FileEntry }) {
  if (f.origin.kind !== 'web') return null;
  return (
    <p class="mx-3 mt-2 flex min-w-0 items-center gap-1.5 text-xs text-muted md:ml-1">
      <Icon name="link" class="size-3.5 shrink-0" />
      {/* The label keeps its width; the address gives way, cut short */}
      <span class="shrink-0">{t('fetch.source')}:</span>
      <WebLink href={f.origin.url} class="truncate underline hover:text-ink">
        {f.origin.url}
      </WebLink>
    </p>
  );
}
