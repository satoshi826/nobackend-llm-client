import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { touchDevice } from '../device';

/** The value as it was once it stopped changing for `ms` (for work that should not run on every keystroke) */
export function useDebounced<T>(value: T, ms = 200): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** Whether `on` has held for `ms` (false as soon as it stops): for what shows only when a wait lasts long enough to be seen */
export function useHeld(on: boolean, ms: number): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    setHeld(false);
    if (!on) return;
    const timer = setTimeout(() => setHeld(true), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return on && held;
}

/** Whether the media query matches now, following it as the window changes */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof matchMedia !== 'undefined' && matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const f = () => setMatches(mq.matches);
    f();
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, [query]);
  return matches;
}

/**
 * A ref whose element takes focus when it is drawn with `on`, or when `on` turns true: autoFocus for what is drawn
 * after the page loaded (the browser's own autofocus works once per page, so a second rename in place would get none).
 * The focus moves as it is drawn (a layout effect), not a frame later, when what is typed meanwhile would go elsewhere
 */
export function useFocusWhen<T extends HTMLElement>(on: unknown) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    if (on) ref.current?.focus();
  }, [on]);
  return ref;
}

/**
 * What is shown in place of a control while it is open (a name renamed in place, a text edited in place of its view, a
 * form in place of its button), with the focus going in and coming back. `area`, put on a form that opens, gives it the
 * focus as it opens and brings it into view: its first field, or the form itself (tabIndex -1) when it has none or on a
 * touch device (a field would bring up the on-screen keyboard); a single field focuses itself instead (autoFocus).
 * close(true), for Enter, Esc and the buttons of what opened, puts focus back on the control (`control`): what opened
 * took it away with it. The focus moves as what opens is drawn (a layout effect), not a frame later, when what is typed
 * meanwhile would go to another field
 */
export function useInPlace<T extends HTMLElement>() {
  const [open, setOpen] = useState(false);
  const control = useRef<T>(null);
  const area = useRef<HTMLDivElement>(null);
  const back = useRef(false);
  useLayoutEffect(() => {
    const el = area.current;
    if (open) {
      if (!el) return;
      (touchDevice ? el : (el.querySelector<HTMLElement>('input, textarea, select') ?? el)).focus({ preventScroll: true });
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } else if (back.current) {
      back.current = false;
      control.current?.focus();
    }
  }, [open]);
  const close = useCallback((focusBack?: boolean) => {
    // A later close without it (the field's blur as it goes) keeps the request
    if (focusBack) back.current = true;
    setOpen(false);
  }, []);
  return { open, control, area, show: () => setOpen(true), close };
}

/**
 * Stepping through a set (images) with a finger. What is shown (the area's first child) follows a sideways drag; let
 * go past a quarter of the width, or flicked, it slides out that way and the next one slides in from the other side,
 * else it slides back. A tap near the left or right edge steps too. Spread the result on the area that shows the item.
 * Only the first finger counts (a mouse has buttons and keys), and not on a video (its controls take swipes and taps).
 * The area lets the browser keep vertical scrolling and zoom: a drag that starts vertical is left to it
 */
