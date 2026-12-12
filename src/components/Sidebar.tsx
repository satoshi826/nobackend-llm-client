// Sidebar: tabs (conversations + tabs registered by features), notices, settings
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { flushSync, memo } from 'preact/compat';
import { signal, useComputed } from '@preact/signals';
import type { RefObject } from 'preact';
import { holdInert, useDialog } from './dialog';
import { canMove, layer, reflow, swap, towardIn } from '../state/motion';
import type { Conversation } from '../lib/db/schema';
import { conversations, countMadeIn, currentId, openConversation, removeConversation, showChat, startNewChat, updateConversation } from '../state/conversations';
import { matches, useConversationSearch } from './conversation-search';
import { runs, stopGeneration } from '../state/runs';
import { clearLeftoverLocalKeys, leftoverLocalKeys } from '../state/keys';
import { dataLock, lockNow } from '../state/lock';
import { newerBuild } from '../state/version';
import { composerFocus, DRAWER_WIDTHS, mainView, openSettings, showToast, sidebarOpen, sidebarTab } from '../state/ui';
import { atList } from '../state/router';
import { DEFAULT_SETTINGS, SIDEBAR_WIDTH, saveSettings, settings } from '../state/settings';
import { touchDevice } from './device';
import { warnDataAtRisk } from '../state/keep-data';
import { Button, CautionDot, EmptyState, Icon, IconButton, MoreMark, RowHighlight, SearchField, Segmented, TextField, cx, useBatches, useInPlace, useMediaQuery, useSelectedBox } from './ui';
import { askConfirm, askConfirmWithCheck } from './ConfirmDialog';
import { sidebarTabs, textOf } from './extensions';
import { t } from './messages';
import { formatDate, formatNumber } from '../lib/i18n';

/** The label of the group a conversation last changed at `ts` goes in, counted from today (made once per listing) */
function grouper(): (ts: number) => string {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const months = new Map<number, string>();
  return (ts) => {
    if (ts >= start) return t('side.today');
    if (ts >= start - 86400_000) return t('side.yesterday');
    if (ts >= start - 7 * 86400_000) return t('side.last7');
    if (ts >= start - 30 * 86400_000) return t('side.last30');
    const d = new Date(ts);
    const k = d.getFullYear() * 12 + d.getMonth();
    let label = months.get(k);
    if (label === undefined) months.set(k, (label = formatDate(d, { year: 'numeric', month: 'long' })));
    return label;
  };
}

/** Rows drawn first in the conversation list (about a tall screen of them), and added each time its end comes near */
const FIRST = 60;
const BATCH = 100;

/** A row's text: as the settings tabs, muted until hovered, strong while selected */
const rowText = (active: boolean) => (active ? 'text-ink-strong' : 'text-muted group-hover:text-ink');

/**
 * The conversation whose row was pressed (null: the new chat's), shown as chosen in the list until it opens: undefined
 * when none is waiting
 */
const pressedRow = signal<string | null | undefined>(undefined);

/**
 * Another conversation (`id`; null: the new chat) chosen in the list: its row shows as chosen at the press, and what
 * it opens takes the open one's place, coming from where its row is (docs/design-system.md §3.5 `swap`)
 */
function choose(e: MouseEvent, id: string | null, update: () => unknown) {
  const row = e.currentTarget instanceof Element ? e.currentTarget : null;
  const open = row?.closest('nav')?.querySelector('[aria-current="true"]');
  if (!row || row === open) return void update();
  swap(
    towardIn(open, row, 'y'),
    mainView.peek().kind === 'chat' ? 'chat' : 'main',
    () => {
      pressedRow.value = undefined;
      return update();
    },
    () => flushSync(() => (pressedRow.value = id))
  );
}

/** A pin taken or given: the row moves to its place in the list (`reflow`) */
const pin = (e: MouseEvent, c: Conversation) => reflow(e.currentTarget instanceof Element ? e.currentTarget : null, () => updateConversation({ pinned: c.pinned ? 0 : 1 }, c.id));

/** A new chat; a draft already shown is kept (what was chosen for it, a temporary chat) and the keyboard goes to its input box */
function newChat() {
  if (currentId.value !== null) return startNewChat(false);
  showChat();
  sidebarOpen.value = false;
  // On touch devices, as with a new chat, the keyboard would come up over the screen
  if (!touchDevice) composerFocus.value++;
}

/**
 * A conversation in the list; drawn again only when it, its being open, or its being answered changes. noHover: a
 * screen without hover (touch), where the row's own buttons always show
 */
