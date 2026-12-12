// Shared dialog behaviour for modals, confirm dialogs, the preview and the mobile sidebar:
// - only the top-most open dialog handles Esc, and Back closes the top-most layer (state/router.ts)
// - Tab / Shift+Tab stay inside the dialog
// - everything outside the dialog is made inert while it is open (except live regions such as toasts)
// - focus moves into the dialog ([data-autofocus] first, then the first field, then the first control)
//   and returns to the previously focused element (else the control pressed to open it) when it closes (through the
//   nearest shown control when that one is hidden). On touch devices it skips unmarked fields (focusing one would
//   bring up the on-screen keyboard)
import { useLayoutEffect, useRef } from 'preact/hooks';
import type { RefObject } from 'preact';
import { touchDevice } from './device';
import { closeLayer, moveLayer, openLayer, type Layer } from '../state/router';
import { canMove, layer, type Look } from '../state/motion';
import { ghost } from './ghost';

const stack: HTMLElement[] = [];

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])';

/** The element that last lost focus */
let lastBlurred: EventTarget | null = null;
/** The control last pressed with a pointer, until a key is pressed: macOS WebKit does not focus a button clicked */
let lastPressed: HTMLElement | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener('focusout', (e) => (lastBlurred = e.target), true);
  document.addEventListener('pointerdown', (e) => (lastPressed = e.target instanceof Element ? e.target.closest<HTMLElement>(FOCUSABLE) : null), true);
  document.addEventListener('keydown', () => (lastPressed = null), true);
}

/** The controls inside el that can take focus now, in Tab order */
export function focusables(el: HTMLElement): HTMLElement[] {
  // Not the tabs of a tab list other than its selected one (tabindex -1: the arrow keys reach them)
  return [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.tabIndex >= 0 && !x.closest('[inert]') && x.getClientRects().length > 0);
}

const FIELD = 'input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), select:not([disabled])';

function initialTarget(el: HTMLElement): HTMLElement | null {
  const marked = el.querySelector<HTMLElement>('[data-autofocus]');
  if (marked) return marked;
  if (!touchDevice) {
    const field = el.querySelector<HTMLElement>(FIELD);
    if (field) return field;
  }
  const controls = touchDevice ? focusables(el).filter((x) => !x.matches(FIELD)) : focusables(el);
  return controls.find((x) => !x.hasAttribute('data-dialog-close')) ?? controls[0] ?? null;
}

/** How many holds keep each element inert (holdInert) */
const holds = new WeakMap<HTMLElement, number>();

/**
 * Make el inert until every hold on it is released; returns the release. One made inert otherwise (a sandbox frame)
 * is left as it is. Everything that makes a part of the app inert for a while holds it this way, so one release never
 * brings back what another still keeps out (the sidebar behind Settings, as the window passes the phone width)
 */
export function holdInert(el: HTMLElement): () => void {
  const n = holds.get(el);
  if (n === undefined && el.inert) return () => {};
  holds.set(el, (n ?? 0) + 1);
  el.inert = true;
  return () => {
    const left = (holds.get(el) ?? 1) - 1;
    if (left) holds.set(el, left);
    else {
      holds.delete(el);
      el.inert = false;
    }
  };
}

/** Make every sibling along the path from el to <body> inert; returns an undo function */
function inertOutside(el: HTMLElement): () => void {
  const releases: (() => void)[] = [];
  let node: HTMLElement | null = el;
  while (node && node !== document.body) {
    const parent: HTMLElement | null = node.parentElement;
    if (!parent) break;
    for (const sib of Array.from(parent.children)) {
      if (!(sib instanceof HTMLElement) || sib === node || sib.hasAttribute('data-live') || sib.hasAttribute('data-dialog-backdrop') || sib.tagName === 'SCRIPT') continue;
      releases.push(holdInert(sib));
    }
    node = parent;
  }
  return () => {
    for (const release of releases) release();
  };
}

/**
 * Focus el; one shown only while focus is near it (a row's buttons) is hidden once the dialog took focus, so the
 * nearest control that is shown takes it first, and el, now shown, after it
 */