export function useSwipeStep(step: ((d: 1 | -1) => void) | undefined) {
  const drag = useRef<{ id: number; x: number; y: number; at: number; area: HTMLElement; sideways: boolean | null } | null>(null);
  const handled = useRef(false);
  if (!step) return {};
  const slideMs = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 180;
  const shown = (area: HTMLElement) => (area.firstElementChild instanceof HTMLElement ? area.firstElementChild : null);
  const place = (item: HTMLElement | null, x: number, ms = 0) => {
    if (!item) return;
    item.style.transition = ms ? `translate ${ms}ms ease-out` : '';
    item.style.translate = x ? `${x}px 0` : '';
  };
  return {
    class: 'touch-pan-y touch-pinch-zoom overflow-hidden',
    onPointerDown: (e: PointerEvent) => {
      handled.current = false;
      if (e.pointerType !== 'touch' || !e.isPrimary) return;
      const area = e.currentTarget;
      const swipes = area instanceof HTMLElement && !(e.target instanceof Element && e.target.closest('video'));
      drag.current = swipes ? { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp, area, sideways: null } : null;
    },
    onPointerMove: (e: PointerEvent) => {
      const d = drag.current;
      if (d?.id !== e.pointerId) return;
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      // Which way the drag goes is decided once it has gone 10 px
      if (d.sideways === null && Math.hypot(dx, dy) > 10) d.sideways = Math.abs(dx) > Math.abs(dy);
      if (d.sideways) place(shown(d.area), dx);
    },
    onPointerCancel: (e: PointerEvent) => {
      const d = drag.current;
      if (d?.id !== e.pointerId) return;
      drag.current = null;
      place(shown(d.area), 0, slideMs);
    },
    onPointerUp: (e: PointerEvent) => {
      const d = drag.current;
      if (d?.id !== e.pointerId) return;
      drag.current = null;
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      const ms = Math.max(1, e.timeStamp - d.at);
      const width = d.area.clientWidth;
      if (d.sideways) {
        handled.current = true;
        if (Math.abs(dx) < width / 4 && !(Math.abs(dx) > 30 && Math.abs(dx) / ms > 0.5)) {
          place(shown(d.area), 0, slideMs);
          return;
        }
        const dir = dx < 0 ? 1 : -1;
        // Out the way it was pushed; then the next one, from the other side
        place(shown(d.area), -dir * width, slideMs);
        setTimeout(() => {
          step(dir);
          requestAnimationFrame(() => {
            const next = shown(d.area);
            place(next, dir * width);
            requestAnimationFrame(() => place(next, 0, slideMs));
          });
        }, slideMs);
        return;
      }
      // A tap: the outer fifth on either side steps (the middle is left to what is shown)
      if (Math.hypot(dx, dy) < 10 && ms < 400) {
        const box = d.area.getBoundingClientRect();
        const at = (e.clientX - box.left) / box.width;
        if (at < 0.2 || at > 0.8) {
          handled.current = true;
          step(at < 0.2 ? -1 : 1);
        }
      }
    },
    // The click that follows a handled swipe or tap does nothing else (a click on the backdrop closes the preview)
    onClickCapture: (e: MouseEvent) => {
      if (!handled.current) return;
      handled.current = false;
      e.stopPropagation();
      e.preventDefault();
    }
  };
}

// ---- Dragging ----
// A drag that a press starts, followed over the whole page. Only the pointer that pressed counts until it is let go: a
// mouse resting on the page sends events of its own whenever something moves under it, and a second finger may come
// down beside the first

interface Drag {
  move(e: PointerEvent): void;
  /** The pointer was let go (pointerup), or taken away by the browser, for scrolling say (pointercancel) */
  end(e: PointerEvent): void;
}

/** What stops following the drag under way on an element */
const under = new WeakMap<HTMLElement, () => void>();

/**
 * An element's onPointerDown: start gives the drag that the press on it begins, or null for none. `stop` leaves the
 * pointer before it is let go (a drag taken back with Esc): nothing more is told of it
 */
export function pointerDrag(start: (down: PointerEvent, el: HTMLElement, stop: () => void) => Drag | null) {
  return (down: PointerEvent) => {
    const el = down.currentTarget;
    if (!(el instanceof HTMLElement)) return;
    const stopLast = under.get(el);
    if (stopLast && !down.isPrimary) return;
    // Another first press: the last was let go where the page did not hear of it (over a frame)
    stopLast?.();
    const move = (e: PointerEvent) => {
      if (e.pointerId === down.pointerId) drag?.move(e);
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      stop();
      drag?.end(e);
    };
    const stop = () => {
      under.delete(el);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
    const drag = start(down, el, stop);
    if (!drag) return;
    under.set(el, stop);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };
}
