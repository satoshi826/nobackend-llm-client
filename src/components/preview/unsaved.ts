// Changes not saved in the item the preview shows (a text edited), and the one question asked before they would be
// lost: the preview closing (its button, Esc, a click beside it, Back or Forward, a way out to another screen) or stepping
// to another item; leaving the page (closing the tab, reloading) gets the browser's own question
import { useLayoutEffect, useRef } from 'preact/hooks';
import { closePreview, stepPreview } from '../../state/preview';
import { guardLayer } from '../../state/router';
import { askConfirm } from '../ConfirmDialog';
import { t } from './messages';

/** Whether the item shown holds changes not saved; null: it has none to hold */
let held: (() => boolean) | null = null;

/** The item shown holds changes while `has` says so; the function returned lets go */
export function holdUnsaved(has: () => boolean): () => void {
  held = has;
  return () => {
    if (held === has) held = null;
  };
}

/** holdUnsaved for as long as the component is drawn, asking `has` (the latest one given) each time */
export function useUnsaved(has: () => boolean) {
  const latest = useRef(has);
  latest.current = has;
  useLayoutEffect(() => holdUnsaved(() => latest.current()), []);
}

export const hasUnsaved = (): boolean => !!held?.();

// The browser asks before the page goes while a change is held
if (typeof addEventListener === 'function')
  addEventListener('beforeunload', (e) => {
    if (hasUnsaved()) e.preventDefault();
  });

const askDiscard = () => askConfirm({ title: t('unsaved.title'), message: t('unsaved.message'), confirmLabel: t('unsaved.discard'), danger: true });

/** Whether the item shown may go: at once when it holds nothing unsaved, else once the user chooses to drop the changes */
export function mayLeave(): Promise<boolean> {
  return hasUnsaved() ? askDiscard() : Promise.resolve(true);
}

// Back and Forward ask too, before the preview goes
guardLayer(() => !hasUnsaved() || askDiscard());

/** Close the preview, if the user lets what is unsaved go; resolved with whether it closed, once it has */
export async function leavePreview(): Promise<boolean> {
  if (!(await mayLeave())) return false;
  await closePreview();
  return true;
}

/** Step to the previous or next item, if the user lets what is unsaved go */
export async function stepFromPreview(d: 1 | -1) {
  if (await mayLeave()) stepPreview(d);
}
