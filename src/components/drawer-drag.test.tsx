// @vitest-environment jsdom
// The phone's drawer follows a finger: what a swipe is (its axis, where it starts, what it starts on) and where the
// drawer settles when it is let go
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render } from 'preact';
import { useRef } from 'preact/hooks';
import { act } from 'preact/test-utils';
import { axisOf, EDGE, FLICK, LONG_PRESS, ownedByContent, settlesOpen, SLOP, speedOf, useDrawerDrag, zoneOf } from './drawer-drag';
import { sidebarOpen } from '../state/screen/ui';

describe('the decisions', () => {
  it('decides the axis once the finger has gone SLOP px, by the larger of the two moves', () => {
    expect(axisOf(SLOP - 1, 0)).toBe(null);
    expect(axisOf(6, 6)).toBe(null);
    expect(axisOf(SLOP, 0)).toBe('x');
    expect(axisOf(-12, 5)).toBe('x');
    expect(axisOf(5, -12)).toBe('y');
    // A move at 45° is not sideways: scrolling keeps it
    expect(axisOf(8, 8)).toBe('y');
  });

  it('settles open past half the width, unless a flick goes the other way', () => {
    expect(settlesOpen(150, 288, 0)).toBe(true);
    expect(settlesOpen(144, 288, 0)).toBe(true);
    expect(settlesOpen(143, 288, 0.1)).toBe(false);
    // A flick wins however far the drawer is out
    expect(settlesOpen(30, 288, FLICK)).toBe(true);
    expect(settlesOpen(250, 288, -FLICK)).toBe(false);
    expect(settlesOpen(250, 288, -FLICK + 0.01)).toBe(true);
  });

  it('measures the speed over the last 100 ms of moves', () => {
    expect(speedOf([])).toBe(0);
    expect(speedOf([{ x: 10, t: 0 }])).toBe(0);
    expect(speedOf([{ x: 0, t: 0 }, { x: 50, t: 100 }])).toBe(0.5);
    // A slow start does not count; a finger held still before it is lifted ends with no speed
    expect(speedOf([{ x: 0, t: 0 }, { x: 10, t: 400 }, { x: 40, t: 500 }])).toBeCloseTo(0.3);
    expect(speedOf([{ x: 0, t: 0 }, { x: 100, t: 50 }, { x: 100, t: 300 }])).toBe(0);
    expect(speedOf([{ x: 200, t: 0 }, { x: 160, t: 80 }])).toBe(-0.5);
  });
});

/** The drawer, its scrim and a main area holding a field, a code block that scrolls sideways and one that does not */
function page() {
  document.body.innerHTML = `
    <div id="scrim"></div>
    <aside id="drawer"><nav><button id="row">A conversation</button></nav></aside>
    <main><p id="text">An answer</p><pre id="wide" style="overflow-x: auto"><code>a long line</code></pre><pre id="short" style="overflow-x: auto"><code>x</code></pre><div id="chart" style="touch-action: none"><span id="bar"></span></div><textarea id="field"></textarea></main>
    <div id="outside"></div>`;
  const wide = document.getElementById('wide')!;
  Object.defineProperties(wide, { scrollWidth: { value: 900 }, clientWidth: { value: 300 } });
  return (id: string) => document.getElementById(id)!;
}

afterEach(() => {
  document.body.replaceChildren();
  getSelection()?.removeAllRanges();
});

describe('where a swipe starts', () => {
  it('opens from the main area away from the left edge, and closes from the drawer or its scrim', () => {
    const $ = page();
    const [drawer, scrim, main] = [$('drawer'), $('scrim'), document.querySelector('main')!];
    expect(zoneOf($('text'), 100, false, drawer, null)).toBe(main);
    expect(zoneOf($('text'), EDGE - 1, false, drawer, null)).toBe(null);
    expect(zoneOf($('outside'), 100, false, drawer, null)).toBe(null);
    expect(zoneOf($('row'), 100, false, drawer, null)).toBe(null);
    expect(zoneOf($('row'), 100, true, drawer, scrim)).toBe(drawer);
    expect(zoneOf(scrim, 320, true, drawer, scrim)).toBe(scrim);
    expect(zoneOf($('text'), 100, true, drawer, scrim)).toBe(null);
  });

  it('leaves to the content a field, selected text, what takes moves itself and what scrolls sideways', () => {
    const $ = page();
    const main = document.querySelector('main')!;
    expect(ownedByContent($('text'), main)).toBe(false);
    expect(ownedByContent($('short').firstElementChild!, main)).toBe(false);
    expect(ownedByContent($('wide').firstElementChild!, main)).toBe(true);
    expect(ownedByContent($('bar'), main)).toBe(true);
    expect(ownedByContent($('field'), main)).toBe(true);
    getSelection()!.selectAllChildren($('text'));
    expect(ownedByContent($('text'), main)).toBe(true);
    expect(ownedByContent($('short'), main)).toBe(false);
  });
});

