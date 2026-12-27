// Moving entries of the file manager by dragging: with the mouse (the browser's own drag), and with a finger (a long
// press picks the entry up, the finger then carries it). Folders, the parts of the open folder's path and the sidebar's
// folders take them
import { signal, useComputed } from '@preact/signals';
import { useState } from 'preact/hooks';
import { stringsOf } from '../../../lib/parse';

/** What an entry dragged inside the file manager carries: the keys of the entries it moves */
export const DRAG_TYPE = 'application/x-filer-entries';

/** Entries under a finger: how many, and where it is */
export const carried = signal<{ keys: string[]; x: number; y: number } | null>(null);
/** The folder under the finger that carries entries */
const under = signal<string | null>(null);

/** Moves entries into a folder ('' is the top) */
export type DropInto = (folder: string, keys: string[]) => void;

/** Where entries of the file manager can be dropped */
export function useDropTarget(folder: string, dropInto: DropInto) {
  const [over, setOver] = useState(false);
  const finger = useComputed(() => under.value === folder);
  return {
    over: over || finger.value,
    handlers: {
      'data-drop': folder,
      onDragOver: (e: DragEvent) => {
        if (!e.dataTransfer?.types.includes(DRAG_TYPE)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setOver(true);
      },
      onDragLeave: () => setOver(false),
      onDrop: (e: DragEvent) => {
        setOver(false);
        const raw = e.dataTransfer?.getData(DRAG_TYPE);
        if (!raw) return;
        e.preventDefault();
        e.stopPropagation();
        const keys: unknown = JSON.parse(raw);
        dropInto(folder, stringsOf(keys));
      }
    }
  };
}

/** How near the list's top or bottom the finger scrolls it, and how fast at most (px, px a frame) */
const EDGE = 72;
const SPEED = 14;
/** How far the finger moves before the entries come along */
const START = 8;

/**
 * Carry entries with the finger that long-pressed one of them, from where it was put down, until it lifts; `el` is what
 * it pressed. The page does not scroll meanwhile; near the list's ends, the list does. Other pointers move nothing
 */
export function carry(el: HTMLElement, down: PointerEvent, keys: () => string[], dropInto: DropInto) {
  const area = el.closest<HTMLElement>('[data-reflow-frame]');
  let frame = 0;
  const hold = (e: TouchEvent) => e.preventDefault();
  const look = () => {
    const at = carried.peek();
    if (!at) return;
    const target = document.elementFromPoint(at.x, at.y)?.closest<HTMLElement>('[data-drop]')?.dataset.drop;
    under.value = target !== undefined && !at.keys.includes(`d:${target}`) ? target : null;
  };
  const step = () => {
    const at = carried.peek();
    if (at && area) {
      const box = area.getBoundingClientRect();
      const near = Math.min(1, Math.max(0, (box.top + EDGE - at.y) / EDGE)) * -1 + Math.min(1, Math.max(0, (at.y - box.bottom + EDGE) / EDGE));
      if (near && at.y > box.top - EDGE / 3) {
        area.scrollTop += near * SPEED;
        look();
      }
    }
    frame = requestAnimationFrame(step);
  };
  const move = (e: PointerEvent) => {
    if (e.pointerId !== down.pointerId) return;
    if (!carried.peek()) {
      if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < START) return;
      frame = requestAnimationFrame(step);
    }
    carried.value = { keys: carried.peek()?.keys ?? keys(), x: e.clientX, y: e.clientY };
    look();
  };
  const end = (e: PointerEvent) => {
    if (e.pointerId !== down.pointerId) return;
    el.removeEventListener('touchmove', hold);
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
    cancelAnimationFrame(frame);
    const at = carried.peek();
    const to = under.peek();
    carried.value = null;
    under.value = null;
    if (e.type === 'pointerup' && at && to !== null) dropInto(to, at.keys);
  };
  el.addEventListener('touchmove', hold, { passive: false });
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
}