const Row = memo(function Row({ c, active, snippet, noHover }: { c: Conversation; active: boolean; snippet?: string; noHover: boolean }) {
  // Renamed in place of the row; the keyboard comes back to the row's button
  const rename = useInPlace<HTMLButtonElement>();
  // The row's own buttons show only while it is hovered or holds the focus (or on a touch screen): they are made the
  // first time one of those happens, so a list of rows does not make them all as it is drawn
  const [made, setMade] = useState(false);
  const make = made ? undefined : () => setMade(true);
  const [title, setTitle] = useState(c.title);
  // Whether this one is being answered (not the whole set: another conversation's answer does not draw this row)
  const live = useComputed(() => runs.value.has(c.id)).value;
  if (rename.open) {
    return (
      <form
        class="px-2 py-1"
        onSubmit={(e) => {
          e.preventDefault();
          rename.close(true);
          if (title.trim()) void updateConversation({ title: title.trim() }, c.id);
        }}
      >
        <TextField compact
          class="w-full"
          value={title}
          autoFocus
          aria-label={t('side.renameLabel')}
          onInput={(e) => setTitle(e.currentTarget.value)}
          onBlur={() => rename.close()}
          onKeyDown={(e) => e.key === 'Escape' && rename.close(true)}
        />
      </form>
    );
  }
  return (
    <div data-reflow class="group flex items-center" onPointerEnter={make} onFocusIn={make}>
      <button ref={rename.control} type="button" class={cx('flex min-w-0 flex-1 items-center gap-1.5 px-2.5 py-2 text-left text-sm', rowText(active))} onClick={(e) => choose(e, c.id, () => openConversation(c.id))} aria-current={active}>
        {c.temporary && <Icon name="ghost" class="size-3.5 shrink-0 text-accent-text" />}
        {c.pinned ? <Icon name="pin" class="size-3.5 shrink-0 text-faint" /> : null}
        <span class="min-w-0">
          <span class="block truncate">{c.title}</span>
          {snippet && <span class={cx('block truncate text-xs', active ? 'text-ink' : 'text-muted')}>{snippet}</span>}
        </span>
        {live && <span class="ml-auto size-1.5 shrink-0 motion-safe:animate-pulse rounded-full bg-accent" aria-label={t('side.generating')} />}
      </button>
      {/* Always shown on touch devices (no hover) */}
      {(made || noHover) && (
        <div class="hidden shrink-0 items-center pr-1 group-focus-within:flex group-hover:flex [@media(hover:none)]:flex">
          <IconButton label={c.pinned ? t('side.unpin') : t('side.pin')} onClick={(e) => pin(e, c)} class="px-1.5! text-muted! hover:text-ink!">
            <Icon name="pin" class="size-3.5" />
          </IconButton>
          <IconButton
            label={t('side.rename')}
            onClick={() => {
              setTitle(c.title);
              rename.show();
            }}
            class="px-1.5! text-muted! hover:text-ink!"
          >
            <Icon name="edit" class="size-3.5" />
          </IconButton>
          <IconButton
            label={t('side.delete')}
            variant="remove"
            class="px-1.5! text-muted! hover:text-danger!"
            onClick={async (e) => {
              const button = e.currentTarget;
              // Its images and files outlive it unless the user ticks the box
              const n = await countMadeIn(c.id);
              const a = await askConfirmWithCheck({
                title: t('side.deleteTitle'),
                message: t('side.deleteMessage', { title: c.title }),
                confirmLabel: t('side.delete'),
                danger: true,
                check: n ? { label: t('side.deleteItems', { n: formatNumber(n) }), desc: t('side.deleteItemsDesc') } : undefined
              });
              // Its row leaves the list as the rest move up (`reflow`)
              if (a) reflow(button, () => void removeConversation(c.id, { beforeRemove: stopGeneration, withItems: a.checked }));
            }}
          >
            <Icon name="trash" class="size-3.5" />
          </IconButton>
        </div>
      )}
    </div>
  );
});

/** Things that need the user's attention (shown together in one place) */
function Notices() {
  const items = [];
  if (leftoverLocalKeys.value)
    items.push(
      <div key="leftover" role="alert" class="rounded-lg bg-warn-soft px-3 py-2 text-xs text-warn">
        <div class="font-semibold">{t('side.leftoverTitle')}</div>
        {t('side.leftoverText')}
        <button
          type="button"
          class="ml-1 underline"
          onClick={() =>
            void askConfirm({ title: t('side.leftoverConfirmTitle'), message: t('side.leftoverConfirmMessage'), confirmLabel: t('side.delete'), danger: true }).then(
              (ok) => {
                if (ok) void clearLeftoverLocalKeys().then(() => showToast(t('side.leftoverDeleted')));
              }
            )
          }
        >
          {t('side.delete')}
        </button>
      </div>
    );
  if (newerBuild.value)
    items.push(
      <div key="update" role="status" class="rounded-lg bg-glass-strong px-3 py-2 text-xs text-ink">
        <div class="font-semibold text-ink-strong">{t('side.updateTitle')}</div>
        {t('side.updateText')}
        <button type="button" class="ml-1 underline" onClick={() => location.reload()}>
          {t('side.updateReload')}
        </button>
      </div>
    );
  return items.length ? <div class="flex flex-col gap-2 px-2 pb-2">{items}</div> : null;
}


