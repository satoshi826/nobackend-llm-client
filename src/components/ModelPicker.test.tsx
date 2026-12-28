// @vitest-environment jsdom
// The model list: ↑↓ move between rows (Tab still goes through every control), and a row makes its details part only
// once they are first opened
import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { keyInfos } from '../state/keys';
import { models } from '../state/models';
import { DEFAULT_SETTINGS, settings } from '../state/settings';
import { EMPTY_KEY_STATUS } from '../lib/keys/accounts';
import { setLang } from '../lib/i18n';
import type { ModelInfo } from '../lib/providers/types';
import { ModelPicker } from './ModelPicker';

// jsdom has no IntersectionObserver (the list draws in batches with one)
class NoObserver {
  observe() {}
  disconnect() {}
  unobserve() {}
}
const model = (id: string, description?: string): ModelInfo => ({ providerId: 'venice', id, name: `Model ${id}`, description, capabilities: {}, source: 'fetched' });

let box: HTMLDivElement;
beforeAll(async () => {
  vi.stubGlobal('IntersectionObserver', NoObserver);
  globalThis.requestAnimationFrame ??= (f: FrameRequestCallback) => window.setTimeout(() => f(performance.now()), 16);
  setLang('en');
  keyInfos.value = { venice: { ...EMPTY_KEY_STATUS, present: true } };
  settings.value = { ...DEFAULT_SETTINGS, enabledProviders: ['venice'], modelFilters: [] };
  models.value = [model('a', 'Says what a does.'), { ...model('b'), pricing: { inputPerMTok: 1, outputPerMTok: 2, currency: 'USD' } }, model('c', 'Says what c does.')];
  box = document.createElement('div');
  document.body.append(box);
  await act(() => render(<ModelPicker />, box));
});
afterAll(() => render(null, box));

const press = (key: string) => act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
/** The name of the row holding the focus */
const focused = () => document.activeElement?.closest('li')?.querySelector('[data-pick] span')?.textContent;

describe('the model list', () => {
  it('moves the focus between rows with ↑↓, from the search field in and back to it', async () => {
    const search = box.querySelector('input')!;
    search.focus();
    await press('ArrowUp');
    expect(document.activeElement).toBe(search);
    const seen: (string | undefined)[] = [];
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp']) {
      await press(key);
      seen.push(focused());
    }
    // The model in use comes first (under "Selected"), then the provider's list
    expect(seen).toEqual(['Model a', 'Model a', 'Model b', 'Model c', 'Model c', 'Model b']);
    // From another control of a row (its bookmark star), to the next row's button that picks
    box.querySelector<HTMLElement>('li:nth-child(2) [aria-label^="Bookmark"]')!.focus();
    await press('ArrowDown');
    expect(focused()).toBe('Model c');
    for (let i = 0; i < 3; i++) await press('ArrowUp');
    expect(focused()).toBe('Model a');
    await press('ArrowUp');
    expect(document.activeElement).toBe(search);
  });

  it('leaves the sort choice to its own arrow keys', async () => {
    const sort = box.querySelector('select')!;
    sort.focus();
    const e = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    sort.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(sort);
  });

  it('makes a row’s details part when they are first opened, then opens it', async () => {
    const row = (name: string) => [...box.querySelectorAll('li')].findLast((li) => li.querySelector('[data-pick] span')!.textContent === name)!;
    expect(box.querySelectorAll('li .collapse-grid')).toHaveLength(0);
    const toggle = row('Model a').querySelector<HTMLButtonElement>('[aria-label^="Details"]')!;
    await act(() => toggle.click());
    // Drawn closed first, so that opening it animates
    expect(row('Model a').querySelector('.collapse-grid')!.classList.contains('is-open')).toBe(false);
    await vi.waitFor(async () => {
      await act(async () => new Promise((r) => setTimeout(r, 20)));
      expect(row('Model a').querySelector('.collapse-grid')!.classList.contains('is-open')).toBe(true);
    });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(row('Model a').textContent).toContain('Says what a does.');
    await act(() => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    // The other rows still have none
    expect(box.querySelectorAll('li .collapse-grid')).toHaveLength(1);
    // One that says nothing of itself opens too: what its price and its badge mean, which their tooltips tell a pointer only
    await act(() => row('Model b').querySelector<HTMLButtonElement>('[aria-label^="Details"]')!.click());
    await vi.waitFor(async () => {
      await act(async () => new Promise((r) => setTimeout(r, 20)));
      expect(row('Model b').querySelector('.collapse-grid')!.textContent).toMatch(/Input \/ output per million tokens.*Retention depends on the provider/s);
    });
  });
});
