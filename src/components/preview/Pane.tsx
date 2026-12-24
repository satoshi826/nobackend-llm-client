// The pane beside the chat (state/screen/pane.ts): on wide screens a panel on the chat's right, whose left edge sets its width;
// on a phone a sheet over the input box, standing at its bar, half the screen or the whole of it, moved by a drag on its
// handle and bar or by their buttons. It shows the file as the preview does (extensions.ts filePreview), the file's
// parts of the bar in its own
import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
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

/**
 * The bar's places for the file's own parts: its name, its actions, and where it is (not shown in the pane); and whether
 * the bar lies over the file, as the file asks
 */
function useBar() {
  const [title, setTitle] = useState<HTMLElement | null>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const [place, setPlace] = useState<HTMLElement | null>(null);
  const [over, setOver] = useState(false);
  const slots = useMemo(() => (title && actions && place ? { title, actions, place, float: setOver } : null), [title, actions, place]);
  return { refs: { setTitle, setActions, setPlace }, slots, over };
}

/** A group of the bar's parts over a view */
const FLOATING = 'view-tool pointer-events-auto flex h-11 min-w-0 items-center rounded-full';

/** The bar: the file's name, its actions and the pane's own (children); over the file, two groups at its corners */
function Bar({ bar: { refs, over }, folded, children }: { bar: ReturnType<typeof useBar>; folded?: boolean; children: ComponentChildren }) {
  const floats = over && !folded;
  return (
    <>
      <div class={floats ? 'pointer-events-none absolute inset-x-2 top-3.5 z-10 flex justify-between gap-2 md:inset-x-3 md:top-3' : 'flex min-h-12 shrink-0 items-center gap-1 px-2 sm:px-3 md:pt-1.5'}>
        <div ref={refs.setTitle} class={floats ? FLOATING : 'flex min-w-0 flex-1 items-center gap-1.5'} />
        <div class={floats ? cx(FLOATING, 'shrink-0 [&_button]:h-11 [&_button]:min-w-11 [&_button]:rounded-full') : 'contents'}>
          <div ref={refs.setActions} class={cx('flex shrink-0 items-center gap-1', folded && 'hidden')} />
          {children}
        </div>
      </div>
      <div ref={refs.setPlace} hidden />
    </>
  );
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
      <div class="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-[21px]">
        <Bar bar={bar}>
          <IconButton label={t('pane.close')} onClick={() => void leave()}>
            <Icon name="x" />
          </IconButton>
        </Bar>
        <Shown fileId={p.fileId} slots={bar.slots} />
      </div>
    </aside>
  );
}

const STOPS: SheetStop[] = ['bar', 'half', 'full'];

export function PaneSheet() {
  const p = pane.value;
  const stop = sheetStop.value;
  const bar = useBar();
  const root = useRef<HTMLElement>(null);
  // The height a finger holds it at, while it drags
  const [held, setHeld] = useState<number | null>(null);
  if (!p) return null;
  const move = (to: SheetStop) => moveSheet(to, root.current);
  const step = (by: 1 | -1) => move(STOPS[Math.max(0, Math.min(2, STOPS.indexOf(stop) + by))] ?? stop);
  // A drag on the handle or the bar follows the finger, then settles at the stop nearest, or the next one the way a
  // quick flick went
  const onPointerDown = (e: PointerEvent) => {
    const el = root.current;
    if (e.button !== 0 || !el?.parentElement || e.target instanceof HTMLInputElement) return;
    const from = { y: e.clientY, h: el.offsetHeight, at: performance.now() };
    // The whole screen but what is under the sheet (the input box)
    const under = [...el.parentElement.children].reduce((sum, x) => sum + (x instanceof HTMLElement && x !== el ? x.offsetHeight : 0), 0);
    const heights = { bar: 0, half: innerHeight / 2, full: innerHeight - under };
    let last = { y: e.clientY, at: from.at };
    let speed = 0;
    let moved = false;
    const follow = (m: PointerEvent) => {
      if (!moved && Math.abs(m.clientY - from.y) < 6) return;
      moved = true;
      const now = performance.now();
      speed = (m.clientY - last.y) / Math.max(1, now - last.at);
      last = { y: m.clientY, at: now };
      setHeld(Math.max(48, Math.min(heights.full, from.h - (m.clientY - from.y))));
    };
    const up = (u: PointerEvent) => {
      removeEventListener('pointermove', follow);
      removeEventListener('pointerup', up);
      removeEventListener('pointercancel', up);
      setHeld(null);
      if (!moved) return;
      // What the drag began on is not pressed by it
      const press = (c: MouseEvent) => c.stopPropagation();
      addEventListener('click', press, { capture: true, once: true });
      setTimeout(() => removeEventListener('click', press, true));
      const h = from.h - (u.clientY - from.y);
      if (Math.abs(speed) > 0.5) return step(speed < 0 ? 1 : -1);
      const nearest = STOPS.reduce((a, b) => (Math.abs(heights[b] - h) < Math.abs(heights[a] - h) ? b : a));
      move(nearest);
    };
    addEventListener('pointermove', follow);
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
  };
  const folded = stop === 'bar' && held === null;
  const whole = stop === 'full' ? t('pane.half') : t('pane.full');
  const toggle = () => move(stop === 'full' ? 'half' : 'full');
  return (
    <section
      ref={root}
      data-reflow
      aria-label={t('pane.label')}
      class={cx('motion-pane glass relative mx-2 mb-1.5 flex flex-col overflow-hidden rounded-[22px]', held === null && stop === 'half' && 'h-[50dvh]', held === null && stop === 'full' && 'min-h-0 flex-1')}
      style={held === null ? undefined : { height: `${held}px` }}
    >
      {/* The handle's press is the drag's other way: over a view it is the only one, else the buttons beside the name are */}
      <div class={cx('touch-none', bar.over && !folded && 'absolute inset-x-0 top-0 z-10 flex h-3.5 justify-center')} onPointerDown={onPointerDown}>
        {bar.over && !folded ? (
          <button type="button" aria-label={whole} class="flex h-11 w-24 shrink-0 items-start justify-center pt-1.5" onClick={toggle}>
            <span class="h-1 w-9 rounded-full bg-ink/45" />
          </button>
        ) : (
          <span class="mx-auto mt-1.5 block h-1 w-9 rounded-full bg-line-strong" />
        )}
      </div>
      <div class="touch-none" onPointerDown={onPointerDown}>
        <Bar bar={bar} folded={folded}>
          {!(bar.over && !folded) && (
            <>
              <IconButton label={whole} onClick={toggle}>
                <Icon name={stop === 'full' ? 'compress' : 'expand'} />
              </IconButton>
              <IconButton label={folded ? t('pane.unfold') : t('pane.fold')} onClick={() => move(folded ? 'half' : 'bar')}>
                {/* As content that opens: down while folded, turned up while open */}
                <Chevron open={!folded} />
              </IconButton>
            </>
          )}
          <IconButton label={t('pane.close')} onClick={() => void leave()}>
            <Icon name="x" />
          </IconButton>
        </Bar>
      </div>
      {/* Kept while folded, so a 3D view or a page goes on where it was */}
      <div class={cx('flex min-h-0 flex-1 flex-col', folded && 'hidden')}>
        <Shown fileId={p.fileId} slots={bar.slots} />
      </div>
    </section>
  );
}
