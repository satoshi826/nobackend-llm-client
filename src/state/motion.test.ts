// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { layer, moving, nav, reflow, swap, towardIn } from './motion';

const media = (reduce: boolean) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce') ? reduce : false }));

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'startViewTransition');
  document.body.replaceChildren();
});

/** The changes of the transitions started, made or not yet */
let updates: Promise<unknown>[] = [];

/** A browser's view transitions, each held until ended: what was named and marked at each picture, then the end */
function fakeTransitions() {
  const pictures: string[] = [];
  const picture = (when: string) => {
    const d = document.documentElement.dataset;
    const named = [...document.querySelectorAll<HTMLElement>('*')].filter((el) => el.style.viewTransitionName).map((el) => `${el.id}:${el.style.viewTransitionClass}`);
    pictures.push(`${when} ${d.motion ?? '-'} ${d.motionWay ?? '-'} ${d.motionPart ?? '-'} [${named.join(' ')}]`);
  };
  const ends: (() => void)[] = [];
  let skipped = 0;
  const start = vi.fn((update: () => Promise<void>) => {
    picture('before');
    const updated = update().then(() => picture('after'));
    updates.push(updated);
    let end = () => {};
    const finished = new Promise<void>((r) => (end = r));
    const t = { ready: Promise.resolve(), updateCallbackDone: updated, finished, skipTransition: () => (skipped++, end()) };
    ends.push(() => end());
    return t;
  });
  Object.defineProperty(document, 'startViewTransition', { value: start, configurable: true });
  return { start, pictures, end: () => ends.shift()?.(), skipped: () => skipped };
}

/** Until what was asked has started (a layer starts in a microtask) and every change started is made, however slow the machine */
const settle = async () => {
  await new Promise((r) => setTimeout(r));
  await Promise.all(updates);
  updates = [];
};
/** The user presses something */
const press = () => dispatchEvent(new Event('pointerdown'));

function box(id: string, rect = { top: 0, bottom: 40, height: 40 }) {
  const el = document.createElement('div');
  el.id = id;
  el.getBoundingClientRect = () => ({ ...rect, left: 0, right: 100, width: 100, x: 0, y: rect.top, toJSON: () => ({}) });
  return el;
}

