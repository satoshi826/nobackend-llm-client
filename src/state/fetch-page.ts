// Fetching from the web goes through the fetch page (fetch/), a separate page that alone may reach any https address
// and asks the user (or remembers a site they allowed). Both reading a page (fetch_url) and saving a file
// (fetch_file) ask here; the FetchDialog shows the page for the current request. Each fetch is logged (lib/fetch-log.ts).
import { signal } from '@preact/signals';
import { FETCH_KEEPS, type Fetched, type FetchMode, type FromFetcher } from '../lib/fetcher/protocol';
import { FETCH_ORIGIN } from '../lib/fetcher/config';
import { forgetOnFetchPage } from '../lib/fetcher/forget';
import { missError, type FetchMiss } from '../lib/fetcher/miss';
import type { FetchLogEntry, FetchOutcome } from '../lib/fetch-log';
import * as repo from '../lib/db/repo';

/** The fetch page's own settings are open (over the app's settings; the FetchDialog shows them) */
export const fetchSettingsOpen = signal(false);

/** All data is being deleted: so is what the fetch page keeps. Fails when one on another origin, which alone can delete it there, does not say that it did */
export async function forgetFetchPage() {
  for (const key of Object.values(FETCH_KEEPS)) localStorage.removeItem(key);
  if (FETCH_ORIGIN !== location.origin) await forgetOnFetchPage();
}

/** What the fetch page gave: the file, with whether the user was asked about it, or why nothing came */
export type FetchAnswer = (Fetched & { asked: boolean }) | FetchMiss;

/** The address being fetched; the FetchDialog shows the fetch page for it */
export const fetchRequest = signal<{ url: string; mode: 'read' | 'save'; done(r: FetchAnswer): void } | null>(null);

/** Log a fetch that went to the fetch page (the log leaves out temporary chats) */
function logFetch(url: string, kind: FetchMode, conversationId: string | undefined, outcome: FetchOutcome) {
  void repo.addFetch({ id: repo.newId(), at: Date.now(), url, kind, ...(conversationId ? { conversationId } : {}), outcome }).catch(() => {});
}

const outcomeOf = (r: FetchAnswer): FetchOutcome => {
  if (!('miss' in r)) return { kind: 'fetched', asked: r.asked, finalUrl: r.url, bytes: r.data.byteLength };
  if (r.miss === 'failed') return { kind: 'failed', asked: r.asked, reason: missError(r).message };
  return { kind: r.miss };
};

/**
 * Ask the user (in the fetch page) and fetch, for a conversation. Rejects with why nothing came (missError): the user
 * declined, the fetch failed and the user closed the page, or the reply was stopped (signal)
 */
export function fetchFromWeb(url: string, mode: 'read' | 'save', { conversationId, signal }: { conversationId?: string; signal?: AbortSignal } = {}): Promise<Fetched> {
  fetchRequest.value?.done({ miss: 'declined' });
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(missError({ miss: 'stopped' }));
    const req = {
      url,
      mode,
      done: (r: FetchAnswer) => {
        signal?.removeEventListener('abort', stop);
        if (fetchRequest.value === req) fetchRequest.value = null;
        logFetch(url, mode, conversationId, outcomeOf(r));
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

/** The fetch page's answer to a request */
type PageAnswer = Extract<FromFetcher, { type: 'page-result' | 'page-error' | 'page-declined' }>;

const jobs = new Map<string, (r: PageAnswer | 'stopped') => void>();
/** Requests made before the frame was ready; then its way to send them */
let queued: { id: string; url: string }[] = [];
let send: ((m: { type: 'page-get'; id: string; url: string } | { type: 'page-cancel'; id: string }) => void) | null = null;

/** The frame is ready (it got hello): what waited goes now */
export function pageFetcherReady(post: NonNullable<typeof send>) {
  send = post;
  for (const q of queued.splice(0)) post({ type: 'page-get', ...q });
}

/** An answer from the frame, to the request it names */
export function pageFetcherAnswer(m: PageAnswer) {
  jobs.get(m.id)?.(m);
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

/**
 * A GET of url that a page or code in the sandbox made, through the fetch page (which asks the user, or remembers a
 * site they allowed); conversationId: the conversation the page or code runs for, when it runs for one
 */
export function fetchForPage(url: string, signal?: AbortSignal, conversationId?: string): Promise<PageFetched> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve({ error: 'Aborted' });
    const id = crypto.randomUUID();
    const stop = () => {
      if (!jobs.has(id)) return;
      send?.({ type: 'page-cancel', id });
      queued = queued.filter((q) => q.id !== id);
      finish('stopped');
    };
    const finish = (r: PageAnswer | 'stopped') => {
      signal?.removeEventListener('abort', stop);
      settle(id);
      if (r === 'stopped') {
        logFetch(url, 'page', conversationId, { kind: 'stopped' });
        return resolve({ error: 'Aborted' });
      }
      switch (r.type) {
        case 'page-result': {
          const { type: _type, id: _id, asked, ...got } = r;
          logFetch(url, 'page', conversationId, { kind: 'fetched', asked, finalUrl: got.url, bytes: got.data.byteLength });
          return resolve(got);
        }
        case 'page-error':
          logFetch(url, 'page', conversationId, { kind: 'failed', asked: r.asked, reason: r.message });
          return resolve({ error: r.message });
        case 'page-declined':
          logFetch(url, 'page', conversationId, { kind: 'declined' });
          return resolve({ error: missError({ miss: 'declined' }).message });
      }
    };
    jobs.set(id, finish);
    signal?.addEventListener('abort', stop, { once: true });
    pageFetcher.value ??= { asking: false };
    if (send) send({ type: 'page-get', id, url });
    else queued.push({ id, url });
  });
}

// ---- the log (Settings → Privacy and data) ----

/** The fetches logged, newest first */
export const listFetchLog = (): Promise<FetchLogEntry[]> => repo.listFetchLog();
export const clearFetchLog = (): Promise<void> => repo.clearFetchLog();
