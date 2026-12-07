// @vitest-environment jsdom
// A lazy screen shows nothing while its code is quick to come, its placeholder past PLACEHOLDER_MS, and itself in the
// placeholder's place once its code is there; one whose code arrives (preloaded) after it was first drawn, but before
// its effect ran, shows too
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, type ComponentType } from 'preact';
import { act } from 'preact/test-utils';
import { lazyComponent, preloadLazyComponents } from './lazy';
import { PLACEHOLDER_MS } from './ui';

const later = () => new Promise((r) => setTimeout(r, 100));
/** Lets the promises of a load that was just resolved run (the code, then the screen drawn again) */
const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
const Waiting = ({ name }: { name: string }) => <p>placeholder of {name}</p>;

function mount() {
  const box = document.createElement('div');
  document.body.append(box);
  return box;
}

describe('lazyComponent', () => {
  afterEach(() => vi.useRealTimers());

  it('shows its placeholder only past PLACEHOLDER_MS, with its props, and the screen in its place when the code arrives', async () => {
    vi.useFakeTimers();
    let arrive!: (c: ComponentType<{ name: string }>) => void;
    const Screen = lazyComponent<{ name: string }>(() => new Promise((r) => (arrive = r)), { placeholder: Waiting });
    const box = mount();
    act(() => render(<Screen name="files" />, box));
    expect(box.textContent).toBe('');
    act(() => void vi.advanceTimersByTime(PLACEHOLDER_MS - 1));
    expect(box.textContent).toBe('');
    act(() => void vi.advanceTimersByTime(1));
    expect(box.textContent).toBe('placeholder of files');
    await act(async () => {
      arrive(({ name }) => <p>{name}</p>);
      await settle();
    });
    expect(box.textContent).toBe('files');
  });

  it('never shows the placeholder of a screen whose code comes sooner', async () => {
    vi.useFakeTimers();
    let arrive!: (c: ComponentType) => void;
    const Screen = lazyComponent(() => new Promise<ComponentType>((r) => (arrive = r)), { placeholder: () => <p>placeholder</p> });
    const box = mount();
    act(() => render(<Screen />, box));
    act(() => void vi.advanceTimersByTime(PLACEHOLDER_MS / 2));
    await act(async () => {
      arrive(() => <p>loaded</p>);
      await settle();
    });
    expect(box.textContent).toBe('loaded');
    act(() => void vi.advanceTimersByTime(PLACEHOLDER_MS));
    expect(box.textContent).toBe('loaded');
  });

  it('shows the screen whose code arrives between its first drawing and its effect', async () => {
    const Screen = lazyComponent(() => Promise.resolve(() => <p>loaded</p>), { placeholder: () => <p>placeholder</p> });
    const box = mount();
    // Drawn without act, so its effect waits for the next paint
    render(<Screen />, box);
    expect(box.textContent).toBe('');
    window.requestIdleCallback = ((cb: IdleRequestCallback) => (cb({} as IdleDeadline), 0)) as typeof requestIdleCallback;
    preloadLazyComponents();
    await later();
    expect(box.textContent).toBe('loaded');
  });
});
