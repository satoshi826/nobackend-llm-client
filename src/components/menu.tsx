// Menus and popovers: one component for every floating list (attach menu, skill menu, "/" suggestions, ...).
// - Rendered in a portal on <body>, positioned from its anchor with fixed coordinates. Inside the composer
//   (which is glass) a backdrop-filter only blurs the composer itself, so menus must not live inside it.
// - Opaque panel + strong blur (styles.css .panel). A menu or a dialog opens from its anchor and closes back into it
//   as a layer does, in CSS (docs/design-system.md "Motion" `layer`: the page keeps taking the pointer); a suggestion list
//   comes and goes with what is typed, at once.
// - Opening a menu focuses its first item, a dialog its first control; a suggestion list leaves focus in the input.
// - Closes on Escape, on Back (a menu or a dialog: state/screen/router.ts layers), on Tab out of a menu and on a press outside
//   the menu and its anchor; focus that was inside goes back to the anchor. Tab stays inside a dialog.
// - Arrow keys move between items (role menuitem / menuitemcheckbox / option).
import { createPortal } from 'preact/compat';
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { focusables, useBackLayer } from './dialog';
import { canMove, leave } from '../state/screen/motion';
import { cx } from './ui';

export type Placement = 'top-start' | 'top-end' | 'bottom-start' | 'bottom-end';

const GAP = 8;
const MARGIN = 8;
const ITEM = '[role="menuitem"],[role="menuitemcheckbox"],[role="option"]';

interface Position {
  left: number;
  top?: number;
  bottom?: number;
  maxHeight: number;
  origin: string;
}

function place(anchor: DOMRect, size: { w: number; h: number }, placement: Placement): Position {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const above = anchor.top - GAP - MARGIN;
  const below = vh - anchor.bottom - GAP - MARGIN;
  // Flip when the preferred side is too small and the other side has more room
  let side = placement.startsWith('top') ? 'top' : 'bottom';
  if (side === 'top' && above < Math.min(size.h, 160) && below > above) side = 'bottom';
  if (side === 'bottom' && below < Math.min(size.h, 160) && above > below) side = 'top';
  const alignEnd = placement.endsWith('end');
  const left = Math.min(Math.max(MARGIN, alignEnd ? anchor.right - size.w : anchor.left), Math.max(MARGIN, vw - size.w - MARGIN));
  const origin = `${side === 'top' ? 'bottom' : 'top'} ${alignEnd ? 'right' : 'left'}`;
  return side === 'top'
    ? { left, bottom: vh - anchor.top + GAP, maxHeight: Math.max(120, above), origin }
    : { left, top: anchor.bottom + GAP, maxHeight: Math.max(120, below), origin };
}