describe('the drawer under a finger', () => {
  const WIDTH = 288;
  let drawer: HTMLElement;
  let t = 0;

  function Drawer() {
    const ref = useRef<HTMLElement>(null);
    const scrim = useRef<HTMLDivElement>(null);
    useDrawerDrag(ref, scrim, true);
    const open = sidebarOpen.value;
    return (
      <>
        {open && <div ref={scrim} id="scrim" />}
        <aside ref={ref} id="drawer" class={open ? 'is-open' : ''}>
          <button id="row">A conversation</button>
        </aside>
        <main>
          <p id="text">An answer</p>
        </main>
      </>
    );
  }

  /** A touch event at x, y, `ms` after the last */
  function touch(type: string, target: Element, x: number, y = 300, ms = 16) {
    t += ms;
    const e = new PointerEvent(type, { bubbles: true, pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: x, clientY: y });
    Object.defineProperty(e, 'timeStamp', { value: t });
    act(() => void target.dispatchEvent(e));
  }

  /** A finger from (x, y) through each of `xs`, `ms` apart, lifted at the last */
  function swipe(target: Element, x: number, xs: number[], { y = 300, ys = xs.map((): number => y), ms = 16, lift = true }: { y?: number; ys?: number[]; ms?: number; lift?: boolean } = {}) {
    touch('pointerdown', target, x, y, 0);
    xs.forEach((nx, i) => touch('pointermove', target, nx, ys[i], ms));
    if (lift) touch('pointerup', target, xs.at(-1) ?? x, ys.at(-1) ?? y, 0);
  }

  const shown = () => drawer.style.translate;
  const $ = (id: string) => document.getElementById(id)!;

  beforeEach(() => {
    sidebarOpen.value = false;
    act(() => render(<Drawer />, document.body));
    drawer = $('drawer');
    // Where the drawer is drawn now: out by its translate, else by its class (jsdom lays nothing out)
    drawer.getBoundingClientRect = () => {
      const moved = /^(-?[\d.]+)px/.exec(drawer.style.translate);
      const right = moved ? WIDTH + Number(moved[1]) : drawer.classList.contains('is-open') ? WIDTH : 0;
      return { left: right - WIDTH, right, width: WIDTH, top: 0, bottom: 800, height: 800, x: right - WIDTH, y: 0, toJSON: () => ({}) };
    };
  });

  afterEach(() => {
    act(() => render(null, document.body));
    sidebarOpen.value = false;
  });

  it('follows a slow swipe to the right on the main area, and opens past half', () => {
    swipe($('text'), 60, [72, 100, 140, 180, 220], { ms: 200, lift: false });
    // Followed from where the axis was decided
    expect(shown()).toBe(`${220 - 72 - WIDTH}px`);
    expect(drawer.style.transition).toBe('none');
    touch('pointerup', $('text'), 220, 300, 200);
    expect(sidebarOpen.value).toBe(true);
    // Its class moves the rest of the way
    expect(shown()).toBe('');
    expect(drawer.style.transition).toBe('');
  });

  it('goes back when let go slowly before half, and opens on a flick however short', () => {
    swipe($('text'), 60, [72, 100, 150], { ms: 200 });
    expect(sidebarOpen.value).toBe(false);
    expect(shown()).toBe('');
    swipe($('text'), 60, [72, 90, 110], { ms: 16 });
    expect(sidebarOpen.value).toBe(true);
  });

  it('opens on a flick a busy page is told as one move', () => {
    swipe($('text'), 60, [130], { ms: 50 });
    expect(sidebarOpen.value).toBe(true);
  });

  it('takes nothing that starts up or down, at the left edge, to the left, or after a long press', () => {
    swipe($('text'), 100, [104, 110, 140, 300], { ys: [310, 330, 360, 380] });
    swipe($('text'), EDGE - 4, [40, 100, 200]);
    swipe($('text'), 200, [188, 150, 100]);
    touch('pointerdown', $('text'), 100);
    touch('pointermove', $('text'), 100, 300, LONG_PRESS + 10);
    touch('pointermove', $('text'), 130, 300);
    touch('pointermove', $('text'), 280, 300);
    touch('pointerup', $('text'), 280, 300);
    expect(sidebarOpen.value).toBe(false);
    expect(shown()).toBe('');
  });

  it('closes on a drag to the left on the drawer or on its scrim, and goes back when the browser takes the touch', () => {
    act(() => void (sidebarOpen.value = true));
    swipe($('row'), 200, [188, 100, 20], { ms: 200 });
    expect(sidebarOpen.value).toBe(false);
    act(() => void (sidebarOpen.value = true));
    swipe($('scrim'), 330, [318, 300, 280], { ms: 16 });
    expect(sidebarOpen.value).toBe(false);
    act(() => void (sidebarOpen.value = true));
    swipe($('row'), 200, [188, 100, 40], { ms: 200, lift: false });
    expect(shown()).toBe(`${40 - 188}px`);
    touch('pointercancel', $('row'), 40);
    expect(sidebarOpen.value).toBe(true);
    expect(shown()).toBe('');
  });
});
