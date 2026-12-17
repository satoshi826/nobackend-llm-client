// Every change the user makes on screen moves, one way per kind (docs/design-system.md "Motion"): going in or back
// (nav), something opening or closing over the screen (layer), a sibling in the place of another (swap), or the same
// screen changing its layout (reflow). Each is a CSS animation of the elements themselves, of their translate, scale
// and opacity only (styles.css, "Motion"), which the browser runs without laying out or painting the page again:
// - what comes in is drawn at once where it goes, and moves from where it comes (a layer by @starting-style; a part
//   or a row marked data-motion-in);
// - what goes leaves as a copy of it, drawn where it was and taken away once it has moved out (leave, marked
//   data-motion-out). The element itself changes at once: a part keeps no old screen alive (what it shows is read from
//   the app's state, so a screen kept would draw the new one), and a layer or a row is gone;
// - what stays moves from where it was to where it is now (a reflow's rows: FLIP).
// So the change is made in the press's task, and the page shows it and takes presses as it moves. Nothing moves under
// reduced motion or in a hidden page.
import { DRAWER_WIDTHS, sidebarFolded, sidebarOpen } from './ui';

/** Parts that go in, come back or swap, each the element of class motion-<part> */
export type Part = 'main' | 'chat' | 'preview' | 'settings' | 'pane';
/** Where the next of a list is, as the list runs on screen; null: the items have no order */
export type Toward = 'up' | 'down' | 'left' | 'right' | null;
/**
 * How a layer comes in: a dialog (and a menu, what opens under the pointer) grows and fades in; a sheet (a dialog on a
 * phone) rises a little as it fades in
 */
export type Look = 'dialog' | 'sheet' | 'menu';

/** Whether a change moves now (none under reduced motion or in a hidden page) */
export const canMove = () => typeof matchMedia === 'function' && !matchMedia('(prefers-reduced-motion: reduce)').matches && document.visibilityState === 'visible';

/**
 * When the user last pressed, used a key or went Back. A layer moves only as one of these opens or closes it: one that
 * comes or goes of itself (a question while a model works, a dialog closed as its work ends) is not the user's change
 */
let pressedAt = -Infinity;
if (typeof window !== 'undefined') for (const type of ['pointerdown', 'keydown', 'popstate']) addEventListener(type, () => (pressedAt = performance.now()), true);
export const pressed = () => performance.now() - pressedAt < 1000;

/** The drawer is open over the screen (on a phone, or the sidebar folded beside the pane) */
const underDrawer = () => sidebarOpen.peek() && (matchMedia(DRAWER_WIDTHS).matches || sidebarFolded.peek());

/**
 * Until an animation of the element's own (not of one inside it) ends, or, checked every `ms`, none of its own is
 * under way (none may have started). Returns what ends it at once
 */
function whenMoved(el: Element, ms: number, done: () => void) {
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    el.removeEventListener('animationend', onEnd);
    el.removeEventListener('animationcancel', onEnd);
    clearTimeout(timer);
    done();
  };
  const onEnd = (e: Event) => e.target === el && end();
  el.addEventListener('animationend', onEnd);
  el.addEventListener('animationcancel', onEnd);
  const under = (a: Animation) => (a.playState === 'running' || a.playState === 'paused') && a.effect?.getComputedTiming().endTime !== Infinity;
  const late = () => (el.getAnimations().some(under) ? (timer = setTimeout(late, ms)) : end());
  let timer = setTimeout(late, ms);
  return end;
}
/** Longer than any motion (styles.css): what has not ended by then ends */
const LONGEST = 600;
/** How long after a change a part drawn anew in its place still comes in */
const SETTLING = 150;

/** Moves an element in as `way` says (styles.css [data-motion-in]), then `done`; returns what ends it at once */
function enter(el: HTMLElement, way: string, done?: () => void) {
  el.dataset.motionIn = way;
  return whenMoved(el, LONGEST, () => {
    if (el.dataset.motionIn === way) delete el.dataset.motionIn;
    done?.();
  });
}

// ---- What goes: a copy of it where it was ----