function refocus(el: HTMLElement) {
  el.focus();
  for (let near = el.parentElement; document.activeElement !== el && near && near !== document.body; near = near.parentElement) {
    const first = focusables(near)[0];
    if (!first) continue;
    first.focus();
    el.focus();
    return;
  }
}

/**
 * While active, what the user would close with Back (a dialog, a menu, a page inside a dialog) is a layer: it takes a
 * place in the history, Back runs onClose (the latest one given), and closing it any other way gives the place back.
 * address: what it shows has one (a file in the preview). Layers opened in one moment stack in the order their
 * components call this
 */
export function useBackLayer(active: boolean, onClose: () => void, address: string | null = null) {
  const close = useRef(onClose);
  close.current = onClose;
  const layer = useRef<Layer | null>(null);
  useLayoutEffect(() => {
    if (!active) return;
    const l = openLayer(() => close.current(), address);
    layer.current = l;
    return () => {
      layer.current = null;
      closeLayer(l);
    };
    // oxlint-disable-next-line react/exhaustive-deps -- the address it opens with; a change moves it (below)
  }, [active]);
  useLayoutEffect(() => {
    if (layer.current) moveLayer(layer.current, address);
  }, [address]);
}

/**
 * A layer that comes in as it is drawn and goes as it is removed (a dialog, a sheet: docs/design-system.md §3.5
 * `layer`): held unseen until the picture before is taken, and a copy of it left in its place as it goes. slot: one
 * that takes the place of another of the same slot in the same moment (the dialog its placeholder stood for) does not
 * move
 */
export function useLayerMotion(ref: RefObject<HTMLElement | null>, look: Look, slot?: string) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.dataset.motionHold = '';
    layer('in', el, look, () => delete el.dataset.motionHold, slot);
    return () => {
      if (!el.isConnected || !canMove()) return;
      const copy = ghost(el, (c) => delete c.dataset.motionHold);
      layer('out', copy, look, () => copy.remove(), slot);
    };
  }, [ref, look, slot]);
}

/** back: false while Back does not close it (the phone's drawer as the chat list, where Back leaves the app) */
export function useDialog(ref: RefObject<HTMLElement | null>, opts: { onClose(): void; active?: boolean; address?: string | null; back?: boolean }) {
  const active = opts.active ?? true;
  useBackLayer(active && opts.back !== false, opts.onClose, opts.address);
  // onClose may change identity every render: a key press runs the latest one
  const onClose = useRef(opts.onClose);
  onClose.current = opts.onClose;
  // A layout effect, so that the outside is inert, and the focus is back, as the dialog comes and goes: Preact runs a
  // passive effect's cleanup only after the next paint, by when the focus may be in what took the dialog's place, and
  // what is typed there would go to the control the focus is moved back to
  useLayoutEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
    // A field inside may have focused itself already (autoFocus): then the opener is what had focus before it. With
    // nothing focused, the control that was pressed to open it
    const focused = el.contains(document.activeElement) ? lastBlurred : document.activeElement;
    const previous = focused instanceof HTMLElement && focused !== document.body ? focused : lastPressed;
    stack.push(el);
    const undoInert = inertOutside(el);
    // Focus after the content has rendered
    const t = setTimeout(() => {
      if (!el.contains(document.activeElement)) initialTarget(el)?.focus();
    }, 0);
    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== el) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const list = focusables(el);
      const first = list[0];
      const last = list.at(-1);
      if (!first || !last) {
        e.preventDefault();
        return;
      }
      const cur = document.activeElement;
      if (e.shiftKey && (cur === first || !el.contains(cur))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (cur === last || !el.contains(cur))) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      clearTimeout(t);
      document.removeEventListener('keydown', onKey, true);
      const i = stack.lastIndexOf(el);
      if (i >= 0) stack.splice(i, 1);
      undoInert();
      if (previous && previous.isConnected && !previous.closest('[inert]')) refocus(previous);
    };
  }, [ref, active]);
}
