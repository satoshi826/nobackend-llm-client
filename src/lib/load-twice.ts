/** How long after a failure the second try comes */
export const AGAIN_MS = 1000;

/**
 * Loads a part of the app (an import()), a second time if it did not come: a poor connection can lose one file of
 * many, and asked again the browser fetches it anew
 */
export const loadTwice = <T>(load: () => Promise<T>): Promise<T> => load().catch(() => new Promise((r) => setTimeout(r, AGAIN_MS)).then(load));