/** What a copy cannot hold (a copied frame would load its page again, a video play): their place shows empty */
const REPLACED = 'iframe, video, audio, canvas, object, embed';
/** Data attributes that style (styles.css); the others name things for the app and its tests, which a copy is not */
const STYLING = new Set(['data-mode', 'data-run', 'data-shown']);
/** Nothing of a copy is found, labelled, focused or sent as what it copies */
const NAMING = new Set(['id', 'role', 'name', 'form', 'for', 'autofocus']);

function clean(el: Element) {
  for (const name of el.getAttributeNames()) if (NAMING.has(name) || (name.startsWith('data-') && !STYLING.has(name))) el.removeAttribute(name);
  // What marks a part or makes it come in is the element's, not its copy's
  if (el.classList.length) el.classList.remove(...el.classList.value.split(' ').filter((c) => c.startsWith('motion-') || c === 'layer-enter'));
}

/**
 * A copy of `el` as it shows now (fields, ticks and where it is scrolled included). Only what is in view is copied:
 * what lies outside it keeps its place, empty, so a long list copies as fast as a short one
 */
function copyOf(el: HTMLElement, box: DOMRect) {
  const view = { top: Math.max(0, box.top), bottom: Math.min(innerHeight, box.bottom), left: Math.max(0, box.left), right: Math.min(innerWidth, box.right) };
  const scrolled: [Element, number, number][] = [];
  const outside = (r: DOMRect) => (r.width > 0 || r.height > 0) && (r.bottom <= view.top || r.top >= view.bottom || r.right <= view.left || r.left >= view.right);
  // An element out of view: its own box (its margins, its place in a flex or grid) at its size, nothing in it
  const hollow = (from: Element, r: DOMRect) => {
    const to = from.cloneNode(false);
    if (!(to instanceof HTMLElement || to instanceof SVGElement)) return to;
    clean(to);
    to.style.cssText += `;width:${r.width}px!important;height:${r.height}px!important;min-width:0!important;min-height:0!important;max-width:none!important;max-height:none!important;flex:none!important;box-sizing:border-box!important;visibility:hidden!important`;
    return to;
  };
  const copy = (from: Element): Node => {
    if (!(from instanceof HTMLElement)) {
      const to = from.cloneNode(true);
      if (to instanceof Element) clean(to);
      return to;
    }
    if (from.matches(REPLACED)) {
      const r = from.getBoundingClientRect();
      const to = document.createElement('div');
      to.className = from.className;
      Object.assign(to.style, { width: `${r.width}px`, height: `${r.height}px` });
      return to;
    }
    const to = from.cloneNode(false);
    if (!(to instanceof HTMLElement)) return to;
    clean(to);
    for (const child of from.childNodes) {
      if (!(child instanceof Element)) {
        to.append(child.cloneNode());
        continue;
      }
      const r = child.getBoundingClientRect();
      to.append(outside(r) && getComputedStyle(child).display !== 'inline' ? hollow(child, r) : copy(child));
    }
    if (from instanceof HTMLInputElement && to instanceof HTMLInputElement) {
      to.checked = from.checked;
      to.value = from.value;
    } else if ((from instanceof HTMLTextAreaElement && to instanceof HTMLTextAreaElement) || (from instanceof HTMLSelectElement && to instanceof HTMLSelectElement)) to.value = from.value;
    if (from.scrollTop || from.scrollLeft) scrolled.push([to, from.scrollTop, from.scrollLeft]);
    return to;
  };
  const root = copy(el);
  if (!(root instanceof HTMLElement)) throw new Error('A copy of an element is an element');
  return { root, scrolled };
}

/** The stacking level `el` is drawn at on the page: the z-index of its outermost ancestor that has one */
function levelOf(el: Element): string {
  let z = 'auto';
  for (let x: Element | null = el; x && x !== document.body; x = x.parentElement) {
    const s = getComputedStyle(x);
    if (s.position !== 'static' && s.zIndex !== 'auto') z = s.zIndex;
  }
  return z;
}

