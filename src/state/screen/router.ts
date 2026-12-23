// URL hash routes (#/c/<id> for conversations, #/files/… for the Files tab, #/f/<id> for a file in the preview, ...).
// Features register theirs, so restoring the page after a reload does not need to know every kind of screen.
import { batch, effect, signal } from '@preact/signals';
import { fieldsOf } from '../../lib/parse';
import { DRAWER_WIDTHS, sidebarFolded, sidebarOpen } from './ui';
import { nav } from './motion';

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

/**
 * On a phone the chat list (the sidebar's drawer) is a place of its own under the screen's, as in a phone's own apps:
 * Back from a conversation or the Files tab shows it, and Back from it leaves the app. True while the history is on
 * it; leaving it (a conversation chosen, the drawer closed) pushes the screen's place again
 */
export const atList = signal(false);
const isPhone = () => typeof matchMedia === 'function' && matchMedia(DRAWER_WIDTHS).matches;

/** What the app keeps on a place in the history: how many layers it is above the screen's, and whether it is the chat list or a screen's place above it */
function placeOf(state: unknown) {
  const f = fieldsOf(state);
  const n = f.layer;
  return { depth: typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : 0, list: f.list === true, overList: f.overList === true };
}
const depth = () => placeOf(history.state).depth;
/** A screen's new place: above the chat list when the one it leaves is */
const screenPlace = () => (placeOf(history.state).overList || atList.peek() ? { overList: true } : null);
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
      // The chat list closed: the screen takes a place above it again
      if (atList.peek() && !sidebarOpen.peek()) pushScreen = true;
      // A new place of the screen's goes right above its own: back down to it first. Else back over places whose layer is gone
      const d = depth();
      if (pushScreen && d) await go(-d);
      else if (d > layers.length) await go(layers.length - d);
      // Not moved (no such place): this one is taken as the deepest it can be
      if (depth() > (pushScreen ? 0 : layers.length)) history.replaceState({ ...fieldsOf(history.state), layer: pushScreen ? 0 : layers.length }, '', location.href);
      if (pushScreen) {
        const place = screenPlace();
        pushScreen = false;
        atList.value = false;
        history.pushState(place, '', addressOf(screen));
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

/** Whether a layer (a dialog, a menu, the preview) is open over the screen and the phone's drawer, the drawer itself not counted */
export const layerOverDrawer = () => layers.length > (sidebarOpen.peek() && !atList.peek() && (isPhone() || sidebarFolded.peek()) ? 1 : 0);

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

/**
 * A new place the browser's Back returns from (e.g. a folder opened in the Files tab), not a change of the current one.
 * From the chat list, the place pushed as it closes is this one
 */
export function pushHash(next: string) {
  if (screen === next) return;
  screen = next;
  if (atList.peek()) return setHash(next);
  if (busy || depth()) {
    pushScreen = true;
    return schedule();
  }
  history.pushState(screenPlace(), '', addressOf(next));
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
  pushScreen = false;
  // Back to the chat list: the screen stays under it, and the list's place takes its address
  if (placeOf(history.state).list && isPhone()) {
    batch(() => {
      atList.value = true;
      sidebarOpen.value = true;
    });
    return schedule();
  }
  // Another place of the screen's (Forward from the chat list closes it)
  if (atList.peek())
    batch(() => {
      atList.value = false;
      sidebarOpen.value = false;
    });
  screen = location.hash;
  // Another screen moves back (Forward, which only a desktop browser has, moves the same way)
  nav('back', 'main', () => restoreRoute(location.hash));
}

// The chat list closed (a conversation chosen, a press beside it): the screen takes its place above it
effect(() => {
  if (!sidebarOpen.value && atList.peek()) schedule();
});

/**
 * Loaded on a layer's place (a reload): back down to the screen's, which takes that place's address, so the app opens
 * what it showed (a file in the preview, over its folder) and no place is left whose layer is gone
 */
async function start() {
  const d = depth();
  if (d) {
    const at = location.hash;
    busy = true;
    try {
      await go(-d);
      history.replaceState(placeOf(history.state).overList ? { overList: true } : null, '', addressOf(at));
    } finally {
      busy = false;
    }
  }
  screen = location.hash;
  // On a phone, the chat list under the screen (opened on the list: the screen above it, as the app starts on the screen)
  if (!isPhone()) return;
  const place = placeOf(history.state);
  if (place.overList) return;
  if (!place.list) history.replaceState({ list: true }, '', addressOf(screen));
  history.pushState({ overList: true }, '', addressOf(screen));
}

// Back and Forward open what the hash they land on names (tests run without a window)
if (typeof window !== 'undefined') window.addEventListener('popstate', onPop);

/** Resolved once the address is the screen's, for the app to open what it names */
export const routerReady: Promise<void> = typeof window === 'undefined' ? Promise.resolve() : start();
