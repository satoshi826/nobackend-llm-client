// What other apps shared to the installed app (the manifest's share_target), as the service worker kept it (sw/sw.js):
// taken once, and gone from the cache as it is taken. Nothing in it is trusted: each share is parsed here
import { fieldsOf, listOf, stringOf } from './parse';

/** What came in, ready for the input box: its text (title or text, and the address), and its files */
export interface Shared {
  text: string;
  files: File[];
}

/** The cache the service worker keeps shares in, and where under the app's address */
const CACHE = 'shared-v1';
const at = () => new URL('shared/', new URL(import.meta.env.BASE_URL, location.href)).href;

/** One share's text: its text, else its title, and its address unless the text already holds it */
export function sharedText(title: string, text: string, url: string): string {
  const body = text.trim() || title.trim();
  const link = url.trim();
  return [body, link && !body.includes(link) ? link : ''].filter(Boolean).join('\n');
}

/** What waits goes untaken (all data is being deleted) */
export async function dropShared() {
  if (typeof caches !== 'undefined') await caches.delete(CACHE);
}

/** Every share waiting, oldest first, as one; null when there is none (or no cache to keep them, outside a browser) */
export async function takeShared(): Promise<Shared | null> {
  if (typeof caches === 'undefined') return null;
  const cache = await caches.open(CACHE);
  const prefix = at();
  const keys = await cache.keys();
  const metas = keys
    .map((r) => r.url)
    .filter((u) => u.startsWith(prefix) && !u.slice(prefix.length).includes('/'))
    .sort();
  if (!metas.length) return null;
  const texts: string[] = [];
  const files: File[] = [];
  for (const meta of metas) {
    const res = await cache.match(meta);
    const raw: unknown = res ? await res.json().catch(() => null) : null;
    const m = fieldsOf(raw);
    const text = sharedText(stringOf(m.title) ?? '', stringOf(m.text) ?? '', stringOf(m.url) ?? '');
    if (text) texts.push(text);
    const listed = listOf(m.files);
    for (let i = 0; i < listed.length; i++) {
      const f = fieldsOf(listed[i]);
      const file = await cache.match(`${meta}/${i}`);
      if (!file) continue;
      // Bytes in memory, not the cached Blob (docs/principles.md §5: IndexedDB is given only bytes)
      const bytes = await file.arrayBuffer();
      files.push(new File([bytes], stringOf(f.name) || 'shared', { type: stringOf(f.type) ?? '' }));
    }
  }
  for (const r of keys) if (r.url.startsWith(prefix)) await cache.delete(r);
  return { text: texts.join('\n\n'), files };
}
