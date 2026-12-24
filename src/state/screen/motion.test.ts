// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { leave, moving, nav, reflow, swap, towardIn } from './motion';

const media = (reduce: boolean) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce') ? reduce : false }));

beforeEach(() => {
  vi.useFakeTimers();
  // A frame comes after the task that asked for it
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => setTimeout(() => f(performance.now())));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

/** Until the next frame has been drawn */
const frame = () => vi.advanceTimersByTimeAsync(5);

/** An element at `rect` on the page (jsdom lays nothing out) */
function box(tag: string, rect = { top: 0, height: 40 }, attrs: Record<string, string> = {}) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  let r = rect;
  el.getBoundingClientRect = () => ({ top: r.top, bottom: r.top + r.height, height: r.height, left: 0, right: 100, width: 100, x: 0, y: r.top, toJSON: () => ({}) });
  return Object.assign(el, { moveTo: (next: typeof rect) => (r = next) });
}

/** The copies leaving, by how they leave */
const copies = () => [...document.querySelectorAll<HTMLElement>('[data-motion-out]')].map((x) => x.dataset.motionOut);

describe('motion', () => {
  it('makes the change at once under reduced motion, leaving no copy', () => {
    media(true);
    document.body.append(box('div', undefined, { class: 'motion-settings' }));
    const update = vi.fn();
    nav('forward', 'settings', update);
    expect(update).toHaveBeenCalledOnce();
    expect(copies()).toEqual([]);
  });

  it('leaves a copy of the part where it was as the part changes at once, and moves the part drawn anew in from the next frame', async () => {
    media(false);
    const part = box('div', undefined, { class: 'motion-settings', id: 'page' });
    part.textContent = 'Before';
    document.body.append(part);
    nav('forward', 'settings', () => (part.textContent = 'After'));
    expect(part.textContent).toBe('After');
    const copy = document.querySelector<HTMLElement>('[data-motion-out]');
    expect(copy?.dataset.motionOut).toBe('nav-forward');
    expect(copy?.textContent).toBe('Before');
    // Nothing of it is found as the part: no id, no motion-* class; it takes no press and is not read
    expect(copy?.id).toBe('');
    expect(copy?.classList.contains('motion-settings')).toBe(false);
    expect(copy?.inert).toBe(true);
    expect(copy?.getAttribute('aria-hidden')).toBe('true');
    expect(moving('settings')).toBe(true);
    expect(part.dataset.motionIn).toBeUndefined();
    await frame();
    expect(part.dataset.motionIn).toBe('nav-forward');
    // Once it has moved, the copy is gone and the part is as it was
    copy?.dispatchEvent(new Event('animationend'));
    part.dispatchEvent(new Event('animationend'));
    expect(copies()).toEqual([]);
    expect(part.dataset.motionIn).toBeUndefined();
  });

  it('ends the motion under way before another starts', async () => {
    media(false);
    document.body.append(box('div', undefined, { class: 'motion-settings' }));
    swap('down', 'settings', () => {});
    swap('up', 'settings', () => {});
    expect(copies()).toEqual(['swap-up']);
    await frame();
    expect(document.querySelector<HTMLElement>('.motion-settings')?.dataset.motionIn).toBe('swap-up');
  });

  it('makes a change asked while another is made at once, as part of it', () => {
    media(false);
    document.body.append(box('div', undefined, { class: 'motion-settings' }), box('div', undefined, { class: 'motion-preview' }));
    const inner = vi.fn();
    swap('up', 'settings', () => nav('forward', 'preview', inner));
    expect(inner).toHaveBeenCalledOnce();
    expect(copies()).toEqual(['swap-up']);
  });

  it('draws the choice at the press and makes the change once that frame is drawn; a later choice takes the place of one still waiting', async () => {
    media(false);
    document.body.append(box('div', undefined, { class: 'motion-chat' }));
    const made: string[] = [];
    swap('down', 'chat', () => made.push('first'), () => made.push('first chosen'));
    swap('up', 'chat', () => made.push('second'), () => made.push('second chosen'));
    expect(made).toEqual(['first chosen', 'second chosen']);
    await vi.waitFor(() => expect(made).toEqual(['first chosen', 'second chosen', 'second']));
    expect(copies()).toEqual(['swap-up']);
  });

  it('makes a choice and its change at once when nothing moves', () => {
    media(true);
    const made: string[] = [];
    swap('down', 'settings', () => made.push('change'), () => made.push('chosen'));
    expect(made).toEqual(['chosen', 'change']);
  });

  it('copies what is in view as it shows, and keeps the place of what is out of view, empty', () => {
    media(false);
    const list = box('div', { top: 0, height: 800 });
    const shown = box('p', { top: 10, height: 40 }, { 'data-message-id': 'm1', role: 'listitem' });
    shown.textContent = 'In view';
    const far = box('p', { top: 5000, height: 60 });
    far.textContent = 'Out of view';
    const tick = Object.assign(box('input', { top: 60, height: 20 }, { type: 'checkbox', name: 'pick' }), { checked: true });
    list.append(shown, far, tick);
    document.body.append(list);
    leave(list, 'layer-dialog');
    const copy = document.querySelector<HTMLElement>('[data-motion-out]');
    const [p1, p2, input] = copy?.querySelectorAll<HTMLElement>(':scope > *') ?? [];
    expect(p1?.textContent).toBe('In view');
    expect(p1?.hasAttribute('data-message-id') || p1?.hasAttribute('role')).toBe(false);
    expect(p2?.textContent).toBe('');
    expect(p2?.style.getPropertyValue('height')).toBe('60px');
    // A tick shows as it is, and joins no group of the page's
    expect(input instanceof HTMLInputElement && input.checked).toBe(true);
    expect(input?.hasAttribute('name')).toBe(false);
    expect(copy?.style.position).toBe('fixed');
  });

  it('moves what stays from where it was, fades in what comes and leaves what goes where it was', async () => {
    media(false);
    const frameEl = box('div', { top: 0, height: 500 }, { 'data-reflow-frame': '' });
    const pressed = box('div', { top: 0, height: 40 }, { 'data-reflow': '' });
    const goes = box('div', { top: 40, height: 40 }, { 'data-reflow': '' });
    goes.textContent = 'Gone';
    const stays = box('div', { top: 80, height: 40 }, { 'data-reflow': '' });
    const inside = box('span', { top: 80, height: 20 }, { 'data-reflow': '' });
    stays.append(inside);
    frameEl.append(pressed, goes, stays);
    document.body.append(frameEl);
    const comes = box('div', { top: 40, height: 20 }, { 'data-reflow': '' });
    reflow(pressed, () => {
      goes.replaceWith(comes);
      stays.moveTo({ top: 60, height: 40 });
      inside.moveTo({ top: 60, height: 20 });
    });
    await frame();
    expect(stays.dataset.motionIn).toBe('reflow-move');
    expect(stays.style.getPropertyValue('--reflow-y')).toBe('20px');
    // One inside another moves with it
    expect(inside.dataset.motionIn).toBeUndefined();
    expect(pressed.dataset.motionIn).toBeUndefined();
    expect(comes.dataset.motionIn).toBe('reflow-in');
    expect(goes.isConnected && goes.dataset.motionOut).toBe('reflow-out');
    expect(goes.style.top).toBe('40px');
    stays.dispatchEvent(new Event('animationend'));
    expect(stays.style.getPropertyValue('--reflow-y')).toBe('');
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
