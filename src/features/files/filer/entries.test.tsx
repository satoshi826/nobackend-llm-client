// @vitest-environment jsdom
// A finger on an entry while another pointer is on the page: a mouse resting on the entry sends events whenever
// something moves under it, and they are no part of the finger's press, nor of what the finger carries.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { carried } from './drag';
import { folderKey, FolderTile, type EntryApi } from './entries';

const from = { path: 'from', name: 'from', count: 1, updatedAt: 0 };
const to = { path: 'to', name: 'to', count: 0, updatedAt: 0 };
const toggle = vi.fn<EntryApi['toggle']>();
const dropInto = vi.fn<EntryApi['dropInto']>();
const api: EntryApi = { actions: () => [], dropInto, dragKeys: (key) => [key], toggle, open: () => {}, picked: () => false, selecting: () => false };
let box: HTMLElement;

const entry = (f: typeof from) => {
  const el = box.querySelector(`[data-entry="${folderKey(f)}"]`);
  if (!el) throw new Error(`${f.name} is not drawn`);
  return el;
};
const by = (pointer: { pointerType: string; pointerId: number }) => (type: string, x: number, y: number, on = entry(from)) =>
  act(() => void on.dispatchEvent(new PointerEvent(type, { bubbles: type !== 'pointerleave', clientX: x, clientY: y, ...pointer })));
const finger = by({ pointerType: 'touch', pointerId: 7 });
const mouse = by({ pointerType: 'mouse', pointerId: 1 });
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
  // jsdom lays nothing out: the finger's place says what is under it
  document.elementFromPoint = (_, y) => entry(y < 100 ? from : to);
  box = document.createElement('div');
  document.body.append(box);
  act(() =>
    render(
      <>
        <FolderTile f={from} picked={false} api={api} />
        <FolderTile f={to} picked={false} api={api} />
      </>,
      box
    )
  );
});
afterEach(() => {
  render(null, box);
  box.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('picks an entry held by a finger though a mouse moves on it and leaves it', async () => {
  await finger('pointerdown', 50, 50);
  await mouse('pointermove', 10, 10);
  await mouse('pointerleave', 10, 10);
  await wait(500);
  expect(toggle).toHaveBeenCalledExactlyOnceWith(folderKey(from), false);
  await finger('pointerup', 50, 50);
});

it.each(['pointerup', 'pointercancel', 'pointerleave'])('picks nothing when the finger itself ends its press early (%s)', async (type) => {
  await finger('pointerdown', 50, 50);
  await finger(type, 50, 50);
  await wait(500);
  expect(toggle).not.toHaveBeenCalled();
});

it('carries an entry with the finger that picked it, not with a mouse', async () => {
  await finger('pointerdown', 50, 50);
  await wait(500);
  await mouse('pointermove', 10, 90);
  expect(carried.value).toBeNull();
  await finger('pointermove', 50, 150);
  await mouse('pointermove', 10, 10);
  await mouse('pointerup', 10, 10);
  expect(carried.value).toMatchObject({ x: 50, y: 150 });
  await finger('pointerup', 50, 150);
  expect(dropInto).toHaveBeenCalledExactlyOnceWith('to', [folderKey(from)]);
  expect(carried.value).toBeNull();
});
