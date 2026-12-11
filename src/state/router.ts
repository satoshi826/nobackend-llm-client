// URL hash routes (#/c/<id> for conversations, #/files/… for the Files tab, #/f/<id> for a file in the preview, ...).
// Features register theirs, so restoring the page after a reload does not need to know every kind of screen.
import { fieldsOf } from '../lib/parse';

export interface Route {
  pattern: RegExp;
  open(match: RegExpExecArray): Promise<void> | void;
}

const routes: Route[] = [];

export function registerRoute(r: Route) {
  routes.push(r);
}

/** Open whatever the hash names (pass the hash read before anything resets it) */
export async function restoreRoute(hash = location.hash) {
  for (const r of routes) {
    const m = r.pattern.exec(hash);
    if (m) {
      await r.open(m);
      return;
    }
  }
}

/** The address without its hash: the query stays (`?perf` keeps perf mode's own data) */
const withoutHash = () => location.pathname + location.search;
const addressOf = (hash: string) => hash || withoutHash();

/**
 * Layers over the screen (a dialog, a menu, the drawer, the preview): each takes one place of its own in the history,
 * above the screen's and those of the layers under it, so Back closes the topmost only. A layer closed any other way
 * (Esc, its button, a press beside it) goes back over its place. The history follows the stack a moment later and by
 * count, so a layer that gives way to another in the same moment (a menu opening a dialog) hands its place on. A
 * layer's place shows the address of the topmost layer at or under it that has one (a file in the preview), else the
 * screen's
 */
export interface Layer {
  readonly close: () => void;
  address: string | null;
}
const layers: Layer[] = [];

/** The screen's hash: what its own place in the history shows */
let screen = typeof location === 'undefined' ? '' : location.hash;
/** The screen moved to a new place while layers were over its own: that place is pushed once they are gone */
let pushScreen = false;

/** How many layers a place in the history is above the screen's (0: the screen's own) */
const depthOf = (state: unknown): number => {
  const n = fieldsOf(state).layer;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : 0;
};
const depth = () => depthOf(history.state);
/** The address of the place `d` layers above the screen's */
function addressAt(d: number): string {
  for (let i = d - 1; i >= 0; i--) {
    const a = layers[i]?.address;
    if (a) return a;
  }
  return screen;
}

/** The app moving through the history itself: its own popstate ends the move, and is not handled */
let moving: (() => void) | null = null;
function go(delta: number): Promise<void> {
  return new Promise((done) => {
    // A browser with no such place moves nowhere and sends nothing: the app goes on where it is
    const timer = setTimeout(() => moved(), 1000);
    const moved = () => {
      clearTimeout(timer);
      if (moving === moved) moving = null;
      done();
    };
    moving = moved;
    history.go(delta);
  });
}

let busy = false;
let again = false;
let timer: ReturnType<typeof setTimeout> | undefined;
/** Bring the history in line with the layers, once what happens in this moment has happened */
function schedule() {
  timer ??= setTimeout(() => {
    timer = undefined;
    void sync();
  });
}

async function sync() {
  if (busy) {
    again = true;
    return;
  }
  busy = true;
  try {
    do {
      again = false;
      // A new place of the screen's goes right above its own: back down to it first. Else back over places whose layer is gone
      const d = depth();
      if (pushScreen && d) await go(-d);
      else if (d > layers.length) await go(layers.length - d);
      // Not moved (no such place): this one is taken as the deepest it can be
      if (depth() > (pushScreen ? 0 : layers.length)) history.replaceState({ layer: pushScreen ? 0 : layers.length }, '', location.href);
      if (pushScreen) {
        pushScreen = false;
        history.pushState(null, '', addressOf(screen));
      }
      for (let n = depth(); n < layers.length; n++) history.pushState({ layer: n + 1 }, '', addressOf(addressAt(n + 1)));
      const at = addressAt(depth());
      if (location.hash !== at) history.replaceState(history.state, '', addressOf(at));
    } while (again);
  } finally {
    busy = false;
  }
}

/** A layer opened: it takes a place in the history. address: what it shows has one (#/f/<id>) */
export function openLayer(close: () => void, address: string | null = null): Layer {
  const l: Layer = { close, address };
  layers.push(l);
  schedule();
  return l;
}

/** What a layer shows changed its address (null: none) */
export function moveLayer(l: Layer, address: string | null) {
  if (l.address === address) return;
  l.address = address;
  schedule();
}

/** A layer closed (by Back or any other way): its place in the history goes */
export function closeLayer(l: Layer) {
  const i = layers.indexOf(l);
  if (i < 0) return;
  layers.splice(i, 1);
  schedule();
}

/** Close every layer, the topmost first (one may stay: it asks first) */
export function closeLayers() {
  for (const l of [...layers].reverse()) l.close();
}

/** Resolved once the history matches the layers open */
export async function historySettled(): Promise<void> {
  while (timer !== undefined || busy) await new Promise((r) => setTimeout(r, 10));
}

/** The screen shows another place: it takes the current one's address */
export function setHash(next: string) {
  screen = next;
  if (busy || depth()) return schedule();
  if (location.hash !== next) history.replaceState(history.state, '', addressOf(next));
}

/** A new place the browser's Back returns from (e.g. a folder opened in the Files tab), not a change of the current one */
export function pushHash(next: string) {
  if (screen === next) return;
  screen = next;
  if (busy || depth()) {
    pushScreen = true;
    return schedule();
  }
  history.pushState(null, '', addressOf(next));
}

function onPop() {
  if (moving) return moving();
  const top = layers.at(-1);
  // Back with layers open closes the topmost, if it goes (it may ask first, or stay): the history follows what it does
  if (top && depth() < layers.length) {
    top.close();
    return schedule();
  }
  // Forward onto the place of a layer gone, or with layers open: back to where things are
  if (depth() || layers.length) return schedule();
  // Another place of the screen's
  screen = location.hash;
  pushScreen = false;
  void restoreRoute(location.hash);
}

/**
 * Loaded on a layer's place (a reload): back down to the screen's, which takes that place's address, so the app opens
 * what it showed (a file in the preview, over its folder) and no place is left whose layer is gone
 */
async function start() {
  const d = depth();
  if (!d) return;
  const at = location.hash;
  busy = true;
  try {
    await go(-d);
    history.replaceState(null, '', addressOf(at));
  } finally {
    busy = false;
  }
  screen = location.hash;
}

// Back and Forward open what the hash they land on names (tests run without a window)
if (typeof window !== 'undefined') window.addEventListener('popstate', onPop);

/** Resolved once the address is the screen's, for the app to open what it names */
export const routerReady: Promise<void> = typeof window === 'undefined' ? Promise.resolve() : start();
