// @vitest-environment jsdom
// What a dialog makes inert behind it stays inert until it closes, whatever else lets go of it meanwhile; a layer
// comes in and goes as the user opens and closes it
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { useRef } from 'preact/hooks';
import { act } from 'preact/test-utils';
import { holdInert, useDialog, useLayerMotion } from './dialog';

function Dialog() {
  const ref = useRef<HTMLDivElement>(null);
  useDialog(ref, { onClose() {} });
  return <div ref={ref} role="dialog" />;
}

describe('the part behind a dialog', () => {
  it('stays inert while the dialog is open when the drawer lets go of it (the window turned wide again), and not after', async () => {
    const aside = document.createElement('aside');
    const box = document.createElement('div');
    document.body.append(aside, box);
    await act(() => render(<Dialog />, box));
    expect(aside.inert).toBe(true);
    // The window turned phone-sized (the closed drawer holds the sidebar), then wide again
    holdInert(aside)();
    expect(aside.inert).toBe(true);
    await act(() => render(null, box));
    expect(aside.inert).toBe(false);
    aside.remove();
    box.remove();
  });

  it('leaves alone what was inert for another reason', async () => {
    const frame = document.createElement('iframe');
    frame.inert = true;
    const box = document.createElement('div');
    document.body.append(frame, box);
    await act(() => render(<Dialog />, box));
    await act(() => render(null, box));
    expect(frame.inert).toBe(true);
    frame.remove();
    box.remove();
  });
});

function Layer({ name, slot }: { name: string; slot?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const motion = useLayerMotion(ref, 'sheet', slot);
  return <div ref={ref} id={name} class={motion} />;
}

describe('a layer as it comes and goes', () => {
  const press = () => dispatchEvent(new Event('pointerdown'));
  const leaving = () => [...document.querySelectorAll<HTMLElement>('[data-motion-out]')].map((x) => x.dataset.motionOut);
  const mount = () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const box = document.createElement('div');
    document.body.append(box);
    return box;
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('comes in, and leaves a copy of itself as it goes, when the user opens and closes it', async () => {
    const box = mount();
    press();
    await act(() => render(<Layer name="dialog" />, box));
    expect(document.getElementById('dialog')?.className).toBe('layer-enter sheet');
    press();
    await act(() => render(null, box));
    expect(leaving()).toEqual(['layer-sheet']);
  });

  it('changes at once when it comes and goes of itself', async () => {
    const box = mount();
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 5000);
    await act(() => render(<Layer name="dialog" />, box));
    expect(document.getElementById('dialog')?.className).toBe('');
    await act(() => render(null, box));
    expect(leaving()).toEqual([]);
  });

  it('changes at once as it takes the place of another of its slot, and so does the one it replaces', async () => {
    const box = mount();
    press();
    await act(() => render(<Layer key="placeholder" name="placeholder" slot="dialog" />, box));
    await act(() => render(<Layer key="dialog" name="dialog" slot="dialog" />, box));
    expect(document.getElementById('dialog')?.className).toBe('');
    expect(leaving()).toEqual([]);
  });
});
