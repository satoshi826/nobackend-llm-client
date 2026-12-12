// Every change the user makes on screen moves, one way per kind (docs/design-system.md §2, §3.5): going in or back
// (nav), something opening or closing over the screen (layer), a sibling in the place of another (swap), or the same
// screen changing its layout (reflow). Each is a View Transition: the browser pictures the parts that change before
// and after, and animates between the two (styles.css, "Motion"). Only those parts are pictured: the rest of the page
// is not (`:root` has no transition name), so it changes at once and keeps taking presses, frames included, while the
// parts move. A press on a part while it moves reaches nothing (the browser does not hit what it pictures: styles.css
// gives the press to the page's root, so what is under the part does not take it). What opens under the pointer (a menu) moves the same way in CSS (components/ghost.ts, styles.css).
// None under reduced motion or where the browser has no view transitions: the change is then made at once.
// A press must answer at once: the browser holds the screen from the picture before until the change is made, so the
// change is made in one task and nothing waits for what it reads (the picture after is live: what arrives later shows
// in it as it moves).
import { DRAWER_WIDTHS, sidebarOpen } from './ui';

/** Parts that go in, come back or swap, each the element of class motion-<part> (styles.css) */
export type Part = 'main' | 'chat' | 'preview' | 'settings';
/** Where the next of a list is, as the list runs on screen; null: the items have no order */
export type Toward = 'up' | 'down' | 'left' | 'right' | null;
/** How a layer comes in: a dialog grows and fades in, a sheet (a dialog on a phone) and the drawer come in from their edge */
export type Look = 'dialog' | 'sheet' | 'drawer';

/** Whether a change moves now (none under reduced motion, in a hidden page, or where the browser has no view transitions) */
export const canMove = () =>
  typeof document !== 'undefined' &&
  typeof document.startViewTransition === 'function' &&
  !matchMedia('(prefers-reduced-motion: reduce)').matches &&
  document.visibilityState === 'visible';

/**
 * When the user last pressed, used a key or went Back. A layer moves only as one of these opens or closes it: one that
 * comes or goes of itself (a question while a model works, a dialog closed as its work ends) is not the user's change
 */
let pressedAt = -Infinity;
if (typeof window !== 'undefined') for (const type of ['pointerdown', 'keydown', 'popstate']) addEventListener(type, () => (pressedAt = performance.now()), true);
const pressed = () => performance.now() - pressedAt < 1000;

/** The phone's drawer is open over the screen */
const underDrawer = () => sidebarOpen.peek() && matchMedia(DRAWER_WIDTHS).matches;

interface Running {
  t: ViewTransition;
  clear(): void;
}
/** The transition under way, and what undoes its marks */
let running: Running | null = null;
/** From a transition's start until its change is made: what is asked meanwhile is part of that change, made at once */
let changing = false;
/** The part the transition under way moves (nav, swap) */
let movingPart: Part | null = null;

/** Whether `part` is moving in the transition under way (a screen drawn as it moves shows what it moves to) */
export const moving = (part: Part) => movingPart === part;

interface Change {
  /** Before the picture before: name what moves out */
  mark(): void;
  /** The change itself; its Promise is not waited for */
  update(): unknown;
  /** After it is drawn, before the picture after: name what moves in */
  after?(): void;
  /** At the end (or as another starts): every mark gone */
  clear(): void;
  /** Moves nothing of its own */
  still?: true;
}

/** One transition: the changes asked in this moment (the layers queued, then `c`) move together */
function run(c: Change | null) {
  const layers = takeLayers();
  const changes = c ? [...layers, c] : layers;
  if (!changes.length) return;
  if (changing || !canMove() || changes.every((x) => x.still)) {
    for (const x of changes) x.update();
    return;
  }
  // One at a time: the one under way ends where it was going, its marks gone, before this one marks its own
  if (running) {
    running.t.skipTransition();
    running.clear();
    running = null;
  }
  for (const x of changes) x.mark();
  const clear = () => {
    for (const x of changes) x.clear();
  };
  changing = true;
  const t = document.startViewTransition(async () => {
    try {
      for (const x of changes) void x.update();
      // What Preact draws after the change (in a microtask) is drawn once a task has passed
      await new Promise((r) => setTimeout(r));
      for (const x of changes) x.after?.();
    } finally {
      changing = false;
    }
  });
  const mine: Running = { t, clear };
  running = mine;
  // Done or skipped (another started, the page hidden): the change is made either way
  t.ready.catch(() => {});
  void t.finished
    .catch(() => {})
    .finally(() => {
      if (running !== mine) return;
      running = null;
      clear();
    });
}

const root = () => document.documentElement;

/** The part moves as `kind` does (styles.css reads these on <html>), in `way` */
function partChange(kind: 'nav' | 'swap', way: string, part: Part, update: () => unknown): Change {
  return {
    mark: () => {
      Object.assign(root().dataset, { motion: kind, motionWay: way, motionPart: part });
      movingPart = part;
    },
    update,
    clear: () => {
      const d = root().dataset;
      delete d.motion;
      delete d.motionWay;
      delete d.motionPart;
      movingPart = null;
    }
  };
}

/** A change that moves nothing of its own (layers told in the same moment still move) */
const still = (update: () => unknown): Change => ({ mark() {}, update, clear() {}, still: true });

