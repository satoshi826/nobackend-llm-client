// @vitest-environment jsdom
// A lazy screen whose code arrives (preloaded) after it showed the loading state, but before its effect ran, shows
import { describe, expect, it } from 'vitest';
import { render } from 'preact';
import { lazyComponent, preloadLazyComponents } from './lazy';

const later = () => new Promise((r) => setTimeout(r, 100));

describe('lazyComponent', () => {
  it('shows the screen whose code arrives between its first drawing and its effect', async () => {
    const Screen = lazyComponent(() => Promise.resolve(() => <p>loaded</p>));
    const box = document.createElement('div');
    document.body.append(box);
    // Drawn without act, so its effect waits for the next paint
    render(<Screen />, box);
    expect(box.textContent).toBe('');
    window.requestIdleCallback = ((cb: IdleRequestCallback) => (cb({} as IdleDeadline), 0)) as typeof requestIdleCallback;
    preloadLazyComponents();
    await later();
    expect(box.textContent).toBe('loaded');
  });
});
