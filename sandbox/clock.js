// The one clock of the time limits: it leaves out the time the browser had the app suspended (a phone's screen went
// off), which the time of day and a timer that comes late both take for time that went by. It counts in ticks, none of
// which come while the app is suspended. The build puts this file into the sandbox page's script too, without its
// `export`s (vite.config.ts), so it imports nothing and must not contain a closing script tag.
const TICK_MS = 500;

/** Ticks of this thread's own timers. A hidden page's come as little as once a minute, and time then passes slower here */
export function ownTicks(tick) {
  const timer = setInterval(() => tick(Date.now()), TICK_MS);
  return () => clearInterval(timer);
}

/**
 * Ticks a worker makes, whose timers a hidden page's are not held back with: each is the time of day it was made at, so
 * those that waited for a busy page count in full. With `port` they go there, past this page, however busy it is
 */
export function workerTicks(tick, port) {
  const url = URL.createObjectURL(new Blob([`let to = self; onmessage = (e) => (to = e.ports[0]); setInterval(() => to.postMessage(Date.now()), ${TICK_MS})`], { type: 'text/javascript' }));
  const worker = new Worker(url);
  worker.onmessage = (e) => tick(e.data);
  if (port) worker.postMessage(0, [port]);
  return () => {
    worker.terminate();
    URL.revokeObjectURL(url);
  };
}

/**
 * A clock, from now on. ticks(tick) starts what calls tick with the time of day, and returns what stops it; later(ms)
 * is told of time that its waits do not count. Not for a page whose CSP allows no worker from a blob: unless it gives
 * ticks of its own
 */
export function awakeClock(ticks = typeof document === 'undefined' ? ownTicks : workerTicks, later = () => {}) {
  let at = Date.now();
  let awake = 0;
  let waited = 0;
  let held = 0;
  const waits = new Set();
  /** The time since the last tick, as far as it counts: at most two ticks, when more was between them */
  const since = (t) => Math.min(Math.max(t - at, 0), 2 * TICK_MS);
  const look = () => {
    const now = waited + (held ? 0 : since(Date.now()));
    // (a timer may come a millisecond early by the time of day)
    for (const w of waits) if (now >= w.due - 1 && waits.delete(w)) w.fn();
  };
  const tick = (t) => {
    if (t > at) {
      const ran = since(t);
      const counts = held ? 0 : ran;
      if (t - at > counts) later(t - at - counts);
      awake += ran;
      waited += counts;
      at = t;
    }
    look();
  };
  const stopTicks = ticks(tick);
  return {
    now: () => awake + since(Date.now()),
    after(ms, fn) {
      const w = { due: waited + (held ? 0 : since(Date.now())) + ms, fn };
      waits.add(w);
      // At its time where nothing came between, else with the first tick after it
      const timer = setTimeout(look, ms);
      return () => {
        clearTimeout(timer);
        waits.delete(w);
      };
    },
    hold() {
      tick(Date.now());
      held++;
    },
    release() {
      tick(Date.now());
      if (held) held--;
    },
    stop() {
      stopTicks();
      waits.clear();
    }
  };
}
