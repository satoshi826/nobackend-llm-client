// Service Worker: caches only the app itself (same-origin static files) so it can start offline.
// - never touches requests to other origins such as APIs (conversation content is never cached)
// - the pages are network-first, falling back to cache only on failure (so updates apply immediately): the app, and
//   the key vault when it is on this origin (the app waits for it before its first screen, so it has to open offline
//   too). Not the fetch page (it is for reaching the web) or the sandbox
// - assets/ is cache-first since file names carry a hash; a request that asks not to be stored (cache: 'no-store')
//   passes through: Python's files, which installing it keeps in the database instead (src/lib/sandbox/python.ts)
// - every built script, stylesheet and font is cached at install (PRECACHE, filled in by the build:
//   vite.config.ts serviceWorkerPlugin), so screens that load their code later (components/lazy.tsx)
//   also open offline, and look the same (the first visit loads its fonts before the worker controls the page).
//   Files that did not change keep their cached copy across updates. Not the code of a part only some use (the 3D
//   view: *.on-use.ts, scripts/sw-lists.ts): cached as assets/ is, once used
// - lib/ holds the libraries the app carries (three.js, glTF-Transform, the 3D view: scripts/sw-lists.ts): never cached
//   at install, so no one downloads them before using them; cache-first once used (a folder names its version, a file
//   its hash), and kept across updates while this build or the one before has them. Settings → Running code shows how
//   much of each is kept, fetches the rest through here, and removes them from the cache
//   (src/lib/sandbox/installs.on-use.ts)
// - a tab opened before an update keeps running its build, and may load more of that build's files later (PDF
//   reading, code highlighting), which the host no longer has. So the files of the build before stay cached until
//   the next update; only older ones are removed when a new worker activates. What it never loaded of a part only some
//   use, or of the app's own files under lib/, may be gone: using it says the app was updated
//   (src/lib/sandbox/client.ts)
// - <page>index.html gets redirected to <page> by the host, so the cache key is always the folder
//   (browsers refuse to render a page from a redirected response); the vault's address carries its options after ?,
//   which the key leaves out
// - paths are under the scope: '/' at a domain root, '/repo/' under a subpath (VITE_BASE_PATH)
// - what another app shares to the installed app (the manifest's share_target: a POST of title, text, url and files)
//   is kept in a cache of its own and the page is sent to #/share, which takes it into a new chat's input box
//   (src/lib/shared.ts). Nothing of it goes anywhere else; it stays only until the app takes it
// - the mark the app leaves to tell which storage the browser emptied (src/lib/db/storage-marks.ts) is a cache this
//   worker never writes and never removes
const CACHE = 'app-shell-v3';
/** Where shared items wait for the app: `${SHARED_AT}<id>` the share's text and file names, `${SHARED_AT}<id>/<n>` its files */
const SHARED = 'shared-v1';
/** The app's mark in Cache Storage (src/lib/db/storage-marks.ts): kept across updates */
const MARK = 'storage-mark';
const BASE = new URL(self.registration.scope).pathname;
const ASSETS = `${BASE}assets/`;
const LIB = `${BASE}lib/`;
/** The pages it serves (filled in by the build) */
const PAGES = self.__PAGES__ ?? [BASE];
const SHELL = [...PAGES, `${BASE}favicon.svg`, `${BASE}manifest.webmanifest`];
/** Scripts, stylesheets and fonts of this build (filled in by the build) */
const PRECACHE = self.__PRECACHE__ ?? [];
/** Every file under assets/ in this build, including ones only cached when used (the image tag list) */
const KNOWN = new Set(self.__ASSETS__ ?? []);
/** The carried libraries of this build: each one's folder under lib/ (ending in /) or its file (filled in by the build) */
const LIBS = self.__LIBS__ ?? [];
/** Where the cache keeps the asset list of the build that activated last, for the next one to read */
const LISTED = `${BASE}sw-assets.json`;
/** A real asset, not a page some host returns for a missing file (that must never be cached as a script) */
const isAsset = (res) => res.ok && !(res.headers.get('content-type') ?? '').includes('text/html');
const SHARE_ACTION = `${BASE}share-target`;
const SHARED_AT = `${BASE}shared/`;

