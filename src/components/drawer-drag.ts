// The phone's drawer follows a finger (docs/design-system.md "Touch"): a swipe to the right on the
// main area opens it, one to the left on it or beside it closes it, while no layer is over them. While the finger
// moves, the drawer's translate is set directly and nothing else changes; let go, it settles open or closed by how far
// it is out or how fast it moved, its own transition moving the rest of the way (styles.css .drawer, §3.5 `layer`),
// and opened or closed as by its button. What the content and the system need stays theirs: a move that starts up or
// down (scrolling), one near the screen's left edge (Android's Back), one on a field, on selected text, after a long
// press, or in what scrolls sideways or takes moves itself. The main area leaves sideways moves to the page (styles.css
// touch-action)
import type { RefObject } from 'preact';
import { useEffect } from 'preact/hooks';
import { flushSync } from 'preact/compat';
import { sidebarOpen } from '../state/screen/ui';
import { layerOverDrawer } from '../state/screen/router';

/** Px from the screen's left edge where a swipe is the system's (Android's Back gesture) */
export const EDGE = 24;
/** Px a finger moves before the way it goes is decided */
export const SLOP = 10;
/** Px/ms: let go faster than this, the drawer settles the way the finger moved, however far it is out */
export const FLICK = 0.3;
/** Ms: a finger still this long before it moves is pressing long (selecting text, a row's menu), not swiping */
export const LONG_PRESS = 450;
/** Ms of the last moves the speed at release is measured over */
const RECENT = 100;

/** The way a move goes once it has gone SLOP px: 'x' sideways, 'y' up or down; null before */
export function axisOf(dx: number, dy: number): 'x' | 'y' | null {
  if (Math.hypot(dx, dy) < SLOP) return null;
  return Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
}

/** Whether the drawer, let go `shown` px of its `width` out while moving at `speed` px/ms (rightward above 0), settles open */
export function settlesOpen(shown: number, width: number, speed: number): boolean {
  return Math.abs(speed) >= FLICK ? speed > 0 : shown >= width / 2;
}

/** The speed (px/ms, rightward above 0) of the moves in the last RECENT ms up to the last one */
export function speedOf(moves: readonly { x: number; t: number }[]): number {
  const last = moves.at(-1);
  const first = moves.find((m) => last && last.t - m.t <= RECENT);
  return last && first && last.t > first.t ? (last.x - first.x) / (last.t - first.t) : 0;
}

/**
 * Where a swipe from `target` at `x` may move the drawer from: while it is closed the main area, but within EDGE of the
 * screen's left edge; while it is open the drawer or its scrim. null: from nowhere
 */
export function zoneOf(target: Element, x: number, open: boolean, drawer: Element, scrim: Element | null): Element | null {
  if (open) return drawer.contains(target) ? drawer : target === scrim ? scrim : null;
  return x >= EDGE ? target.closest('main') : null;
}

/**
 * Whether a swipe from `target` belongs to what it starts on, not to the drawer: a field, selected text, or something
 * between it and `zone` that takes moves itself (touch-action: none) or scrolls sideways
 */
export function ownedByContent(target: Element, zone: Element): boolean {
  if (target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return true;
  const selection = getSelection();
  if (selection && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(target)) return true;
  for (let el: Element | null = target; el && el !== zone.parentElement; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (style.touchAction === 'none') return true;
    if ((style.overflowX === 'auto' || style.overflowX === 'scroll') && el.scrollWidth > el.clientWidth) return true;
  }
  return false;
}

const clamp = (v: number, max: number) => Math.min(Math.max(v, 0), max);

interface Swipe {
  id: number;
  x: number;
  y: number;
  t: number;
  /** The drawer was open as it started */
  open: boolean;
  target: Element;
  /** Where it started: the main area, the drawer or the scrim */
  zone: Element;
  /** Once the drawer follows it: the drawer's width, how far it was out, and where the finger was then */
  follow?: { width: number; from: number; at: number };
  shown: number;
  /** From where it was put down: a flick may reach the page as one move */
  moves: { x: number; t: number }[];
}

/** While active (the drawer layout), the drawer follows a finger as above; scrim: what is beside it while it is open */
export function useDrawerDrag(drawer: RefObject<HTMLElement | null>, scrim: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    const el = drawer.current;
    if (!active || !el) return;
    let swipe: Swipe | null = null;
    /** Back to its place by its class, open or closed: the transition moves it from where the finger left it */
    const settle = (open: boolean) => {
      flushSync(() => (sidebarOpen.value = open));
      el.style.transition = '';
      el.style.translate = '';
    };
    const down = (e: PointerEvent) => {
      swipe = null;
      const target = e.target;
      if (e.pointerType !== 'touch' || !e.isPrimary || !(target instanceof Element) || layerOverDrawer()) return;
      const open = sidebarOpen.peek();
      const zone = zoneOf(target, e.clientX, open, el, scrim.current);
      if (zone) swipe = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, open, target, zone, shown: 0, moves: [{ x: e.clientX, t: e.timeStamp }] };
    };
    const move = (e: PointerEvent) => {
      const s = swipe;
      if (!s || e.pointerId !== s.id) return;
      if (!s.follow) {
        const dx = e.clientX - s.x;
        const axis = axisOf(dx, e.clientY - s.y);
        if (!axis) return;
        // Up or down scrolls; toward where the drawer already is, or after a long press, it is not a swipe of it
        if (axis === 'y' || (dx > 0) === s.open || e.timeStamp - s.t > LONG_PRESS || ownedByContent(s.target, s.zone)) {
          swipe = null;
          return;
        }
        const box = el.getBoundingClientRect();
        s.follow = { width: box.width, from: clamp(box.right, box.width), at: e.clientX };
        el.style.transition = 'none';
      }
      const { width, from, at } = s.follow;
      s.shown = clamp(from + e.clientX - at, width);
      el.style.translate = `${s.shown - width}px`;
      s.moves.push({ x: e.clientX, t: e.timeStamp });
      if (s.moves.length > 32) s.moves.splice(0, 16);
    };
    const up = (e: PointerEvent) => {
      const s = swipe;
      if (!s || e.pointerId !== s.id) return;
      swipe = null;
      if (!s.follow) return;
      s.moves.push({ x: e.clientX, t: e.timeStamp });
      settle(settlesOpen(s.shown, s.follow.width, speedOf(s.moves)));
      // A tap the browser still sees in a short swipe does nothing else (on the scrim it would close the drawer)
      const swallow = (c: MouseEvent) => {
        c.stopPropagation();
        c.preventDefault();
      };
      addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => removeEventListener('click', swallow, true), 300);
    };
    // The browser took the touch (a scroll, a zoom): the drawer goes back to where it was
    const cancel = (e: PointerEvent) => {
      const s = swipe;
      if (!s || e.pointerId !== s.id) return;
      swipe = null;
      if (s.follow) settle(s.open);
    };
    const opts = { capture: true, passive: true };
    addEventListener('pointerdown', down, opts);
    addEventListener('pointermove', move, opts);
    addEventListener('pointerup', up, opts);
    addEventListener('pointercancel', cancel, opts);
    return () => {
      removeEventListener('pointerdown', down, opts);
      removeEventListener('pointermove', move, opts);
      removeEventListener('pointerup', up, opts);
      removeEventListener('pointercancel', cancel, opts);
      el.style.transition = '';
      el.style.translate = '';
    };
  }, [drawer, scrim, active]);
}