describe('motion', () => {
  it('makes the change at once where the browser has no view transitions', () => {
    media(false);
    const update = vi.fn();
    nav('forward', 'settings', update);
    expect(update).toHaveBeenCalledOnce();
  });

  it('makes the change at once under reduced motion', () => {
    media(true);
    const { start } = fakeTransitions();
    const update = vi.fn();
    swap('down', 'settings', update);
    expect(update).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
  });

  it('marks the kind, its way and the part before the picture before, and clears them at the end', async () => {
    media(false);
    const { pictures, end } = fakeTransitions();
    const update = vi.fn();
    nav('back', 'settings', update);
    expect(moving('settings')).toBe(true);
    await settle();
    expect(pictures).toEqual(['before nav back settings []', 'after nav back settings []']);
    end();
    await vi.waitFor(() => expect(document.documentElement.dataset.motion).toBeUndefined());
    expect(update).toHaveBeenCalledOnce();
    expect(moving('settings')).toBe(false);
  });

  it('draws the choice at the press and starts the swap once that frame is drawn; a later choice takes the place of one still waiting', async () => {
    media(false);
    const { start, pictures } = fakeTransitions();
    const made: string[] = [];
    swap('down', 'settings', () => made.push('first'), () => made.push('first chosen'));
    swap('up', 'settings', () => made.push('second'), () => made.push('second chosen'));
    expect(made).toEqual(['first chosen', 'second chosen']);
    expect(start).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    await settle();
    expect(made).toEqual(['first chosen', 'second chosen', 'second']);
    expect(pictures).toEqual(['before swap up settings []', 'after swap up settings []']);
  });

  it('makes a choice and its change at once when nothing moves', () => {
    media(true);
    const made: string[] = [];
    swap('down', 'settings', () => made.push('change'), () => made.push('chosen'));
    expect(made).toEqual(['chosen', 'change']);
  });

  it('ends the transition under way, and its marks, before another starts', async () => {
    media(false);
    const { pictures, skipped } = fakeTransitions();
    swap('down', 'settings', () => {});
    await settle();
    swap(null, 'chat', () => {});
    await settle();
    expect(skipped()).toBe(1);
    expect(pictures.at(-1)).toBe('after swap none chat []');
  });

  it('makes a change asked while another is made at once, as part of it', async () => {
    media(false);
    const { start } = fakeTransitions();
    const inner = vi.fn();
    swap('up', 'settings', () => nav('forward', 'preview', inner));
    await settle();
    expect(inner).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledOnce();
  });

  it('moves the layers told in one moment together: one going named before, one coming named after it is shown', async () => {
    media(false);
    const { start, pictures } = fakeTransitions();
    const going = box('going');
    const coming = box('coming');
    document.body.append(going, coming);
    coming.dataset.motionHold = '';
    press();
    layer('out', going, 'drawer', () => going.remove());
    layer('in', coming, 'sheet', () => delete coming.dataset.motionHold);
    await settle();
    expect(start).toHaveBeenCalledOnce();
    expect(pictures).toEqual(['before - - - [going:layer drawer]', 'after - - - [coming:layer sheet]']);
    expect(coming.dataset.motionHold).toBeUndefined();
  });

  it('does not move a layer that comes of itself, not as the user pressed something', async () => {
    media(false);
    const { start } = fakeTransitions();
    const shown = vi.fn();
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 5000);
    layer('in', box('asked'), 'dialog', shown);
    vi.restoreAllMocks();
    await settle();
    expect(start).not.toHaveBeenCalled();
    expect(shown).toHaveBeenCalledOnce();
  });

  it('does not move a layer that takes the place of another of its slot in the same moment', async () => {
    media(false);
    const { start } = fakeTransitions();
    const placeholder = box('placeholder');
    const dialog = box('dialog');
    document.body.append(placeholder, dialog);
    const gone = vi.fn();
    press();
    layer('out', placeholder, 'sheet', gone, 'dialog');
    layer('in', dialog, 'sheet', () => {}, 'dialog');
    await settle();
    expect(start).not.toHaveBeenCalled();
    expect(gone).toHaveBeenCalledOnce();
  });

  it('names the items of a reflow in view, the one pressed apart, and new ones after the change', async () => {
    media(false);
    const { pictures, end } = fakeTransitions();
    const frame = box('frame', { top: 0, bottom: 100, height: 100 });
    frame.dataset.reflowFrame = '';
    const a = box('a');
    const b = box('b', { top: 40, bottom: 80, height: 40 });
    const far = box('far', { top: 900, bottom: 940, height: 40 });
    for (const x of [a, b, far]) x.dataset.reflow = '';
    frame.append(a, b, far);
    document.body.append(frame);
    const c = box('c', { top: 80, bottom: 120, height: 40 });
    c.dataset.reflow = '';
    reflow(a, () => frame.insertBefore(c, far));
    await settle();
    expect(pictures).toEqual(['before - - - [a:reflow pressed b:reflow]', 'after - - - [a:reflow pressed b:reflow c:reflow]']);
    end();
    await vi.waitFor(() => expect(c.style.viewTransitionName).toBe(''));
  });

  it('finds where an item lies from another along its list', () => {
    const list = document.createElement('ul');
    const [x, y] = [document.createElement('li'), document.createElement('li')];
    list.append(x, y);
    expect(towardIn(x, y, 'y')).toBe('down');
    expect(towardIn(y, x, 'y')).toBe('up');
    expect(towardIn(y, x, 'x')).toBe('left');
    expect(towardIn(null, x, 'y')).toBeNull();
  });
});
