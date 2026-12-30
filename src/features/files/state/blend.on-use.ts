// A .blend file as the model its views have (lib/sandbox/blend-view.on-use.ts), kept while the app is open for the next
// view of the same version, and as the .glb its export is. What reads one is loaded when one is first shown
import { atPath, ensureCatalog, type FileEntry } from '../../../lib/db/catalog';
import * as fdb from '../../../lib/db/files';
import { TranslatedError } from '../../../lib/i18n';
import { folderOf, isInside } from '../../../lib/paths';
import type { BlendModel, Lost, NoModel, Untaken } from '../../../lib/sandbox/blend-view.on-use';
import { t } from '../components/model-view-messages';

/** The most bytes of models kept */
const KEEP = 128 * 1024 * 1024;

interface Kept {
  model: Promise<BlendModel>;
  /** The model before the pictures of its materials are drawn, where some are; none once it is there whole */
  first?: Promise<Blob>;
  /** The files beside it that it was made with, each by its path and its version then */
  beside: Map<string, string | undefined>;
  bytes: number;
}
const kept = new Map<string, Kept>();

const stamp = (path: string): string | undefined => {
  const f = atPath(path);
  return f && `${f.id} ${f.current.at}`;
};

type Shown = { glb: Blob; lost: Lost[] };

/** What is kept of a file's version, made where it is not */
function keptOf(f: FileEntry, within = ''): Kept {
  const key = `${f.path} ${f.id} ${f.current.at} ${within}`;
  let made = kept.get(key);
  if (!made || [...made.beside].some(([path, was]) => stamp(path) !== was)) made = make(f, within || undefined);
  // The latest used stands last
  kept.delete(key);
  kept.set(key, made);
  return made;
}
async function wholeOf(made: Kept): Promise<Shown> {
  const forget = () => kept.forEach((k, key) => k === made && kept.delete(key));
  const model = await made.model.catch((e: unknown) => {
    forget();
    throw e;
  });
  if (!('glb' in model)) throw await notShown(model);
  made.first = undefined;
  made.bytes = model.glb.size;
  let sum = 0;
  for (const [k, m] of [...kept].reverse()) if ((sum += m.bytes) > KEEP && m !== made) kept.delete(k);
  return model;
}

/** within: the folder outside which nothing beside it is read */
export async function shownBlend(f: FileEntry, within?: string): Promise<Shown> {
  await ensureCatalog();
  return wholeOf(keptOf(f, within));
}
/** The model as soon as there is one; whole: the same with the pictures of its materials, where they are still being drawn */
export async function firstOfBlend(f: FileEntry): Promise<Shown & { whole?: Promise<Shown> }> {
  await ensureCatalog();
  const made = keptOf(f);
  const whole = wholeOf(made);
  const glb = made.first && (await Promise.race([made.first, whole.then(() => undefined)]));
  return glb ? { glb, lost: [], whole } : whole;
}

function make(f: FileEntry, within: string | undefined): Kept {
  const beside: Kept['beside'] = new Map();
  const read = besideOf(f, within, (path) => beside.set(path, stamp(path)));
  let given: (glb: Blob) => void = () => {};
  const first = new Promise<Blob>((resolve) => (given = resolve));
  const model = Promise.all([fdb.readBytes(f.id), reader()]).then(([file, { blendModel }]): BlendModel | Promise<BlendModel> => (file ? blendModel(file, read, given) : { why: 'broken', detail: 'it is not stored in this browser' }));
  return { model, first, beside, bytes: 0 };
}

/** Reads what a file names by its path from there; asked: is told each path */
const besideOf = (f: FileEntry, within?: string, asked?: (path: string) => void) => async (from: string) => {
  const path = placed(folderOf(f.path), from);
  if (path === undefined || (within !== undefined && !isInside(path, within))) return undefined;
  asked?.(path);
  const at = atPath(path);
  return (at && (await fdb.readBytes(at.id).catch(() => null))) ?? undefined;
};

/** The file as a .glb to download: made anew, without what only the app's views read (lib/sandbox/blend-view.on-use.ts exportedBlend) */
export async function exportBlend(f: FileEntry): Promise<Blob> {
  await ensureCatalog();
  const file = await fdb.readBytes(f.id);
  const made: Blob | NoModel = file ? await (await reader()).exportedBlend(file, besideOf(f)) : { why: 'broken', detail: 'it is not stored in this browser' };
  if (!(made instanceof Blob)) throw await notShown(made);
  return made;
}

/** A version of the file with what was changed in the model of it (lib/sandbox/blend-view.on-use.ts editedBlend) */
export async function editBlend(f: FileEntry, version: Blob, was: Blob, now: Blob): Promise<{ file: Blob; untaken: Untaken[] }> {
  await ensureCatalog();
  const made = await (await reader()).editedBlend(version, besideOf(f), was, now);
  if (!('file' in made)) throw await notShown(made);
  return made;
}

/** Where a path from a folder leads; none above the top */
export function placed(folder: string, from: string): string | undefined {
  const out = folder.split('/').slice(0, -1);
  for (const part of from.split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..') out.push(part);
    else if (out.pop() === undefined) return undefined;
  }
  return out.join('/');
}

const reader = () => import('../../../lib/sandbox/blend-view.on-use');
const notShown = async (no: NoModel): Promise<TranslatedError> =>
  new TranslatedError(() => (no.why === 'old' ? t('blend.old', { version: no.version }) : no.why === 'heavy' ? t('blend.heavy') : t('blend.broken')), (await reader()).noModelSaid(no));
