// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { navigate } from './navigate';

const media = (reduce: boolean) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce') ? reduce : false }));

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'startViewTransition');
});

/** A browser's view transitions, run at once: the change, then the end */
function fakeTransitions() {
  const marks: string[] = [];
  const start = vi.fn((update: () => Promise<void>) => {
    marks.push(`${document.documentElement.dataset.nav} ${document.documentElement.dataset.navPart}`);
    const updated = update();
    return { ready: Promise.resolve(), updateCallbackDone: updated, finished: updated };
  });
  Object.defineProperty(document, 'startViewTransition', { value: start, configurable: true });
  return { start, marks };
}

describe('navigate', () => {
  it('makes the change at once where the browser has no view transitions', () => {
    media(false);
    const update = vi.fn();
    navigate('forward', 'main', update);
    expect(update).toHaveBeenCalledOnce();
  });

  it('makes the change at once under reduced motion', () => {
    media(true);
    const { start } = fakeTransitions();
    const update = vi.fn();
    navigate('back', 'preview', update);
    expect(update).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
  });

  it('marks the direction and the part before the picture before, and clears them at the end', async () => {
    media(false);
    const { marks } = fakeTransitions();
    const update = vi.fn();
    navigate('back', 'settings', update);
    expect(marks).toEqual(['back settings']);
    await vi.waitFor(() => expect(document.documentElement.dataset.nav).toBeUndefined());
    expect(update).toHaveBeenCalledOnce();
    expect(document.documentElement.dataset.navPart).toBeUndefined();
  });
});
