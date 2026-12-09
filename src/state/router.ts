// URL hash routes (#/c/<id> for conversations, #/files/… for the Files tab, #/f/<id> for a file in the preview, ...).
// Features register theirs, so restoring the page after a reload does not need to know every kind of screen.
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

export function setHash(next: string) {
  if (location.hash !== next) history.replaceState(null, '', next || withoutHash());
}

/** A new place the browser's Back returns from (e.g. a folder opened in the Files tab), not a change of the current one */
export function pushHash(next: string) {
  if (location.hash !== next) history.pushState(null, '', next || withoutHash());
}

/**
 * A layer over the screen (the preview). The screen's hash under it does not change while it is open; what it shows
 * with an address takes a place of its own above the screen's in the history (pushed once, then replaced), so Back
 * closes it, and landing on the screen's place leaves the screen as it was. at: the address while it is open
 */
let layer: { under: string; own: boolean; at: string; close(): void } | null = null;
/** Going back from the layer's place as it is closed: resolved once there */
let leaving: (() => void) | null = null;
/** Whether Back or Forward may take the layer away: at once, or once the user answers (guardLayer) */
let mayGo: () => boolean | Promise<boolean> = () => true;
/** A Back or Forward waits for that answer: another one meanwhile changes nothing (the answer acts where it lands) */
let asking = false;

/** Show a layer, or change what it shows: its address, or null for none (the screen's hash then) */
export function showLayer(hash: string | null, close: () => void) {
  layer ??= { under: location.hash, own: false, at: location.hash, close };
  if (layer.own) setHash(hash ?? layer.under);
  else if (hash && hash !== location.hash) {
    pushHash(hash);
    layer.own = true;
  }
  layer.at = location.hash;
}

/** Close the layer: back from its place in the history to the screen's; resolved once there */
export function hideLayer(): Promise<void> {
  const l = layer;
  layer = null;
  if (!l?.own) return Promise.resolve();
  return new Promise((done) => {
    leaving = done;
    history.back();
  });
}

/**
 * What Back and Forward ask before they take the layer away (changes it holds not saved): false keeps it, and its
 * address is put back in the history, so the address and the screen agree
 */
export function guardLayer(may: () => boolean | Promise<boolean>) {
  mayGo = may;
}

async function onPop() {
  const done = leaving;
  leaving = null;
  if (done) return done();
  // Back (or Forward) with the layer open closes it, once it may go; landing on the screen's own place changes nothing else
  const l = layer;
  if (l) {
    if (asking) return;
    let may = mayGo();
    if (may !== true) {
      asking = true;
      try {
        may = await may;
      } finally {
        asking = false;
      }
      if (layer !== l) return;
      // Kept: its place is pushed again (even with the screen's address), so the history and the screen agree
      if (!may) return history.pushState(null, '', l.at || withoutHash());
    }
    layer = null;
    l.close();
    if (location.hash === l.under) return;
  }
  void restoreRoute(location.hash);
}

// Back and Forward open what the hash they land on names (tests run without a window)
if (typeof window !== 'undefined') window.addEventListener('popstate', () => void onPop());
