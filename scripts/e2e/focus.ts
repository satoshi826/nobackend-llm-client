// Keyboard focus checks for npm run e2e (run.ts): Tab, then Shift+Tab, through what a screen shows, at the desktop and
// the phone size. Every control that takes the focus must be in full view: not under something stuck or floating over
// its scrolling area (a sticky heading, the chat's header or input box, a dialog's bar) and not cut off at the area's
// edge. What is laid over a control inside its own area on purpose (a card's checkbox) is part of it.
import type { Page } from 'playwright';

declare global {
  interface Window {
    /** Where the focus walk began (focused, run in the page) */
    __focusStart?: Element;
  }
}

/** The size the page is left at after the check */
const WIDE = { width: 1280, height: 860 };
const SIZES = [WIDE, { width: 375, height: 812 }];
/** Presses a walk takes at most; it ends sooner when the focus comes back to where it started */
const MAX = 300;

interface Seen {
  /** The focus is back on the element the walk started from */
  again: boolean;
  name: string;
  /** What hides it, at each place that is hidden */
  by: string[];
}

/**
 * The focused element and what hides it, two frames on (what the focus scrolls at once has moved); run in the page.
 * start marks it as where the walk began
 */
async function focused(start: boolean): Promise<Seen | null> {
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const el = document.activeElement;
  if (start) window.__focusStart = el ?? undefined;
  // A frame is a document of its own (the key vault, the fetch page): its controls are its own matter
  if (!el || el === document.body || el.tagName === 'IFRAME') return null;
  const describe = (e: Element) => {
    const name = e.getAttribute('aria-label') || e.getAttribute('placeholder') || (e.textContent ?? '').trim().slice(0, 40);
    return `<${e.tagName.toLowerCase()}${e.getAttribute('role') ? ` role=${e.getAttribute('role')}` : ''}> "${name}"`;
  };
  const r = el.getBoundingClientRect();
  const seen: Seen = { again: !start && el === window.__focusStart, name: describe(el), by: [] };
  // Hidden on purpose (a file input behind its button)
  if (r.width <= 2 || r.height <= 2) return seen;
  // Where it can be seen at all: the viewport cut by every element around it that clips
  const clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight, by: 'the window' };
  for (let e = el.parentElement; e && e !== document.documentElement; e = e.parentElement) {
    const s = getComputedStyle(e);
    if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
    const b = e.getBoundingClientRect();
    const box = { left: b.left + e.clientLeft, top: b.top + e.clientTop, right: b.left + e.clientLeft + e.clientWidth, bottom: b.top + e.clientTop + e.clientHeight };
    if (box.left > clip.left || box.top > clip.top || box.right < clip.right || box.bottom < clip.bottom) {
      Object.assign(clip, { left: Math.max(clip.left, box.left), top: Math.max(clip.top, box.top), right: Math.min(clip.right, box.right), bottom: Math.min(clip.bottom, box.bottom) });
      clip.by = describe(e);
    }
  }
  // The area that scrolls it: what covers it from outside that area floats over it
  let area = el.parentElement;
  while (area && area !== document.documentElement && !/auto|scroll/.test(getComputedStyle(area).overflowY + getComputedStyle(area).overflowX)) area = area.parentElement;
  // The middle of each edge (corners may be rounded off) and the centre. A text area is scrolled to show its caret
  // only, so only its first line is looked at
  const x = (r.left + r.right) / 2;
  const y = (r.top + r.bottom) / 2;
  const points: [number, number][] =
    el.tagName === 'TEXTAREA'
      ? [[r.left + 4, r.top + Math.min(12, r.height / 2)], [x, r.top + Math.min(12, r.height / 2)], [r.right - 4, r.top + Math.min(12, r.height / 2)]]
      : [[x, r.top + 2], [x, r.bottom - 2], [r.left + 2, y], [r.right - 2, y], [x, y]];
  for (const [px, py] of points) {
    if (px < clip.left || py < clip.top || px > clip.right || py > clip.bottom) {
      seen.by.push(`cut off by ${clip.by}`);
      continue;
    }
    // Not the tooltip (it names the focused control), nor a line drawn on it (a selected tab's underline)
    const top = document.elementsFromPoint(px, py).find((e) => {
      if (e.closest('.tooltip')) return false;
      const b = e.getBoundingClientRect();
      return b.width > 4 && b.height > 4;
    });
    if (!top || el.contains(top) || top.contains(el)) continue;
    // The outermost element of what covers it that is placed (sticky, fixed, absolute) and does not hold the focus
    let cover = top;
    let position = '';
    for (let e: Element | null = top; e && e !== document.body && !e.contains(el); e = e.parentElement) {
      const p = getComputedStyle(e).position;
      if (p === 'sticky' || p === 'fixed' || p === 'absolute') {
        cover = e;
        position = p;
      }
    }
    const outside = !!area && !area.contains(top);
    if (outside || position === 'sticky' || position === 'fixed') seen.by.push(`under ${describe(cover)}${position ? ` (${position})` : ''}`);
  }
  seen.by = [...new Set(seen.by)];
  return seen;
}

/** Waits until what holds the focus has not scrolled for a while (a smooth scroll takes a few hundred ms), 1 s at most */
const steady = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => {
        const end = performance.now() + 1000;
        let last = '';
        let same = 0;
        const frame = () => {
          const at: number[] = [];
          for (let e = document.activeElement; e; e = e.parentElement) at.push(e.scrollTop, e.scrollLeft);
          const now = at.join();
          same = now === last ? same + 1 : 0;
          last = now;
          if (same >= 10 || performance.now() > end) done();
          else requestAnimationFrame(frame);
        };
        frame();
      })
  );

/** One walk from where the focus is; returns a line for each control found hidden */
async function walk(page: Page, back: boolean): Promise<string[]> {
  const found = new Map<string, string>();
  let started = false;
  for (let i = 0; i < MAX; i++) {
    await page.keyboard.press(back ? 'Shift+Tab' : 'Tab');
    let seen = await page.evaluate(focused, !started);
    // Hidden, perhaps only until a smooth scroll ends: looked at again once nothing moves
    if (seen?.by.length) {
      await steady(page);
      seen = await page.evaluate(focused, !started);
    }
    if (!seen) continue;
    if (seen.again) break;
    started = true;
    if (seen.by.length) found.set(seen.name, seen.by.join(', '));
  }
  return [...found].map(([name, by]) => `${name} ${by} (${back ? 'Shift+Tab' : 'Tab'})`);
}

/** Problems on the screen at each size; the page is back at the desktop size after */
export async function checkFocus(page: Page, screen: string): Promise<string[]> {
  const problems: string[] = [];
  // Off any tooltip
  await page.mouse.move(0, 0);
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await steady(page);
    for (const back of [false, true]) for (const p of await walk(page, back)) problems.push(`${p} (${screen}, ${size.width} px)`);
  }
  await page.setViewportSize(WIDE);
  return problems;
}
