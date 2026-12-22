// The phone's drawer under a finger (src/components/drawer-drag.ts): a swipe to the right on the main area opens it,
// following the finger, and it settles by how far it is out or how fast it moved; a drag to the left closes it; what
// scrolls (the conversation up and down, a code block sideways) keeps its moves
import type { CDPSession, Page } from 'playwright';
import { back, drawerOpen, sidebar } from './back.ts';
import { addVenice, type Flow, moved, send, settled, until } from './helpers.ts';

type Point = { x: number; y: number };

declare global {
  interface Window {
    /** What a touch made by the page's own events was put down on */
    touched?: Element;
    /** The farthest the drawer came out while watched (farthest()) */
    farthest?: number;
    watching?: boolean;
  }
}

/**
 * A finger put down at `from` (unless down is false: it is there already), moved to `to` in `steps` even steps over
 * `ms`, and lifted (unless lift is false). In
 * Chromium it goes through the browser's own touch input, so touch-action, scrolling and the pointercancel a scroll
 * sends are real; elsewhere (WebKit has no way in) the page gets the pointer events a touch screen sends
 */
/** Each page's way into Chromium's input: one session, which keeps a touch down between calls */
const sessions = new WeakMap<Page, CDPSession>();

async function swipe(page: Page, from: Point, to: Point, { ms = 300, steps = 12, down = true, lift = true } = {}) {
  const at = (i: number) => ({ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps });
  if (page.context().browser()?.browserType().name() === 'chromium') {
    const cdp = sessions.get(page) ?? (await page.context().newCDPSession(page));
    sessions.set(page, cdp);
    // The times of the finger's moves, not of when a busy machine got to send them: the app measures its speed
    const start = Date.now();
    const timestamp = (i: number) => (start + (ms * i) / steps) / 1000;
    if (down) await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from], timestamp: timestamp(0) });
    for (let i = 1; i <= steps; i++) {
      await page.waitForTimeout(ms / steps);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [at(i)], timestamp: timestamp(i) });
    }
    if (lift) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], timestamp: timestamp(steps) });
    return;
  }
  await page.evaluate(
    async ({ points, ms, down, lift }) => {
      const [first] = points;
      if (!first) return;
      // Its events all go to what it was put down on, as a touch's do
      const w = window;
      if (down) w.touched = document.elementFromPoint(first.x, first.y) ?? document.body;
      const target = w.touched ?? document.body;
      const send = (type: string, p: Point) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'touch', isPrimary: true, pointerId: 7, clientX: p.x, clientY: p.y }));
      if (down) send('pointerdown', first);
      for (const p of points.slice(1)) {
        await new Promise((r) => setTimeout(r, ms / (points.length - 1)));
        send('pointermove', p);
      }
      if (lift) send('pointerup', points.at(-1) ?? first);
    },
    { points: Array.from({ length: steps + 1 }, (_, i) => at(i)), ms, down, lift }
  );
}

/**
 * A flick: 40 px a step, so its speed stays past the 0.3 px/ms that settles the drawer however slowly a busy machine
 * sends the steps (up to 100 ms apart); after the first step, which tells it from a scroll, it moves the drawer 80 px,
 * short of half
 */
const FLICK = { ms: 45, steps: 3 };

/** How far the drawer is out (its right edge, 0 when closed) */
const drawerOut = (page: Page) => sidebar(page).evaluate((el) => Math.round(el.getBoundingClientRect().right));

/** The farthest the drawer came out on any frame while `act` ran */
async function farthest(page: Page, act: () => Promise<unknown>): Promise<number> {
  await page.evaluate(() => {
    const aside = document.querySelector('aside[aria-label="Sidebar"]');
    const w = window;
    w.farthest = 0;
    w.watching = true;
    const look = () => {
      if (!w.watching) return;
      w.farthest = Math.max(w.farthest ?? 0, aside?.getBoundingClientRect().right ?? 0);
      requestAnimationFrame(look);
    };
    look();
  });
  await act();
  await moved(page);
  return page.evaluate(() => {
    const w = window;
    w.watching = false;
    return Math.round(w.farthest ?? 0);
  });
}

/** A point over the conversation's text (not over its code block), in the middle of the screen */
async function onText(page: Page): Promise<Point> {
  const p = await page.evaluate(() => {
    for (const li of document.querySelectorAll('[data-message-id] li')) {
      const r = li.getBoundingClientRect();
      if (r.top > 250 && r.bottom < 600) return { x: 80, y: Math.round(r.top + r.height / 2) };
    }
    return null;
  });
  if (!p) throw new Error('No line of the answer in the middle of the screen');
  return p;
}

