// @vitest-environment jsdom
// What a dialog makes inert behind it stays inert until it closes, whatever else lets go of it meanwhile
import { describe, expect, it } from 'vitest';
import { render } from 'preact';
import { useRef } from 'preact/hooks';
import { act } from 'preact/test-utils';
import { holdInert, useDialog } from './dialog';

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
