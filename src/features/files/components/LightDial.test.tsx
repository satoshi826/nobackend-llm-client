// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { LightDial } from './LightDial';

it('turns the light with the finger that pressed the dial, not with a mouse that rests beside it', async () => {
  // Not in jsdom
  Element.prototype.setPointerCapture = () => {};
  const turned = vi.fn();
  const box = document.createElement('div');
  document.body.append(box);
  await act(() => render(<LightDial value={{ azimuth: 0, elevation: 90 }} disabled={false} onChange={turned} />, box));
  const send = (type: string, clientX: number, pointer: { pointerType: string; pointerId: number }) =>
    act(() => void box.firstElementChild?.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, clientX, ...pointer })));
  const [finger, mouse] = [{ pointerType: 'touch', pointerId: 7 }, { pointerType: 'mouse', pointerId: 1 }];
  await send('pointerdown', 0, finger);
  await send('pointermove', -70, mouse);
  await send('pointerup', -70, mouse);
  expect(turned).not.toHaveBeenCalled();
  await send('pointermove', 35, finger);
  expect(turned).toHaveBeenCalledExactlyOnceWith({ azimuth: 90, elevation: 45 });
  render(null, box);
  box.remove();
});
