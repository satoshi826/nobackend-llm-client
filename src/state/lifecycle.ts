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
  later = Promise.all(loaders.filter((l) => l.later).map((l) => l.fn().catch((e: unknown) => console.error('Loading data failed', e))));
  return later;
}

/** Resolves once what loadLaterData started is loaded (a reply is made from it: the files a model sees, say) */
export const laterDataLoaded = (): Promise<unknown> => later;

const holders: (() => Promise<unknown>)[] = [];

/**
 * fn writes what its part of the app holds in memory back into the database. When the browser deletes the stored data
 * while the app is open, that is all that is left of it (restoreHeldData)
 */
export function registerHeldData(fn: () => Promise<unknown>) {
  holders.push(fn);
}

/** Every part's, each on its own: one that fails does not keep the others out */
export async function writeHeldData() {
  for (const fn of holders) {
    try {
      await fn();
    } catch (e) {
      console.error('Writing back what the page held failed', e);
    }
  }
}
