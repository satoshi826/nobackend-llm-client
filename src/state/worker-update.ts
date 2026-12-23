// A new Service Worker installing writes the new build's files (several MB) into Cache Storage. The database is not
// opened or closed while it does: those writes running alongside the database's are a likely way it gets damaged
// (state/reload.ts waits before reloading, app.ts before the first start of a new build opens it).

/** How long the browser is given to tell whether a newer worker is out */
const CHECK_MS = 1500;

/** Whether no other tab or window of the app is open, a frozen one included, as the Service Worker counts them; false when it does not say */
export async function onlyTab(): Promise<boolean> {
  const worker = navigator.serviceWorker?.controller;
  if (!worker) return false;
  const { port1, port2 } = new MessageChannel();
  const count = new Promise<unknown>((resolve) => {
    port1.onmessage = (e) => resolve(e.data);
    setTimeout(resolve, CHECK_MS, null);
  });
  worker.postMessage({ type: 'count-tabs' }, [port2]);
  return (await count) === 1;
}

/**
 * Waits, at most `limit` ms, for a Service Worker installing or waiting to activate (or fail). Returns how long it
 * waited, or null when there was none. Never throws
 */
export async function newWorkerSettled(limit: number, { check = false } = {}): Promise<number | null> {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (!reg) return null;
    const t0 = Date.now();
    if (check && !reg.installing && !reg.waiting && navigator.onLine)
      await Promise.race([reg.update().catch(() => {}), new Promise((resolve) => setTimeout(resolve, CHECK_MS))]);
    const sw = reg.installing ?? reg.waiting;
    if (!sw) return null;
    await Promise.race([
      new Promise<void>((resolve) => {
        const settled = () => (sw.state === 'activated' || sw.state === 'redundant') && resolve();
        sw.addEventListener('statechange', settled);
        settled();
      }),
      new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, limit - (Date.now() - t0))))
    ]);
    return Date.now() - t0;
  } catch {
    return null;
  }
}