/** Keep what was shared, then open the app on #/share (303: the browser goes there with a GET) */
async function takeShare(req) {
  try {
    const form = await req.formData();
    const text = (name) => {
      const v = form.get(name);
      return typeof v === 'string' ? v : '';
    };
    const files = form.getAll('files').filter((f) => typeof f !== 'string' && f.size > 0);
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const cache = await caches.open(SHARED);
    await Promise.all(files.map((f, i) => cache.put(`${SHARED_AT}${id}/${i}`, new Response(f, { headers: { 'Content-Type': f.type || 'application/octet-stream' } }))));
    const meta = { title: text('title'), text: text('text'), url: text('url'), files: files.map((f) => ({ name: f.name, type: f.type })) };
    await cache.put(`${SHARED_AT}${id}`, new Response(JSON.stringify(meta), { headers: { 'Content-Type': 'application/json' } }));
  } catch {
    // Nothing kept: the app opens as it would
  }
  return Response.redirect(new URL('./#/share', self.registration.scope).href, 303);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(SHELL);
      // Only what is not cached yet: unchanged files keep their copy across updates
      const missing = [];
      for (const url of PRECACHE) {
        const hit = await cache.match(url);
        if (!hit || !isAsset(hit)) missing.push(url);
      }
      await cache.addAll(missing);
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k !== CACHE && k !== SHARED && k !== MARK) await caches.delete(k);
      // Drop assets neither this build nor the one before has (none when the one before is not known)
      if (KNOWN.size) {
        const cache = await caches.open(CACHE);
        const before = await cache.match(LISTED).then((r) => r?.json()).catch(() => null);
        if (Array.isArray(before)) {
          const keep = new Set([...KNOWN, ...LIBS, ...before]);
          const libs = [...keep].filter((k) => typeof k === 'string' && k.startsWith(LIB));
          for (const req of await cache.keys()) {
            const path = new URL(req.url).pathname;
            if (path.startsWith(ASSETS) && !keep.has(path)) await cache.delete(req);
            else if (path.startsWith(LIB) && !libs.some((k) => (k.endsWith('/') ? path.startsWith(k) : path === k))) await cache.delete(req);
          }
        }
        await cache.put(LISTED, new Response(JSON.stringify([...KNOWN, ...LIBS]), { headers: { 'Content-Type': 'application/json' } }));
      }
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method === 'POST' && url.origin === self.location.origin && url.pathname === SHARE_ACTION) return event.respondWith(takeShare(req));
  if (req.method !== 'GET' || req.cache === 'no-store') return;
  if (url.origin !== self.location.origin) return; // external (APIs etc.) passes through
  if (req.mode === 'navigate') {
    const page = PAGES.find((p) => url.pathname === p || url.pathname === `${p}index.html`);
    if (!page) return; // other pages (the fetch page, the sandbox) pass through
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && !res.redirected) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(page, copy));
          }
          return res;
        })
        .catch(() => caches.match(page))
    );
    return;
  }
  if (url.pathname.startsWith(ASSETS) || url.pathname.startsWith(LIB)) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          (hit && isAsset(hit) ? hit : null) ||
          // Kept before it is answered, so what fetched it finds it kept (Settings → Running code)
          fetch(req).then(async (res) => {
            if (isAsset(res))
              await caches
                .open(CACHE)
                .then((c) => c.put(req, res.clone()))
                .catch(() => {});
            return res;
          })
      )
    );
  }
});

// How many tabs and windows of the app are open (src/state/worker-update.ts): a page cannot see those that are frozen
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'count-tabs') return;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      event.ports[0]?.postMessage(windows.filter((c) => c.frameType === 'top-level').length);
    })()
  );
});

// A notification of the app (src/state/attention.ts): its window comes to the front on the conversation it is about,
// or the app opens there when no window is left
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const id = event.notification.data?.conversationId;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const app = windows.find((c) => c.frameType === 'top-level' && [BASE, `${BASE}index.html`].includes(new URL(c.url).pathname));
      if (!app) {
        await self.clients.openWindow(typeof id === 'string' ? `${BASE}#/c/${id}` : BASE);
        return;
      }
      await app.focus();
      if (typeof id === 'string') app.postMessage({ type: 'open-conversation', id });
    })()
  );
});
