// The pane beside the chat (state/screen/pane.ts): on wide screens a panel on the chat's right, whose left edge sets its width;
// on a phone a sheet over the input box, standing at its bar, half the screen or the whole of it, moved by a drag on its
// handle and bar or by their buttons. It shows the file as the preview does (extensions.ts filePreview), the file's
// parts of the bar in its own
import { useEffect, useRef, useState } from 'preact/hooks';
import { closePane, moveSheet } from '../../state/screen/pane';
import { pane, sheetStop, sidebarFolded, type SheetStop } from '../../state/screen/ui';
import { CHAT_MIN_WIDTH, DEFAULT_SETTINGS, PANE_MIN_WIDTH, saveSettings, settings } from '../../state/settings';
import { filePreview } from '../extensions';
import { Chevron, Icon, IconButton, cx } from '../ui';
import { WidthHandle } from '../WidthHandle';
import { InPane, Slots } from './Preview';
import { mayLeave } from './unsaved';
import { t } from './pane-messages';

/** Closed once what the file holds not saved may go */
const leave = async () => {
  if (await mayLeave()) closePane();
};

/** The bar's places for the file's own parts: its name, its actions, and where it is (not shown in the pane) */
function useBar() {
  const [title, setTitle] = useState<HTMLElement | null>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const [place, setPlace] = useState<HTMLElement | null>(null);
  return { refs: { setTitle, setActions, setPlace }, slots: title && actions && place ? { title, actions, place } : null };
}

function Shown({ fileId, slots }: { fileId: string; slots: ReturnType<typeof useBar>['slots'] }) {
  const Stored = filePreview.Component;
  // Each file drawn afresh: nothing done in one carries over to the next
  return (
    <InPane.Provider value={true}>
      <Slots.Provider value={slots}>{Stored && <Stored key={fileId} id={fileId} />}</Slots.Provider>
    </InPane.Provider>
  );
}

export function SidePane() {
  const p = pane.value;
  const bar = useBar();
  // The saved width, or the one being dragged to (saved when the drag ends)
  const [dragged, setWidth] = useState<number | null>(null);
  const saved = settings.value.paneWidth;
  useEffect(() => setWidth(null), [saved]);
  if (!p) return null;
  const width = dragged ?? saved;
  // At most what leaves the chat its least width (the pane shrinks to fit as the window does: its flex basis)
  const max = Math.max(PANE_MIN_WIDTH, innerWidth - CHAT_MIN_WIDTH - (sidebarFolded.value ? 0 : settings.value.sidebarWidth) - 48);
  return (
    <aside aria-label={t('pane.label')} class="motion-pane glass relative flex min-w-[320px] shrink flex-col rounded-[22px]" style={{ flexBasis: `${Math.min(width, max)}px` }}>
      <WidthHandle
        width={Math.min(width, max)}
        bounds={{ min: PANE_MIN_WIDTH, max, default: DEFAULT_SETTINGS.paneWidth }}
        label={t('pane.resize')}
        edge="left"
        onWidth={setWidth}
        onSave={(w) => void saveSettings({ paneWidth: w })}
      />
      <div class="flex min-h-12 items-center gap-1 px-2 pt-1.5 sm:px-3">
        <div ref={bar.refs.setTitle} class="flex min-w-0 flex-1 items-center gap-1.5" />
        <div ref={bar.refs.setActions} class="flex shrink-0 items-center gap-1" />
        <IconButton label={t('pane.close')} onClick={() => void leave()}>
          <Icon name="x" />
        </IconButton>
      </div>
      <div ref={bar.refs.setPlace} hidden />
      <Shown fileId={p.fileId} slots={bar.slots} />
    </aside>
  );
}

/** The sheet's height at each stop, in px (the bar's is its own) */
const heightOf = (stop: SheetStop, top: number) => (stop === 'full' ? innerHeight - top - 120 : stop === 'half' ? Math.round(innerHeight * 0.45) : 0);
const STOPS: SheetStop[] = ['bar', 'half', 'full'];