/**
 * The conversations tab: search, and the list (a new chat first, then the conversations grouped by when each last
 * changed). Kept apart from the sidebar's frame, so opening or closing the sidebar does not draw the list again
 */
function Chats() {
  const navRef = useRef<HTMLElement>(null);
  // The open conversation's background (the new chat's while the draft is shown) slides to it, as the settings tabs' does
  const current = useSelectedBox(navRef, '[aria-current="true"]');
  const [q, setQ] = useState('');
  const search = useConversationSearch(q);
  const ql = search.query;
  const pressed = pressedRow.value;
  const openId = pressed === undefined ? currentId.value : pressed;
  const all = conversations.value;
  // Pinned first, then the groups by date, as one list of headings and rows (so it can be drawn in batches)
  const lines = useMemo(() => {
    const list = all.filter((c) => matches(search, c));
    const out: ({ heading: string } | Conversation)[] = [];
    const pinned = list.filter((c) => c.pinned);
    if (pinned.length) out.push({ heading: t('side.pinned') }, ...pinned);
    const groupOf = grouper();
    let last = '';
    for (const c of list) {
      if (c.pinned) continue;
      const g = groupOf(c.updatedAt);
      if (g !== last) out.push({ heading: (last = g) });
      out.push(c);
    }
    return out;
  }, [all, search]);
  const batches = useBatches(lines.length, BATCH, navRef, [ql], FIRST);
  const noHover = useMediaQuery('(hover: none)');
  return (
    <>
      <div class={cx('px-2 pb-2', !sidebarTabs.length && 'pt-2')}>
        <SearchField placeholder={t('side.searchPlaceholder')} label={t('side.searchLabel')} value={q} onInput={setQ} />
      </div>
      <nav ref={navRef} data-reflow-frame class="scroll-thin relative isolate flex-1 overflow-y-auto px-2 pb-2">
        <RowHighlight box={current} class="inset-x-2" />
        {/* Not filtered by the search */}
        <button type="button" class={cx('group flex w-full items-center gap-1.5 px-2.5 py-2 text-left text-sm', rowText(openId === null))} onClick={(e) => choose(e, null, newChat)} aria-current={openId === null}>
          <Icon name="plus" class="size-3.5 shrink-0" />
          {t('side.newChat')}
        </button>
        {lines.slice(0, batches.limit).map((x) =>
          'heading' in x ? (
            <h3 key={`h:${x.heading}`} data-reflow class="mt-3 px-2.5 py-1 text-xs font-medium text-ink">
              {x.heading}
            </h3>
          ) : (
            <Row key={x.id} c={x} active={x.id === openId} snippet={ql ? search.hits.get(x.id)?.snippet : undefined} noHover={noHover} />
          )
        )}
        <MoreMark batches={batches} />
        {lines.length === 0 && <EmptyState icon={q ? 'search' : 'chat'}>{q ? t('side.notFound') : t('side.empty')}</EmptyState>}
      </nav>
    </>
  );
}

/**
 * The sidebar's right edge on wide screens: dragged (or moved with the arrow keys) it sets the width, saved when let
 * go; a double click puts the default back
 */
function WidthHandle({ width, onWidth }: { width: number; onWidth(w: number): void }) {
  const fit = (w: number) => Math.round(Math.max(SIDEBAR_WIDTH.min, Math.min(SIDEBAR_WIDTH.max, w)));
  const save = (w: number) => void saveSettings({ sidebarWidth: fit(w) });
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t('side.resize')}
      aria-valuenow={width}
      aria-valuemin={SIDEBAR_WIDTH.min}
      aria-valuemax={SIDEBAR_WIDTH.max}
      tabIndex={0}
      class="group/edge absolute inset-y-4 -right-2.5 z-10 hidden w-2 cursor-col-resize touch-none justify-center outline-none md:flex"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        const from = e.clientX;
        let w = width;
        const move = (m: PointerEvent) => onWidth((w = fit(width + m.clientX - from)));
        const up = () => {
          el.removeEventListener('pointermove', move);
          el.removeEventListener('pointerup', up);
          el.removeEventListener('pointercancel', up);
          save(w);
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', up);
      }}
      onDblClick={() => {
        onWidth(DEFAULT_SETTINGS.sidebarWidth);
        save(DEFAULT_SETTINGS.sidebarWidth);
      }}
      onKeyDown={(e) => {
        const by = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0;
        if (!by) return;
        e.preventDefault();
        onWidth(fit(width + by));
        save(width + by);
      }}
    >
      <span class="h-full w-0.5 rounded-full bg-transparent transition-colors group-hover/edge:bg-line-strong group-focus-visible/edge:bg-accent group-active/edge:bg-accent" />
    </div>
  );
}

