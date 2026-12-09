// Data features load once the stored data can be read (at startup, after unlocking, after an import).
// Features register their loaders here so app startup and backup import do not need to know them.
const loaders: { fn: () => Promise<void>; later: boolean }[] = [];
let later: Promise<unknown> = Promise.resolve();

/**
 * later: what the first screen does not show (the file catalog, say), loaded by loadLaterData once the screen is
 * there, so the screen does not wait for it nor share the database and decryption with it
 */
export function registerDataLoader(fn: () => Promise<void>, o: { later?: boolean } = {}) {
  if (!loaders.some((l) => l.fn === fn)) loaders.push({ fn, later: !!o.later });
}

/** The loaders the first screen needs */
export async function loadFeatureData() {
  await Promise.all(loaders.filter((l) => !l.later).map((l) => l.fn()));
}

/** The rest, once the first screen is there */
export function loadLaterData(): Promise<unknown> {
  later = Promise.all(loaders.filter((l) => l.later).map((l) => l.fn().catch((e) => console.error('Loading data failed', e))));
  return later;
}

/** Resolves once what loadLaterData started is loaded (a reply is made from it: the files a model sees, say) */
export const laterDataLoaded = (): Promise<unknown> => later;