export const drawerSwipe: Flow = {
  name: 'drawer-swipe',
  label:
    "on a phone, by touch: scrolling the conversation up and down and a wide code block sideways leaves the drawer where it is → a swipe to the right on the chat opens the drawer, which follows the finger, and Back closes it → let go slowly before half, it goes back; a flick opens it; a swipe at the screen's left edge does nothing → a drag to the left on it, or on the screen beside it, closes it → under reduced motion it settles at once",
  async run({ newContext, url }) {
    const page = await (await newContext({ phone: true })).newPage();
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(url);
    await addVenice(page);
    await send(page, '横長');
    await page.locator('[data-message-id] pre').waitFor();
    await settled(page);
    await moved(page);
    const chromium = page.context().browser()?.browserType().name() === 'chromium';
    const width = await sidebar(page).evaluate((el) => Math.round(el.getBoundingClientRect().width));

    // Up and down scrolls the conversation, and the drawer stays shut
    const scrolled = () => page.locator('.chat-scroll').evaluate((el) => el.scrollTop);
    const top = await scrolled();
    const start = await onText(page);
    if ((await farthest(page, () => swipe(page, { x: start.x + 6, y: 300 }, { x: start.x + 40, y: 650 }, { ms: 250 }))) > 0) throw new Error('A vertical scroll moved the drawer');
    if (chromium && (await scrolled()) >= top) throw new Error('A vertical swipe did not scroll the conversation');

    // A wide code block scrolls sideways, both ways, and the drawer stays shut
    const pre = page.locator('[data-message-id] pre').first();
    await pre.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await moved(page);
    const box = await pre.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, y: Math.round(r.top + r.height / 2), wide: el.scrollWidth > el.clientWidth };
    });
    if (!box.wide) throw new Error('The code block is not wider than the screen');
    const scrollLeft = () => pre.evaluate((el) => el.scrollLeft);
    if ((await farthest(page, () => swipe(page, { x: box.right - 20, y: box.y }, { x: box.left + 20, y: box.y }, { ms: 250 }))) > 0) throw new Error('A swipe to the left on the code block moved the drawer');
    const along = await scrollLeft();
    if (chromium && along <= 0) throw new Error('A swipe to the left did not scroll the code block');
    if ((await farthest(page, () => swipe(page, { x: box.left + 40, y: box.y }, { x: box.right - 20, y: box.y }, { ms: 250 }))) > 0) throw new Error('A swipe to the right on the code block opened the drawer');
    if (chromium && (await scrollLeft()) >= along) throw new Error('A swipe to the right did not scroll the code block back');
    if (await drawerOpen(page)) throw new Error('A swipe on the code block opened the drawer');
    await page.locator('.chat-scroll').evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
    await moved(page);

    // A swipe to the right on the chat: the drawer follows the finger, opens, and Back closes it
    const p = await onText(page);
    await swipe(page, p, { x: p.x + 150, y: p.y + 4 }, { ms: 500, lift: false });
    const following = await drawerOut(page);
    // Followed from where the swipe was told from a scroll (10 px in), give or take a step
    if (Math.abs(following - 140) > 16) throw new Error(`Mid-swipe the drawer was ${following} px out, not about 140`);
    await swipe(page, { x: p.x + 150, y: p.y + 4 }, { x: p.x + 200, y: p.y + 4 }, { ms: 200, steps: 4, down: false });
    await until('the drawer open after a swipe', () => drawerOpen(page));
    await moved(page);
    if ((await drawerOut(page)) !== width) throw new Error('The drawer did not settle all the way open');
    await back(page);
    await until('the drawer closed on Back', async () => !(await drawerOpen(page)));
    await moved(page);

    // Let go slowly before half, it goes back; a flick opens it however short; at the screen's edge nothing moves
    await swipe(page, p, { x: p.x + 100, y: p.y }, { ms: 700 });
    await moved(page);
    if ((await drawerOpen(page)) || (await drawerOut(page)) > 0) throw new Error('Let go before half, the drawer did not go back');
    await swipe(page, p, { x: p.x + 120, y: p.y }, FLICK);
    await until('the drawer open after a flick', () => drawerOpen(page));
    await moved(page);

    // A drag to the left on it closes it; so does one on the screen beside it
    await swipe(page, { x: 250, y: 400 }, { x: 40, y: 400 }, { ms: 500 });
    await until('the drawer closed by a drag', async () => !(await drawerOpen(page)));
    await moved(page);
    if ((await farthest(page, () => swipe(page, { x: 8, y: p.y }, { x: 260, y: p.y }, { ms: 300 }))) > 0) throw new Error("A swipe from the screen's edge moved the drawer");
    await swipe(page, p, { x: p.x + 120, y: p.y }, FLICK);
    await until('the drawer open after a flick', () => drawerOpen(page));
    await moved(page);
    await swipe(page, { x: 340, y: 500 }, { x: 220, y: 500 }, FLICK);
    await until('the drawer closed by a swipe beside it', async () => !(await drawerOpen(page)));
    await moved(page);

    // Under reduced motion the finger still moves it, and let go it is in place at once
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await swipe(page, p, { x: p.x + 200, y: p.y }, { ms: 500 });
    await until('the drawer open under reduced motion', () => drawerOpen(page));
    // No motion of any length (the one reduced motion leaves lasts 0.01 ms), and in place two frames later
    const placed = await sidebar(page).evaluate(async (el) => {
      const moving = el.getAnimations().some((a) => Number(a.effect?.getComputedTiming().duration ?? 0) > 1);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return moving ? -1 : Math.round(el.getBoundingClientRect().right);
    });
    if (placed !== width) throw new Error(placed < 0 ? 'Under reduced motion the drawer moved on its own after it was let go' : `Under reduced motion the drawer was ${placed} px out two frames after it was let go, not ${width}`);
    await page.close();
  }
};