/** Puts `copy` on the page over `box`, at `level`, taking no press, no focus, not read; it leaves as `way` says */
function show(copy: HTMLElement, box: DOMRect, level: string, way: string) {
  copy.inert = true;
  copy.setAttribute('aria-hidden', 'true');
  copy.dataset.motionOut = way;
  Object.assign(copy.style, {
    position: 'fixed',
    left: `${box.left}px`,
    top: `${box.top}px`,
    right: 'auto',
    bottom: 'auto',
    width: `${box.width}px`,
    height: `${box.height}px`,
    margin: '0',
    zIndex: level,
    pointerEvents: 'none',
    contain: 'strict'
  });
  document.body.append(copy);
  return whenMoved(copy, LONGEST, () => copy.remove());
}

/**
 * What goes leaves as `way` says (styles.css [data-motion-out]): a copy of `el` as it shows now, drawn over its place
 * at its level, removed once it has moved out (or as soon as it is removed). Returns the copy
 */
export function leave(el: HTMLElement, way: string): HTMLElement {
  const box = el.getBoundingClientRect();
  const { root, scrolled } = copyOf(el, box);
  show(root, box, levelOf(el), way);
  for (const [x, top, left] of scrolled) {
    x.scrollTop = top;
    x.scrollLeft = left;
  }
  return root;
}

// ---- nav and swap: a part drawn anew ----

/** The part's element shown (not a copy: copies drop their motion-* class) */
const partOf = (part: Part) => document.querySelector<HTMLElement>(`.motion-${part}`);

/** What ends the part's motion under way (one at a time: another ends it where it was going) */
let endPart: (() => void) | null = null;
/** The part moving */
let movingPart: Part | null = null;
/** While a part's change is made: what it asks meanwhile is part of that change, made at once */
let changing = false;

/** Whether `part` is moving (a screen drawn as it moves shows what it moves to) */
export const moving = (part: Part) => movingPart === part;

/**
 * The part changes at once: its copy leaves as `way` says while the part, drawn anew, comes in. Under the phone's
 * open drawer the screen's part changes at once, as the drawer closing over it moves
 */
function movePart(way: string, part: Part, update: () => unknown) {
  if (changing || !canMove() || ((part === 'main' || part === 'chat') && underDrawer())) return void update();
  endPart?.();
  const el = partOf(part);
  const copy = el ? leave(el, way) : null;
  // Which part it copies, for what watches the motions (the e2e flows)
  if (copy) copy.dataset.motionPart = part;
  movingPart = part;
  changing = true;
  try {
    void update();
  } finally {
    changing = false;
  }
  const since = performance.now();
  let shown: HTMLElement | null = null;
  let entered: (() => void) | null = null;
  // The part as the app draws it for the change, in a microtask, so by the next frame; one drawn in its place a moment
  // later (a screen's code loaded while its placeholder showed) comes in too
  let frame = 0;
  const look = () => {
    const now = partOf(part);
    if (now && now !== shown) {
      entered?.();
      shown = now;
      entered = enter(now, way);
    }
    if (performance.now() - since < SETTLING) frame = requestAnimationFrame(look);
  };
  frame = requestAnimationFrame(look);
  // Ends it where it was going, as another starts
  const end = () => {
    if (endPart !== end) return;
    over();
    copy?.remove();
    entered?.();
  };
  // The part is no longer moving once its motion is over (each element ends of itself)
  const over = () => {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    if (endPart === end) endPart = null;
    if (movingPart === part) movingPart = null;
  };
  endPart = end;
  const timer = setTimeout(over, LONGEST);
}

/** Going in (forward) or back to a screen: what comes in moves from ahead (on a phone from the right edge) as what it replaces moves behind, Back the other way */
export const nav = (direction: 'forward' | 'back', part: Part, update: () => unknown) => movePart(`nav-${direction}`, part, update);

/** The latest choice whose swap waits for its selection to be drawn: an earlier one still waiting gives way to it */
let choice = 0;

/**
 * Another of the same level in the place of the one shown: the old fades out as the new fades in, toward the next in
 * the list. chosen: what shows the choice where it was made (a list's selection), outside the part: drawn at the press
 * (it must draw at once: flushSync), and the change is made once that frame is painted, so drawing what was chosen
 * never holds the press back
 */
