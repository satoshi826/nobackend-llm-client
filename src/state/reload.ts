// Reloading to run a new build: what this page writes is finished first, so the page going away cuts nothing off.
// The copy in localStorage is brought up to date, the database's writes under way are committed and it is closed, and
// a new Service Worker still installing (caching the new build's files) has taken over, so its writes do not run
// alongside the new page's start.
import { closeDatabaseCleanly } from '../lib/db/schema';
import { messageOf } from '../lib/parse';
import { noteError } from '../lib/error-log';
import { flushStoredData } from './mirror';

const WORKER_WAIT_MS = 20_000;

/** Resolves once a Service Worker that is installing or waiting has activated (or failed, or after a while) */
async function newWorkerActive() {
  const reg = await navigator.serviceWorker?.getRegistration().catch(() => undefined);
  const sw = reg?.installing ?? reg?.waiting;
  if (!sw) return;
  await Promise.race([
    new Promise<void>((resolve) => {
      const check = () => (sw.state === 'activated' || sw.state === 'redundant') && resolve();
      sw.addEventListener('statechange', check);
      check();
    }),
    new Promise<void>((resolve) => setTimeout(resolve, WORKER_WAIT_MS))
  ]);
}

export async function reloadApp() {
  try {
    await flushStoredData();
    await closeDatabaseCleanly();
    await newWorkerActive();
  } catch (e) {
    noteError({ source: 'reload', message: messageOf(e) });
  }
  location.reload();
}
