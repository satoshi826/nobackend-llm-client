// Object URLs of stored images and videos (decrypted on demand)
import { useEffect, useState } from 'preact/hooks';
import { loadMedia } from '../../state/media';
import { filesVersion } from '../../state/stored';

type Size = 'full' | 'thumb';

/** An item's URL, once asked for, and how many show it */
type UrlEntry = { url?: Promise<string | null>; users: number };

/** The URL of an entry's item. null (deleted, or not readable) is not kept: the item may come back from the trash */
function urlOf(e: UrlEntry, fileId: string, size: Size): Promise<string | null> {
  return (e.url ??= loadNow(fileId, size).then((b) => {
    if (b) return URL.createObjectURL(b);
    e.url = undefined;
    return null;
  }));
}

/** An item's bytes, or null when it has none as the files are now: not as they were before a change made meanwhile */
async function loadNow(fileId: string, size: Size): Promise<Blob | null> {
  for (;;) {
    const at = filesVersion.peek();
    const b = await loadMedia(fileId, size).catch(() => null);
    if (b || at === filesVersion.peek()) return b;
  }
}

function free(e: UrlEntry) {
  if (e.url) void e.url.then((u) => u && URL.revokeObjectURL(u));
}

/** Show an entry's URL; while there is none, it is asked for again as files change. Returns what stops it */
function showUrl(e: UrlEntry, fileId: string, size: Size, show: (url: string | null) => void): () => void {
  let done = false;
  // Called at once too
  const stop = filesVersion.subscribe(() => {
    if (done) return;
    void urlOf(e, fileId, size).then((u) => {
      if (done) return;
      done = u !== null;
      show(u);
    });
  });
  return () => {
    done = true;
    stop();
  };
}

/**
 * Image URLs per item and size. Each is counted while on screen; ones no longer shown are kept for a while (going
 * back to them is instant) and then freed, oldest first
 */
const urls = new Map<string, UrlEntry>();
const KEEP_UNUSED = 60;

function acquire(key: string): UrlEntry {
  const e = urls.get(key) ?? { users: 0 };
  // Map order is recency: the most recently used come last
  urls.delete(key);
  urls.set(key, e);
  e.users++;
  return e;
}

function release(key: string, e: UrlEntry) {
  e.users--;
  // Forgotten while it was shown
  if (urls.get(key) !== e) {
    if (!e.users) free(e);
    return;
  }
  let unused = [...urls.values()].filter((x) => !x.users).length;
  for (const [k, x] of urls) {
    if (unused <= KEEP_UNUSED) break;
    if (x.users) continue;
    urls.delete(k);
    unused--;
    free(x);
  }
}

/** Forget the URLs of deleted items, of every version (each is freed once nothing shows it) */
export function releaseMediaUrls(ids: string[]) {
  const gone = new Set(ids);
  for (const [key, e] of urls) {
    const [, fileId] = key.split(':');
    if (fileId === undefined || !gone.has(fileId)) continue;
    urls.delete(key);
    if (!e.users) free(e);
  }
}

/**
 * The URL of an image: the whole, or its thumbnail. Loads only once `enabled` (e.g. near the screen); version: of the
 * file's content (its current stamp's time), so a new one is loaded, not the one kept
 */
export function useImageUrl(fileId: string | undefined, size: Size = 'full', enabled = true, version?: number): string | null | undefined {
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    setUrl(undefined);
    if (!fileId || !enabled) return;
    const key = `${size}:${fileId}:${version ?? ''}`;
    const e = acquire(key);
    const stop = showUrl(e, fileId, size, setUrl);
    return () => {
      stop();
      release(key, e);
    };
  }, [fileId, size, enabled, version]);
  return url;
}

/**
 * The URL of stored bytes (the whole, or the small copy), made when fileId is set and freed when it changes or the
 * component goes: for videos, too large to keep in the image cache
 */
export function useBlobUrl(fileId: string | undefined, size: Size = 'full'): string | null | undefined {
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    setUrl(undefined);
    if (!fileId) return;
    const e: UrlEntry = { users: 1 };
    const stop = showUrl(e, fileId, size, setUrl);
    return () => {
      stop();
      free(e);
    };
  }, [fileId, size]);
  return url;
}