export function Popover({
  anchor,
  opener,
  onClose,
  placement = 'top-start',
  role = 'menu',
  label,
  autoFocus = role !== 'listbox',
  class: className,
  children
}: {
  /** The element the popover is attached to (also counts as "inside" for outside presses) */
  anchor: HTMLElement | null;
  /** The control that opened it, when the popover is placed against another element: focus goes back to it, and a press on it is not outside */
  opener?: HTMLElement | null;
  onClose(): void;
  placement?: Placement;
  role?: 'menu' | 'listbox' | 'dialog';
  label?: string;
  /** Focus the first item or control when opened (menus, dialogs; not suggestion lists, where typing goes on) */
  autoFocus?: boolean;
  class?: string;
  children: ComponentChildren;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<Position | null>(null);
  // Whether focus is inside; by the time it closes, it is gone from the page and focus with it
  const focused = useRef(false);
  // onClose may change identity every render: a press outside or Escape runs the latest one
  const close = useRef(onClose);
  close.current = onClose;
  // A suggestion list goes with what is typed, not with Back
  useBackLayer(role !== 'listbox', onClose);

  useLayoutEffect(() => {
    const update = () => {
      const el = ref.current;
      if (!anchor || !el) return;
      setPos(place(anchor.getBoundingClientRect(), { w: el.offsetWidth, h: el.scrollHeight }, placement));
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [anchor, placement]);

  // A layout effect, so that the focus is back as the popover goes: Preact runs a passive effect's cleanup only after
  // the next paint, by when the focus may be in what the popover opened (a dialog's field, the input box), and what is
  // typed there would go to the anchor
  useLayoutEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target instanceof Node ? e.target : null;
      if (!ref.current?.contains(t) && !anchor?.contains(t) && !opener?.contains(t)) close.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      close.current();
      // Only the menu or dialog closes, not a dialog it is in (a suggestion list lets the input see the key)
      if (role !== 'listbox') e.stopPropagation();
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      // Focus inside (on an item, a dialog's control) is lost with it: back to the control that opened it
      const back = opener ?? anchor;
      if (focused.current) (back?.matches('button') ? back : back?.querySelector<HTMLElement>('button'))?.focus();
    };
  }, [anchor, opener, role]);

  // A menu or a dialog closes as it opened (a copy of it, as it goes)
  const moves = role !== 'listbox';
  useLayoutEffect(() => {
    const el = ref.current;
    return () => {
      if (moves && el?.isConnected && canMove()) leave(el, 'layer-menu');
    };
  }, [moves]);

  // Focus the first item (a dialog's first control) once placed, as it is drawn: it is hidden, and cannot take focus,
  // until then
  const placed = !!pos;
  useLayoutEffect(() => {
    const el = ref.current;
    if (placed && autoFocus && el) (role === 'dialog' ? focusables(el)[0] : el.querySelector<HTMLElement>(ITEM))?.focus();
  }, [placed, autoFocus, role]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Tab' && role === 'menu') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'Tab' && role === 'dialog') {
      if (!ref.current) return;
      const list = focusables(ref.current);
      const at = list.findIndex((x) => x === document.activeElement);
      // Each step here, not only from the ends: Safari's Tab passes buttons over, and would leave a dialog of buttons
      e.preventDefault();
      list.at(e.shiftKey ? Math.max(at, 0) - 1 : (at + 1) % list.length)?.focus();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    const items = [...(ref.current?.querySelectorAll<HTMLElement>(ITEM) ?? [])];
    if (!items.length) return;
    e.preventDefault();
    const i = items.findIndex((x) => x === document.activeElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
    items[next]?.focus();
  };

  return createPortal(
    <div
      ref={ref}
      role={role}
      aria-label={label}
      onKeyDown={onKeyDown}
      onFocusIn={() => (focused.current = true)}
      // Not when focus goes nowhere: that is the popover going
      onFocusOut={(e) => e.relatedTarget && (focused.current = e.relatedTarget instanceof Node && !!ref.current?.contains(e.relatedTarget))}
      class={cx('panel scroll-thin fixed z-50 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-2xl p-1.5 text-sm', moves && 'layer-enter menu', !pos && 'invisible', className)}
      style={pos ? { left: `${pos.left}px`, top: pos.top !== undefined ? `${pos.top}px` : undefined, bottom: pos.bottom !== undefined ? `${pos.bottom}px` : undefined, maxHeight: `${pos.maxHeight}px`, transformOrigin: pos.origin } : undefined}
    >
      {children}
    </div>,
    document.body
  );
}

/** One row of a menu (or an option of a suggestion list) */
export function MenuItem({
  icon,
  checked,
  selected,
  role = checked === undefined ? 'menuitem' : 'menuitemcheckbox',
  onSelect,
  onMouseDown,
  class: className,
  children
}: {
  icon?: ComponentChildren;
  /** For checkable items (menuitemcheckbox) */
  checked?: boolean;
  /** Highlighted option of a suggestion list */
  selected?: boolean;
  role?: 'menuitem' | 'menuitemcheckbox' | 'option';
  onSelect(): void;
  onMouseDown?(e: MouseEvent): void;
  class?: string;
  children: ComponentChildren;
}) {
  return (
    <button
      type="button"
      role={role}
      aria-checked={role === 'menuitemcheckbox' ? !!checked : undefined}
      aria-selected={role === 'option' ? !!selected : undefined}
      class={cx(
        'flex w-full items-start gap-2 rounded-lg px-2.5 py-1.5 text-left text-ink outline-none hover:bg-glass-strong focus-visible:bg-glass-strong',
        selected && 'bg-glass-strong',
        className
      )}
      onMouseDown={onMouseDown}
      onClick={onSelect}
    >
      {icon}
      <span class="min-w-0 flex-1">{children}</span>
    </button>
  );
}

/** A thin line between groups of items */
export const MenuSeparator = () => <div role="separator" class="my-1 border-t border-line" />;
