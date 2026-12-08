// Fetching from the web goes through the fetch page (fetch/), a separate page that alone may reach any https address
// and asks the user (or remembers a site they allowed). Both reading a page (fetch_url) and saving a file
// (fetch_file) ask here; the FetchDialog shows the page for the current request.
import { signal } from '@preact/signals';
import type { FetchCheck, Fetched } from '../lib/fetcher/protocol';
import { missError, type FetchMiss } from '../lib/fetcher/miss';

/** The fetch page's own settings are open (over the app's settings; the FetchDialog shows them) */
export const fetchSettingsOpen = signal(false);

/** The address being fetched, with what the app found about it (fetch-check.ts); the FetchDialog shows the fetch page for it */
export const fetchRequest = signal<{ url: string; mode: 'read' | 'save'; check?: FetchCheck; done(r: Fetched | FetchMiss): void } | null>(null);

/**
 * Ask the user (in the fetch page) and fetch. Rejects with why nothing came (missError): the user declined, the fetch
 * failed and the user closed the page, or the reply was stopped (signal)
 */
export function fetchFromWeb(url: string, mode: 'read' | 'save', signal?: AbortSignal, check?: FetchCheck): Promise<Fetched> {
  fetchRequest.value?.done({ miss: 'declined' });
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(missError({ miss: 'stopped' }));
    const req = {
      url,
      mode,
      check,
      done: (r: Fetched | FetchMiss) => {
        signal?.removeEventListener('abort', stop);
        if (fetchRequest.value === req) fetchRequest.value = null;
        if ('miss' in r) reject(missError(r));
        else resolve(r);
      }
    };
    const stop = () => req.done({ miss: 'stopped' });
    signal?.addEventListener('abort', stop, { once: true });
    fetchRequest.value = req;
  });
}

// ---- the sandbox's requests its sites refused (with a relay): one fetch page opened with mode=page takes them all ----

/** The sandbox's GET, or why it did not happen */
export type PageFetched = Fetched | { error: string };

/** The fetch page for pages is open (while any request waits), and is asking the user (shown) */
export const pageFetcher = signal<{ asking: boolean } | null>(null);

const jobs = new Map<string, (r: PageFetched) => void>();
/** Requests made before the frame was ready; then its way to send them */
let queued: { id: string; url: string }[] = [];
let send: ((m: { type: 'page-get'; id: string; url: string } | { type: 'page-cancel'; id: string }) => void) | null = null;

/** The frame is ready (it got hello): what waited goes now */
export function pageFetcherReady(post: NonNullable<typeof send>) {
  send = post;
  for (const q of queued.splice(0)) post({ type: 'page-get', ...q });
}

/** An answer from the frame, by request id */
export function pageFetcherAnswer(id: string, r: PageFetched) {
  jobs.get(id)?.(r);
}

export function pageFetcherAsking(asking: boolean) {
  if (pageFetcher.value) pageFetcher.value = { asking };
}

/** Done with a request; the frame closes once nothing waits */
function settle(id: string) {
  jobs.delete(id);
  if (jobs.size) return;
  pageFetcher.value = null;
  send = null;
}

/** A GET of url that a page or code in the sandbox made, through the fetch page (which asks the user, or remembers a site they allowed) */
export function fetchForPage(url: string, signal?: AbortSignal): Promise<PageFetched> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve({ error: 'Aborted' });
    const id = crypto.randomUUID();
    const stop = () => {
      if (!jobs.has(id)) return;
      send?.({ type: 'page-cancel', id });
      queued = queued.filter((q) => q.id !== id);
      finish({ error: 'Aborted' });
    };
    const finish = (r: PageFetched) => {
      signal?.removeEventListener('abort', stop);
      settle(id);
      resolve(r);
    };
    jobs.set(id, finish);
    signal?.addEventListener('abort', stop, { once: true });
    pageFetcher.value ??= { asking: false };
    if (send) send({ type: 'page-get', id, url });
    else queued.push({ id, url });
  });
}
