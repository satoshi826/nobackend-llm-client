// Small shared pieces of the Files feature UI
import type { ButtonHTMLAttributes, ComponentChildren, Ref } from 'preact';
import type { FileRecord } from '../../../lib/db/schema';
import type { FileEntry } from '../../../lib/db/catalog';
import { baseName, extOf, folderOf } from '../../../lib/paths';
import { isBlend } from '../../../lib/sandbox/view-3d-options';
import { formatDate as fmtDate, formatTime } from '../../../lib/i18n';
import { useRef, useState } from 'preact/hooks';
import { Badge, Button, Chevron, Icon, IconButton, TextField, WebLink, cx, useInPlace, type IconName } from '../../../components/ui';
import { MenuItem, MenuSeparator, Popover, type Placement } from '../../../components/menu';
import { askConfirm } from '../../../components/ConfirmDialog';
import { attachExisting, attachTo, deletedHow, deleteFiles, downloadFile, exportGlb, openChat, openFolder, renameFile } from '../state';
import { conversationTitles } from '../../../state/conversations';
import { currentConv, openConversation } from '../../../state/screen/open';
import { mainView } from '../../../state/screen/ui';
import { ConversationPicker } from '../../../components/ConversationPicker';
import { hasUnsaved, leavePreview, usePlace } from '../../../components/preview/unsaved';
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

/** The items of a menu of actions: what deletes last, apart, in red */
export function Actions({ actions, anchor, onClose, placement, label }: { actions: MenuAction[]; anchor: HTMLElement | null; onClose(): void; placement: Placement; label: string }) {
  const firstDanger = actions.findIndex((a) => a.danger);
  return (
    <Popover anchor={anchor} onClose={onClose} placement={placement} label={label} class="w-64">
      {actions.map((a, i) => (
        <span key={i}>
          {i === firstDanger && i > 0 && <MenuSeparator />}
          <MenuItem
            icon={<Icon name={a.icon} class="mt-0.5 size-4 shrink-0" />}
            class={cx('pointer-coarse:py-3', a.danger && 'text-danger! hover:bg-danger-soft! focus-visible:bg-danger-soft!')}
            onSelect={() => {
              onClose();
              a.run();
            }}
          >
            {a.label}
            {a.note && <span class="ml-1.5 text-xs text-muted">{a.note}</span>}
          </MenuItem>
        </span>
      ))}
    </Popover>
  );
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
      {open && <Actions actions={items} anchor={wrap.current} onClose={() => set(false)} placement={start ? 'bottom-start' : 'bottom-end'} label={text ?? label} />}
    </span>
  );
}

/** When something changed, short: the time today, the day this year, else with the year */
export function formatDate(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return formatTime(ts);
  return fmtDate(ts, { month: 'numeric', day: 'numeric', ...(d.getFullYear() !== today.getFullYear() && { year: 'numeric' }) });
}

/** Short type label from the file's path */
export function typeLabel(f: Pick<FileRecord, 'path'>): string {
  return (extOf(f.path) || 'txt').toUpperCase();
}

