// What the app says in a dialog of its own until the user closes it: what a toast is too short for. Kept for
// this tab until then, so what was found as the app reloads is said after it
import { signal } from '@preact/signals';
import { formatNumber } from '../lib/i18n';
import { isRecord } from '../lib/parse';
import { t } from './messages';

export interface Told {
  title: string;
  message: string;
}

const KEY = 'told';
/** The paths a message names at most */
const NAMED = 5;

function waiting(): Told | null {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? 'null');
    return isRecord(v) && typeof v.title === 'string' && typeof v.message === 'string' ? { title: v.title, message: v.message } : null;
  } catch {
    return null;
  }
}

/** What is said now; null: nothing */
export const told = signal<Told | null>(waiting());

function tell(now: Told | null) {
  told.value = now;
  try {
    if (now) sessionStorage.setItem(KEY, JSON.stringify(now));
    else sessionStorage.removeItem(KEY);
  } catch {
    /* no sessionStorage: said until a reload */
  }
}

export const closeTold = () => tell(null);

const names = (paths: readonly string[]) => [...paths.slice(0, NAMED), ...(paths.length > NAMED ? [t('left.more', { n: formatNumber(paths.length - NAMED) })] : [])].join('\n');

/** Files too large to open stayed in the folder as the others were brought into the app */
export function tellLeftInFolder(folder: string, paths: readonly string[]) {
  if (paths.length) tell({ title: t('left.inFolderTitle'), message: `${t('left.inFolder', { folder })}\n\n${names(paths)}` });
}

/** Files too large to open were left out of a backup */
export function tellLeftOut(paths: readonly string[]) {
  if (paths.length) tell({ title: t('left.outTitle'), message: `${t('left.out')}\n\n${names(paths)}` });
}

/** All data was to be deleted, but some may be left: the app's data, the API keys, or the copy in a folder (state/folder-copy.ts) */
export function tellLeft({ data, keys, copy }: { data: boolean; keys: boolean; copy: { folder: string; name: string } | null }) {
  if (keys && !data && !copy) return tell({ title: t('left.keysTitle'), message: t('left.keys') });
  const said = [...(data || keys ? [t('left.data')] : []), ...(copy ? [t('left.copy', copy)] : [])];
  if (said.length) tell({ title: t('left.dataTitle'), message: said.join('\n\n') });
}