export function PaneSheet() {
  const p = pane.value;
  const stop = sheetStop.value;
  const bar = useBar();
  const root = useRef<HTMLElement>(null);
  // The height a finger holds it at, while it drags
  const [held, setHeld] = useState<number | null>(null);
  if (!p) return null;
  const top = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--chat-top')) || 0;
  const step = (by: 1 | -1) => moveSheet(STOPS[Math.max(0, Math.min(2, STOPS.indexOf(stop) + by))] ?? stop);
  // A drag on the handle or the bar follows the finger, then settles at the stop nearest, or the next one the way a
  // quick flick went
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || (e.target instanceof Element && e.target.closest('button'))) return;
    const el = root.current;
    if (!el) return;
    const from = { y: e.clientY, h: el.getBoundingClientRect().height, at: performance.now() };
    let last = { y: e.clientY, at: from.at };
    let speed = 0;
    let moved = false;
    const move = (m: PointerEvent) => {
      if (!moved && Math.abs(m.clientY - from.y) < 6) return;
      moved = true;
      const now = performance.now();
      speed = (m.clientY - last.y) / Math.max(1, now - last.at);
      last = { y: m.clientY, at: now };
      setHeld(Math.max(48, Math.min(heightOf('full', top()), from.h - (m.clientY - from.y))));
    };
    const up = (u: PointerEvent) => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      removeEventListener('pointercancel', up);
      setHeld(null);
      if (!moved) return;
      const h = from.h - (u.clientY - from.y);
      if (Math.abs(speed) > 0.5) return step(speed < 0 ? 1 : -1);
      const nearest = STOPS.reduce((a, b) => (Math.abs(heightOf(b, top()) - h) < Math.abs(heightOf(a, top()) - h) ? b : a));
      moveSheet(nearest);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
  };
  const height = held ?? (stop === 'bar' ? undefined : heightOf(stop, top()));
  return (
    <section ref={root} aria-label={t('pane.label')} class="motion-pane glass mx-2 mb-1.5 flex flex-col overflow-hidden rounded-[22px]" style={height === undefined ? undefined : { height: `${height}px` }}>
      <div class="flex shrink-0 touch-none justify-center pt-1.5" onPointerDown={onPointerDown}>
        <span class="h-1 w-9 rounded-full bg-line-strong" />
      </div>
      <div class="flex min-h-11 shrink-0 touch-none items-center gap-1 px-2" onPointerDown={onPointerDown}>
        <div ref={bar.refs.setTitle} class="flex min-w-0 flex-1 items-center gap-1.5" />
        <div ref={bar.refs.setActions} class={cx('flex shrink-0 items-center gap-1', stop === 'bar' && 'hidden')} />
        <IconButton label={stop === 'full' ? t('pane.half') : t('pane.full')} onClick={() => moveSheet(stop === 'full' ? 'half' : 'full')}>
          <Icon name={stop === 'full' ? 'compress' : 'expand'} />
        </IconButton>
        <IconButton label={stop === 'bar' ? t('pane.unfold') : t('pane.fold')} onClick={() => moveSheet(stop === 'bar' ? 'half' : 'bar')}>
          {/* As content that opens: down while folded, turned up while open */}
          <Chevron open={stop !== 'bar'} />
        </IconButton>
        <IconButton label={t('pane.close')} onClick={() => void leave()}>
          <Icon name="x" />
        </IconButton>
      </div>
      <div ref={bar.refs.setPlace} hidden />
      {/* Kept while folded, so a 3D view or a page goes on where it was */}
      <div class={cx('flex min-h-0 flex-1 flex-col', stop === 'bar' && held === null && 'hidden')}>
        <Shown fileId={p.fileId} slots={bar.slots} />
      </div>
    </section>
  );
}
