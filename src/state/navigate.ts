// A screen the user goes to (forward) or comes back from (back) moves as screens do in a phone's app: with the View
// Transitions API, which pictures the page before and after the change and animates between the two (styles.css,
// "nav"). Only the part that changes moves (the Files tab's pane, the preview, Settings' page); the rest changes at
// once. Only for what the user navigates (a press, Back), never for a streaming answer or typing; none under reduced
// motion, and none where the browser has no view transitions: the change is then made at once.
// On a phone, a screen chosen in the drawer (the chat list) comes out from under its slide (Sidebar), and another
// conversation has its own fade (ChatView, "switch"): both draw while what was chosen loads, which a picture taken
// once it is drawn cannot
import { DRAWER_WIDTHS, sidebarOpen } from './ui';

export type Direction = 'forward' | 'back';
/** Each is a class of the element that moves (styles.css, nav-<part>) */
export type Part = 'main' | 'preview' | 'settings';

/** How long the change may take to be drawn before the picture after it is taken (a folder read, say) */
const WAIT = 150;

const animates = (part: Part) =>
  typeof document !== 'undefined' &&
  typeof document.startViewTransition === 'function' &&
  !matchMedia('(prefers-reduced-motion: reduce)').matches &&
  document.visibilityState === 'visible' &&
  (part !== 'main' || mainMoves());

/**
 * The main pane moves from the Files tab's (another folder, Back out of it): a chat or the Files tab coming in from
 * a chat changes at once, as the sidebar's tabs do, with no wait for the conversation. Chosen in a phone's drawer, the
 * pane under it is left to the drawer's slide
 */
const mainMoves = () => !!document.querySelector('.nav-main') && !(sidebarOpen.peek() && matchMedia(DRAWER_WIDTHS).matches);

/** The latest transition: the styles' marks are its until it ends */
let latest = 0;

/** Make the change `update` makes (state: what shows follows it) as `part` moving in `direction` */
export function navigate(direction: Direction, part: Part, update: () => unknown) {
  if (!animates(part)) return void update();
  const root = document.documentElement;
  const n = ++latest;
  root.dataset.nav = direction;
  root.dataset.navPart = part;
  const t = document.startViewTransition(async () => {
    await Promise.race([update(), new Promise((r) => setTimeout(r, WAIT))]);
    // What Preact draws after the change (in a microtask) is drawn once a task has passed
    await new Promise((r) => setTimeout(r));
  });
  // Done or skipped (another one started, the page hidden): the change is made either way
  t.ready.catch(() => {});
  void t.finished
    .catch(() => {})
    .finally(() => {
      if (n !== latest) return;
      delete root.dataset.nav;
      delete root.dataset.navPart;
    });
}
