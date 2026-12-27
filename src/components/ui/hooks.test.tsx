// @vitest-environment jsdom
// What is dragged goes with the pointer that pressed it: not with a mouse that rests beside a finger, nor with a second
// finger. The parts that share pointerDrag (by the panel's edge) and those that keep a drag of their own.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ComponentChild } from 'preact';
import { render } from 'preact';
import { useState } from 'preact/hooks';
import { act } from 'preact/test-utils';
import { WidthHandle } from '../WidthHandle';
import { Divider, NumberField } from './dense';
import { pointerDrag, useSwipeStep } from './hooks';

const told = vi.fn<(v: number) => void>();
const saved = vi.fn<(v: number) => void>();
let box: HTMLElement;

const by =
  (pointer: { pointerType: string; pointerId: number; isPrimary: boolean }) =>
  (type: string, x: number) => {
    const on = box.firstElementChild;
    if (!on) throw new Error('Nothing is drawn');
    return act(() => void on.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 0, ...pointer })));
  };
const finger = by({ pointerType: 'touch', pointerId: 7, isPrimary: true });
const second = by({ pointerType: 'touch', pointerId: 8, isPrimary: false });
const mouse = by({ pointerType: 'mouse', pointerId: 1, isPrimary: true });
const show = (what: ComponentChild) => act(() => render(what, box));

beforeEach(() => {
  // Not in jsdom
  Element.prototype.setPointerCapture = () => {};
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  box = document.createElement('div');
  document.body.append(box);
});
afterEach(() => {
  render(null, box);
  box.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const parts: Record<string, ComponentChild> = {
  "a panel's edge": <WidthHandle width={100} bounds={{ min: 0, max: 1000, default: 100 }} label="" edge="right" onWidth={told} onSave={saved} />,
  'the line between two panes': <Divider label="" orientation="vertical" value={100} min={0} max={1000} grows="right" onChange={told} />,
  'a number': <NumberField label="" value={100} step={1} onChange={told} />
};
it.each(Object.keys(parts))('drags %s with the finger that pressed it only', async (name) => {
  await show(parts[name]);
  await finger('pointerdown', 50);
  await mouse('pointermove', 500);
  await second('pointerdown', 300);
  await second('pointermove', 400);
  expect(told).not.toHaveBeenCalled();
  for (const other of [mouse, second]) await other('pointerup', 400);
  await finger('pointermove', 70);
  expect(told).toHaveBeenLastCalledWith(120);
  await finger('pointerup', 70);
  await finger('pointermove', 90);
  expect(told).toHaveBeenCalledTimes(1);
});

it('drags with a pointer that presses again after it was let go unheard', async () => {
  await show(parts["a panel's edge"]);
  await mouse('pointerdown', 50);
  await mouse('pointerdown', 60);
  await mouse('pointermove', 70);
  expect(told.mock.calls).toEqual([[110]]);
  await mouse('pointerup', 70);
  expect(saved.mock.calls).toEqual([[110]]);
});

it('goes on when what is dragged is drawn anew where it goes, as a key of the timeline is', async () => {
  const Key = () => {
    const [at, setAt] = useState(0);
    return <button key={at} type="button" onPointerDown={pointerDrag((down) => ({ move: (e) => (setAt(e.clientX - down.clientX), told(e.clientX - down.clientX)), end: () => {} }))} />;
  };
  await show(<Key />);
  await mouse('pointerdown', 50);
  await mouse('pointermove', 60);
  await mouse('pointermove', 70);
  await mouse('pointerup', 70);
  expect(told.mock.calls).toEqual([[10], [20]]);
});

it('steps through pictures by the first finger, whatever a mouse or a second finger does', async () => {
  const Pictures = () => (
    <div {...useSwipeStep(told)}>
      <img alt="" />
    </div>
  );
  vi.useFakeTimers();
  await show(<Pictures />);
  await finger('pointerdown', 200);
  await finger('pointermove', 150);
  await second('pointerdown', 10);
  await mouse('pointermove', 900);
  await mouse('pointerup', 900);
  await second('pointerup', 10);
  expect(box.querySelector('img')?.style.translate).toBe('-50px');
  await finger('pointerup', 100);
  vi.runAllTimers();
  vi.useRealTimers();
  expect(told.mock.calls).toEqual([[1]]);
});
