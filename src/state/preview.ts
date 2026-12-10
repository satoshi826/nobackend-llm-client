// The preview: every file and image opens in it, over the screen it was opened from, which stays as it was. It steps
// through the items it was opened with (an answer's images, the entries of a folder as listed). A stored file of a
// saved chat has an address (#/f/<id>); a temporary chat's file and an image a message holds itself have none
import { signal } from '@preact/signals';
import { isTemporary } from '../lib/db/catalog';
import { hideLayer, showLayer } from './router';

/** An image a message holds itself, not a file (a page's screenshot a tool showed the model): it can only be looked at */
export interface HeldImage {
  /** Its data: URL */
  src: string;
  name: string;
}

/** What the preview shows: a stored file, by its id, or an image a message holds */
export type PreviewItem = { fileId: string } | HeldImage;

/** The items the preview steps through and the one shown; null: closed */
export const preview = signal<{ items: readonly PreviewItem[]; index: number } | null>(null);

const addressOf = (item: PreviewItem): string | null => ('fileId' in item && !isTemporary(item.fileId) ? `#/f/${item.fileId}` : null);

function show(items: readonly PreviewItem[], index: number) {
  const item = items[index];
  if (!item) return;
  preview.value = { items, index };
  showLayer(addressOf(item), () => (preview.value = null));
}

/** Open the preview on items[index], stepping through all of them */
export function openPreview(items: readonly PreviewItem[], index = 0) {
  show(items, index);
}

export function stepPreview(d: 1 | -1) {
  const p = preview.peek();
  if (p && p.items.length > 1) show(p.items, (p.index + d + p.items.length) % p.items.length);
}

/** Close it: resolved once the address is back to the screen's (go somewhere else only then) */
export function closePreview(): Promise<void> {
  preview.value = null;
  return hideLayer();
}

/** Files deleted: they leave the preview; the one shown gives way to the next (the last to the one before), or it closes */
export function dropFromPreview(ids: readonly string[]) {
  const p = preview.peek();
  if (!p) return;
  const gone = new Set(ids);
  const kept = (x: PreviewItem) => !('fileId' in x && gone.has(x.fileId));
  const items = p.items.filter(kept);
  if (items.length === p.items.length) return;
  if (!items.length) return void closePreview();
  const before = p.items.slice(0, p.index).filter(kept).length;
  show(items, Math.min(before, items.length - 1));
}
