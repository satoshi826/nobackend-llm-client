// Changes not saved in the item the preview or the pane beside the chat shows (a text or a scene edited), and the one
// question asked before they would be lost: the preview closing (its button, Esc, a click beside it, Back, a way out to
// another screen) or stepping to another item, the pane closing or showing another file; leaving the page (closing the
// tab, reloading) gets the browser's own question
import { useContext, useLayoutEffect, useRef } from 'preact/hooks';
import { openPane } from '../../state/screen/pane';
import { pane } from '../../state/screen/ui';
import { closePreview, stepPreview } from '../../state/screen/preview';
import { askConfirm } from '../ConfirmDialog';
import { InPane } from './in-pane';
import { t } from './messages';

type Place = 'preview' | 'pane';
interface Holder {
  has(): boolean;
  /** The user let the changes go (none: they go with the item) */
  drop?(): void;
}
/** Whether the item each place shows holds changes not saved; none: it has none to hold */
const held: Partial<Record<Place, Holder>> = {};
/** What else the browser asks for before the page goes: changes kept while nothing shows them */
const kept = new Set<() => boolean>();

/** The item shown there holds changes while the holder says so; the function returned lets go */
export function holdUnsaved(place: Place, holder: Holder): () => void {
  held[place] = holder;
  return () => {
    if (held[place] === holder) delete held[place];
  };
}

/** Where the component is shown */
export const usePlace = (): Place => (useContext(InPane) ? 'pane' : 'preview');

/** holdUnsaved for as long as the component is drawn, asking the latest functions given */
export function useUnsaved(has: () => boolean, drop?: () => void) {
  const place = usePlace();
  const latest = useRef({ has, drop });
  latest.current = { has, drop };
  useLayoutEffect(() => holdUnsaved(place, { has: () => latest.current.has(), drop: () => latest.current.drop?.() }), [place]);
}

/** The browser asks before the page goes while `has` says so, whatever is shown */
export const askBeforeUnload = (has: () => boolean) => void kept.add(has);

export const hasUnsaved = (place: Place): boolean => !!held[place]?.has();

// The browser asks before the page goes while a change is held
if (typeof addEventListener === 'function')
  addEventListener('beforeunload', (e) => {
    if (hasUnsaved('preview') || hasUnsaved('pane') || [...kept].some((has) => has())) e.preventDefault();
  });

const askDiscard = () => askConfirm({ title: t('unsaved.title'), message: t('unsaved.message'), confirmLabel: t('unsaved.discard'), danger: true });

/** Whether the item shown there may go: at once when it holds nothing unsaved, else once the user chooses to drop the changes */
export async function mayLeave(place: Place): Promise<boolean> {
  const holder = held[place];
  if (!holder?.has()) return true;
  if (!(await askDiscard())) return false;
  holder.drop?.();
  return true;
}

/** Show a file in the pane beside the chat, if the user lets what is unsaved in the one there go */
export async function openBeside(fileId: string) {
  if (pane.peek()?.fileId === fileId || (await mayLeave('pane'))) openPane(fileId);
}

/** Close the preview, if the user lets what is unsaved go; resolved with whether it closed, once it has */
export async function leavePreview(): Promise<boolean> {
  if (!(await mayLeave('preview'))) return false;
  closePreview();
  return true;
}

/** Step to the previous or next item, if the user lets what is unsaved go */
export async function stepFromPreview(d: 1 | -1) {
  if (await mayLeave('preview')) stepPreview(d);
}