/** The screen's part moving; under the phone's open drawer it changes at once, as the drawer closing over it moves */
const partMove = (kind: 'nav' | 'swap', way: string, part: Part, update: () => unknown) =>
  (part === 'main' || part === 'chat') && underDrawer() ? still(update) : partChange(kind, way, part, update);

/** Going in (forward) or back to a screen: what comes in moves from ahead (on a phone from the right edge) as what it replaces moves behind, Back the other way */
export const nav = (direction: 'forward' | 'back', part: Part, update: () => unknown) => run(partMove('nav', direction, part, update));

/** The latest choice whose swap waits for its selection to be drawn: an earlier one still waiting gives way to it */
let choice = 0;

/**
 * Another of the same level in the place of the one shown: the old fades out as the new fades in, toward the next in
 * the list. chosen: what shows the choice where it was made (a list's selection), outside the part: drawn at the press
 * (it must draw at once: flushSync), and the swap starts once that frame is painted, so the transition's picture
 * before never holds the press back
 */
export function swap(toward: Toward, part: Part, update: () => unknown, chosen?: () => void) {
  const change = partMove('swap', toward ?? 'none', part, update);
  if (!chosen) return run(change);
  chosen();
  if (change.still || !canMove()) return run(change);
  const mine = ++choice;
  // After the frame that draws the selection (its animation frame comes before its painting)
  requestAnimationFrame(() => setTimeout(() => mine === choice && run(change)));
}

/** Where `to` lies from `from` along a list running on `axis` (null: not both in it) */
export function towardIn(from: Element | null | undefined, to: Element | null | undefined, axis: 'x' | 'y'): Toward {
  if (!from || !to || from === to) return null;
  const after = !!(from.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING);
  return axis === 'y' ? (after ? 'down' : 'up') : after ? 'right' : 'left';
}

// ---- Names of single elements: a layer, the items of a reflow ----

let count = 0;
const names = new WeakMap<Element, string>();
function name(el: HTMLElement, kinds: string) {
  let n = names.get(el);
  if (!n) names.set(el, (n = `m${++count}`));
  el.style.viewTransitionName = n;
  el.style.viewTransitionClass = kinds;
}
function unname(el: HTMLElement) {
  el.style.viewTransitionName = '';
  el.style.viewTransitionClass = '';
}

/** Layers coming and going in this moment: they move together, with what else the moment changes */
interface LayerMove {
  el: HTMLElement;
  way: 'in' | 'out';
  look: Look;
  /** Shows a layer coming in (it is held unseen until then), or takes away one going (a copy, or the hold keeping it) */
  change(): void;
  /** One that gives way to another of its slot in the same moment (a placeholder to the dialog) changes at once */
  slot?: string;
}
let queued: LayerMove[] = [];

function takeLayers(): Change[] {
  const moves = queued;
  queued = [];
  const ins = new Set(moves.filter((m) => m.way === 'in' && m.slot).map((m) => m.slot));
  const outs = new Set(moves.filter((m) => m.way === 'out' && m.slot).map((m) => m.slot));
  return moves.map((m) => {
    const kinds = `layer ${m.look}`;
    if (m.slot && ins.has(m.slot) && outs.has(m.slot)) return still(m.change);
    return m.way === 'out'
      ? { mark: () => name(m.el, kinds), update: m.change, clear: () => unname(m.el) }
      : { mark() {}, update: m.change, after: () => name(m.el, kinds), clear: () => unname(m.el) };
  });
}

/**
 * A layer opening or closing over the screen (a dialog, a sheet, the drawer), told as it happens (as it is drawn or
 * goes): it grows and fades in, or comes in from its edge, and goes the same way backwards. A layer coming in is drawn
 * held unseen; `change` shows it. One going is held seen (a copy in its place, or kept where it was); `change` takes
 * it away. Layers told in the same moment, and a change asked in it, move as one. Only a press's (a key's, Back's)
 * layer moves: one that comes or goes of itself changes at once
 */
export function layer(way: 'in' | 'out', el: HTMLElement, look: Look, change: () => void, slot?: string) {
  if (changing || !canMove() || !pressed()) return change();
  if (!queued.length) queueMicrotask(() => run(null));
  queued.push({ el, way, look, change, slot });
}

/**
 * The same screen changing its layout (rows shown or hidden, an item added, moved or removed) by a press on `from`:
 * what stays moves to its new place, what comes or goes fades. The items are the elements marked data-reflow, in view
 * in the frame `from` is in (data-reflow-frame: where they scroll). The item pressed in shows as it is now, as it moves
 * (its control moves of its own: a switch's knob)
 */
export function reflow(from: Element | null | undefined, update: () => unknown) {
  const frame = from?.closest('[data-reflow-frame]');
  if (!frame) return run(still(update));
  const pressedItem = from?.closest('[data-reflow]');
  const named = new Set<HTMLElement>();
  const nameShown = () => {
    const box = frame.getBoundingClientRect();
    const top = Math.max(0, box.top);
    const bottom = Math.min(innerHeight, box.bottom);
    for (const el of frame.querySelectorAll<HTMLElement>('[data-reflow]')) {
      const r = el.getBoundingClientRect();
      if (r.height && r.bottom > top && r.top < bottom) {
        name(el, el === pressedItem ? 'reflow pressed' : 'reflow');
        named.add(el);
      }
    }
  };
  run({
    mark: nameShown,
    update,
    after: nameShown,
    clear: () => {
      for (const el of named) unname(el);
    }
  });
}