/**
 * The phone's drawer comes in from its edge as it opens and goes back as it closes (docs/design-system.md §3.5
 * `layer`): held where it was until the picture before is taken. Not when the layout changes (a phone turned)
 */
function useDrawerMotion(ref: RefObject<HTMLElement | null>, mobile: boolean, open: boolean) {
  const was = useRef({ mobile, open });
  useLayoutEffect(() => {
    const el = ref.current;
    const before = was.current;
    was.current = { mobile, open };
    if (!el || !mobile || !before.mobile || before.open === open || !canMove()) return;
    el.style.translate = open ? '-100% 0' : '0 0';
    layer(open ? 'in' : 'out', el, 'drawer', () => (el.style.translate = ''));
  }, [ref, mobile, open]);
}

export function Sidebar() {
  const asideRef = useRef<HTMLElement>(null);
  // The saved width, or the one being dragged to (saved when the drag ends)
  const [dragged, setWidth] = useState<number | null>(null);
  const saved = settings.value.sidebarWidth;
  const width = dragged ?? saved;
  useEffect(() => setWidth(null), [saved]);
  const mobile = useMediaQuery(DRAWER_WIDTHS);
  // On phones the sidebar is a drawer: a dialog while open, and out of the tab order while closed (both as it is drawn,
  // as useDialog does, so that it is no longer inert when the dialog moves the focus into it). Shown as the chat list
  // under the screen, it is not a layer: Back from it leaves the app
  const open = sidebarOpen.value;
  useDialog(asideRef, { onClose: () => (sidebarOpen.value = false), active: mobile && open, back: !atList.value });
  useLayoutEffect(() => (mobile && !open && asideRef.current ? holdInert(asideRef.current) : undefined), [mobile, open]);
  useDrawerMotion(asideRef, mobile, open);
  const tab = sidebarTab.value;
  const allTabs = [{ id: 'chats', label: t('side.chats'), icon: 'chat' as const }, ...sidebarTabs];
  const ActivePanel = sidebarTabs.find((x) => x.id === tab)?.Panel;

  return (
    <>
      {open && <div data-dialog-backdrop class="backdrop fixed inset-0 z-20 md:hidden" onClick={() => (sidebarOpen.value = false)} />}
      <aside
        ref={asideRef}
        class={cx(
          'motion-side panel fixed inset-y-0 left-0 z-30 flex w-72 flex-col rounded-r-[22px] md:glass md:relative md:w-(--sidebar-w) md:shrink-0 md:translate-x-0 md:rounded-[22px] md:shadow-none',
          open ? 'translate-x-0' : '-translate-x-full'
        )}
        style={{ '--sidebar-w': `${width}px` }}
        data-tip-beside
        aria-label={t('side.label')}
      >
        <WidthHandle width={width} onWidth={setWidth} />
        {sidebarTabs.length > 0 && (
          <Segmented
            label={t('side.tabsLabel')}
            items={allTabs.map((x) => ({ id: x.id, label: textOf(x.label), icon: x.icon }))}
            value={tab}
            onChange={(id) => {
              // Another tab's screen takes the main area's place, from the side its tab is on
              const by = allTabs.findIndex((x) => x.id === id) - allTabs.findIndex((x) => x.id === tab);
              swap(by > 0 ? 'right' : 'left', 'main', () => {
                if (id === 'chats') showChat();
                else {
                  sidebarTab.value = id;
                  sidebarTabs.find((y) => y.id === id)?.onSelect?.();
                }
              });
            }}
            stretch
            class="m-2"
          />
        )}
        {ActivePanel ? <ActivePanel /> : <Chats />}
        <Notices />
        <div class="flex items-center gap-2 border-t border-line p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          <Button class="justify-start" aria-describedby={warnDataAtRisk.value ? 'settings-mark' : undefined} onClick={() => openSettings()}>
            <Icon name="settings" />
            {t('side.settings')}
            {warnDataAtRisk.value && <CautionDot id="settings-mark" label={t('keep.atRisk')} />}
          </Button>
          {dataLock.value === 'unlocked' && (
            <IconButton label={t('side.lock')} title={t('side.lockTitle')} onClick={() => void lockNow()}>
              <Icon name="lock" />
            </IconButton>
          )}
        </div>
      </aside>
    </>
  );
}