/** One folder of a path, as a way back up to it ('' is the top), in the Files tab's header and the preview's (onClick: when more happens first) */
export function Crumb({ folder, highlight, children, ...rest }: { folder: string; highlight?: boolean; children: ComponentChildren } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'class'>) {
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
export function SubBar({ start, beforeEnd, end }: { start: ComponentChildren; beforeEnd?: ComponentChildren; end: ComponentChildren }) {
  return (
    <div class="mx-3 flex min-h-11 items-center gap-3 pt-3 pb-2 sm:mx-4 md:mr-4 md:ml-1">
      <div class="flex shrink-0 items-center gap-1.5">{start}</div>
      {/* Takes the room between, so the end stays at the right; what is in it gives way first when the bar is narrow */}
      <div class="flex min-w-0 flex-1 justify-end">{beforeEnd}</div>
      <div class="flex shrink-0 flex-wrap items-center justify-end gap-2">{end}</div>
    </div>
  );
}

/**
 * Where a file in the preview is: the path of its folder ('' is the top), each part leading to that folder in the Files
 * tab (the preview closes first, asking about changes not saved), and the chat it was made in
 */
export function FilePlace({ f }: { f: FileEntry }) {
  const folder = folderOf(f.path);
  const parts = folder.slice(0, -1).split('/').filter(Boolean);
  const crumb = (to: string, name: string) => (
    <Crumb folder={to} onClick={() => void leavePreview().then((left) => left && openFolder(to || null))}>
      {name}
    </Crumb>
  );
  return (
    <>
      <nav class="flex min-w-0 items-center gap-0.5 overflow-hidden text-xs text-muted" aria-label={t('folder.path')}>
        {crumb('', t('folder.top'))}
        {parts.map((p, i) => (
          <span key={i} class="flex shrink-0 items-center gap-0.5">
            <Icon name="chevron-right" class="size-3.5 shrink-0 text-faint" />
            {crumb(`${parts.slice(0, i + 1).join('/')}/`, p)}
          </span>
        ))}
      </nav>
      <SourceChat conversationId={f.conversationId} />
    </>
  );
}

/** The chat something was made in, as a link to it (shown while that chat exists); the preview closes first, as above */
export function SourceChat({ conversationId }: { conversationId?: string }) {
  const title = conversationId ? conversationTitles.value.get(conversationId) : undefined;
  if (!conversationId || title === undefined) return null;
  return (
    <button
      type="button"
      class="flex max-w-[16rem] min-w-0 shrink items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted hover:bg-glass-strong hover:text-ink"
      data-tip={t('file.openSourceTitle', { title })}
      onClick={() => void leavePreview().then((left) => left && openChat(() => openConversation(conversationId)))}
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

/** The field a file's name becomes while it is renamed in place; onClose(true): by a key, so the focus goes back */
function RenameField({ f, onClose }: { f: FileEntry; onClose(focusBack?: boolean): void }) {
  const [name, setName] = useState(baseName(f.path));
  return (
    <form
      class="min-w-0 flex-1"
      onSubmit={(e) => {
        e.preventDefault();
        onClose(true);
        if (name.trim() && name.trim() !== baseName(f.path)) void renameFile(f.id, folderOf(f.path) + name.trim());
      }}
    >
      <TextField
        compact
        class="w-full"
        value={name}
        autoFocus
        aria-label={t('file.name')}
        onInput={(e) => setName(e.currentTarget.value)}
        onBlur={() => onClose()}
        onKeyDown={(e) => e.key === 'Escape' && onClose(true)}
      />
    </form>
  );
}

/** What a file can be written as besides itself: a .blend as the model its view shows */
export const exportActions = (f: FileEntry): MenuAction[] => (isBlend(f.path) ? [{ icon: 'share', label: t('model.exportGlb'), run: () => void exportGlb(f) }] : []);

/**
 * A file's name in the pane, over a view that fills it: pressed, it opens what can be done with the file (more: what its
 * view adds, before deleting), so that nothing but the name takes room over the view
 */
export function FileNameMenu({ f, more }: { f: FileEntry; more?: MenuAction[] }) {
  const rename = useInPlace<HTMLButtonElement>();
  const [open, setOpen] = useState(false);
  const place = usePlace();
  if (rename.open)
    return (
      <div class="w-56 max-w-full px-2">
        <RenameField f={f} onClose={rename.close} />
      </div>
    );
  const actions: MenuAction[] = [
    { icon: 'edit', label: t('file.rename'), run: rename.show },
    { icon: 'paperclip', label: t('useInMessage'), run: () => void attachExisting([f], currentConv.peek()) },
    { icon: 'download', label: t('download'), run: () => void downloadFile(f) },
    ...exportActions(f),
    { icon: 'folder', label: t('file.openFolder'), run: () => openFolder(folderOf(f.path) || null) },
    ...(more ?? []),
    { icon: 'trash', label: t('delete'), run: () => void askDelete(f, hasUnsaved(place)), danger: true }
  ];
  return (
    <>
      <button
        ref={rename.control}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        class="flex h-11 min-w-0 items-center gap-1.5 rounded-full px-4 text-sm font-medium text-ink-strong hover:bg-glass-strong"
        onClick={() => setOpen(!open)}
      >
        <span class="truncate">{baseName(f.path)}</span>
        <Chevron open={open} />
      </button>
      {open && <Actions actions={actions} anchor={rename.control.current} onClose={() => setOpen(false)} placement="bottom-start" label={baseName(f.path)} />}
    </>
  );
}

/** A file's name in the preview, renamed in place (pressed, it becomes a field), with its type */
export function FileName({ f }: { f: FileEntry }) {
  const rename = useInPlace<HTMLButtonElement>();
  return (
    <>
      {rename.open ? (
        <RenameField f={f} onClose={rename.close} />
      ) : (
        <button
          ref={rename.control}
          type="button"
          class="flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 text-left hover:bg-glass-strong"
          data-tip={t('file.rename')}
          onClick={rename.show}
        >
          <FileIcon f={f} class="size-4 shrink-0 text-muted" />
          <span class="truncate text-sm font-medium text-ink-strong">{baseName(f.path)}</span>
        </button>
      )}
      {/* On a phone the name needs the room (its extension says the type) */}
      <span class="hidden sm:contents">
        <Badge>{typeLabel(f)}</Badge>
      </span>
    </>
  );
}

/**
 * Attach files of the Files tab to a conversation's next message. Over a chat (the preview opened from one), to that
 * conversation, which shows again; elsewhere the user chooses which, and it opens with them
 */
export function UseInChat({ files }: { files: readonly FileEntry[] }) {
  const [choosing, setChoosing] = useState(false);
  const attach = () => {
    // A conversation is on screen behind: the files go to the one the user sees
    if (mainView.peek().kind === 'chat') void leavePreview().then((left) => left && void attachExisting(files, currentConv.peek()));
    else setChoosing(true);
  };
  return (
    <>
      <Button class="text-sm" aria-label={t('useInChat')} title={t('useInChatTitle')} onClick={attach}>
        <Icon name="paperclip" />
        <span class="hidden sm:inline">{t('useInChat')}</span>
      </Button>
      {choosing && <ConversationPicker title={t('attachTo')} onPick={(to) => void attachTo(files, to)} onClose={() => setChoosing(false)} />}
    </>
  );
}

/**
 * Delete the file in the preview, once the user confirms (it leaves the preview, which shows the next item); the question
 * says when changes not saved go with it
 */
async function askDelete(f: FileEntry, unsaved: boolean) {
  const message = sentences(t('file.deleteMessage', { name: f.path }), deletedHow([f.id]), unsaved && t('file.deleteUnsaved'));
  if (await askConfirm({ title: t('file.deleteTitle'), message, confirmLabel: t('delete'), danger: true })) await deleteFiles([f.id]);
}

export function DeleteFileButton({ f }: { f: FileEntry }) {
  const place = usePlace();
  return (
    <IconButton variant="remove" label={t('file.deleteTitle')} onClick={() => void askDelete(f, hasUnsaved(place))}>
      <Icon name="trash" />
    </IconButton>
  );
}

/** Where a file fetched from the web came from, as a link */
export function WebSource({ f }: { f: FileEntry }) {
  if (f.origin.kind !== 'web') return null;
  return (
    <p class="mx-3 mt-1 flex min-w-0 items-center gap-1.5 text-xs text-muted sm:mx-4">
      <Icon name="link" class="size-3.5 shrink-0" />
      {/* The label keeps its width; the address gives way, cut short */}
      <span class="shrink-0">{t('fetch.source')}:</span>
      <WebLink href={f.origin.url} class="truncate underline hover:text-ink">
        {f.origin.url}
      </WebLink>
    </p>
  );
}

/**
 * The row over a file's body in the preview: how it is shown, when it can be shown more than one way (at the left, in
 * the same place for each way), and the tools of the way it is shown (at the right, put in `tools` by what shows it)
 */
export function BodyStrip({ children, tools }: { children?: ComponentChildren; tools?: Ref<HTMLDivElement> }) {
  return (
    <div class="flex min-h-11 shrink-0 items-center gap-2 px-2 py-1 sm:px-3">
      {children}
      <div ref={tools} class="ml-auto flex min-w-0 items-center justify-end gap-0.5" />
    </div>
  );
}
