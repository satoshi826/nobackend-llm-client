// Reloading to run a new build: what this page writes is finished first, so the page going away cuts nothing off.
// The copy in localStorage is brought up to date, the database's writes under way are committed and it is closed, and
// a new Service Worker still installing (caching the new build's files) has taken over, so its writes do not run
// alongside the new page's start.
import { closeDatabaseCleanly } from '../lib/db/schema';
import { messageOf } from '../lib/parse';
import { noteError } from '../lib/error-log';
import { flushStoredData } from './mirror';
import { newWorkerSettled } from './worker-update';

export async function reloadApp() {
  try {
    await flushStoredData();
    await closeDatabaseCleanly();
    await newWorkerSettled(20_000);
  } catch (e) {
    noteError({ source: 'reload', message: messageOf(e) });
  }
  location.reload();
}