export function swap(toward: Toward, part: Part, update: () => unknown, chosen?: () => void) {
  const change = () => movePart(`swap-${toward ?? 'none'}`, part, update);
  if (!chosen) return change();
  chosen();
  if (!canMove()) return void update();
  const mine = ++choice;
  // After the frame that draws the selection (its animation frame comes before its painting)
  requestAnimationFrame(() => setTimeout(() => mine === choice && change()));
}

/** Where `to` lies from `from` along a list running on `axis` (null: not both in it) */
export function towardIn(from: Element | null | undefined, to: Element | null | undefined, axis: 'x' | 'y'): Toward {
  if (!from || !to || from === to) return null;
  const after = !!(from.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING);
  return axis === 'y' ? (after ? 'down' : 'up') : after ? 'right' : 'left';
}

// ---- reflow: the rows of a list moved, added and removed ----

/** What ends the reflow under way */
let endReflow: (() => void) | null = null;

/**
 * The same screen changing its layout (rows shown or hidden, an item added, moved or removed) by a press on `from`:
 * what stays moves from where it was to its new place, what comes fades in, what goes fades out where it was. The items
 * are the elements marked data-reflow, in view in the frame `from` is in (data-reflow-frame: where they scroll); one
 * inside another moves with it. The item pressed shows as it is now as it moves (its control moves of its own: a
 * switch's knob)
 */
export function reflow(from: Element | null | undefined, update: () => unknown) {
  const frame = from?.closest('[data-reflow-frame]');
  if (!frame || !canMove()) return void update();
  endReflow?.();
  const inView = () => {
    const box = frame.getBoundingClientRect();
    const top = Math.max(0, box.top);
    const bottom = Math.min(innerHeight, box.bottom);
    const items = new Map<HTMLElement, DOMRect>();
    for (const el of frame.querySelectorAll<HTMLElement>('[data-reflow]')) {
      const r = el.getBoundingClientRect();
      if (r.height && r.bottom > top && r.top < bottom) items.set(el, r);
    }
    return items;
  };
  const before = inView();
  const level = levelOf(frame);
  void update();
  const ends: (() => void)[] = [];
  const frameId = requestAnimationFrame(() => {
    const after = inView();
    /** How far each item that stays moved, on the page */
    const moved = new Map<Element, { x: number; y: number }>();
    const outer = (el: Element) => el.parentElement?.closest<HTMLElement>('[data-reflow]') ?? null;
    for (const [el, was] of before) {
      const now = after.get(el) ?? (el.isConnected ? el.getBoundingClientRect() : null);
      if (!now) {
        // Gone: the element itself, which nothing draws any more, fades out where it was (the outermost one that went)
        const up = outer(el);
        if (up && before.has(up) && !up.isConnected) continue;
        for (const x of [el, ...el.querySelectorAll('*')]) clean(x);
        ends.push(show(el, was, level, 'reflow-out'));
        continue;
      }
      if (!now.height) continue;
      const d = { x: was.left - now.left, y: was.top - now.top };
      moved.set(el, d);
      // One inside another moves with it: by its own part only
      const up = outer(el);
      const by = (up && moved.get(up)) ?? { x: 0, y: 0 };
      const x = d.x - by.x;
      const y = d.y - by.y;
      if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5) continue;
      el.style.setProperty('--reflow-x', `${x}px`);
      el.style.setProperty('--reflow-y', `${y}px`);
      ends.push(
        enter(el, 'reflow-move', () => {
          el.style.removeProperty('--reflow-x');
          el.style.removeProperty('--reflow-y');
        })
      );
    }
    for (const el of after.keys()) {
      const up = outer(el);
      if (!before.has(el) && !(up && after.has(up) && !before.has(up))) ends.push(enter(el, 'reflow-in'));
    }
  });
  const end = () => {
    cancelAnimationFrame(frameId);
    for (const e of ends.splice(0)) e();
    if (endReflow === end) endReflow = null;
  };
  endReflow = end;
}
