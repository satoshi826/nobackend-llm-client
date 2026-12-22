// The shell's worker script: the app imports it bundled into one script (?sandbox-worker, vite.config.ts) and hands its
// text to the sandbox page, which starts it for one run with { job, port }, tells it to stop ({ stop }) at the run's
// time limit or the user's stop, and ends it then. Its other messages are about the workers it started for the run's
// python3 and node (PageNews), and the GETs of its curl that the app fetched again (RefetchAnswer).
import { runJob } from './shell-host';
import { parseToShellWorker, type PageNews, type RefetchAnswer } from './shell-protocol';

// What the page puts before this script (sandbox/net.js and the page's network): curl's requests fail saying why
declare const NETWORK: unknown;
declare function explainFetch(
  plain: typeof fetch,
  network: unknown,
  lead: string,
  again: (url: string) => Promise<{ url: string; mime: string; data: ArrayBuffer } | null>,
  blocked: (url: string) => void
): typeof fetch;

let onNews: (m: PageNews) => void = () => {};
/** Aborted when the page stops the line: it ends with what it printed until then */
const stop = new AbortController();
/** GETs the page was asked to have fetched again, by number */
const asked = new Map<number, (a: RefetchAnswer) => void>();
let lastAsked = 0;
const again = (url: string) =>
  new Promise<{ url: string; mime: string; data: ArrayBuffer } | null>((resolve, reject) => {
    const n = ++lastAsked;
    asked.set(n, (a) => {
      asked.delete(n);
      if ('refused' in a) resolve(null);
      else if ('error' in a) reject(new Error(a.error));
      else resolve(a);
    });
    postMessage({ refetch: { n, url } });
  });
const netFetch = typeof explainFetch === 'function' ? explainFetch(self.fetch.bind(self), NETWORK, '', again, (url) => postMessage({ blocked: url })) : undefined;

// WebKit hands a worker that has waited a second or two for a message the next ones up to a second late: what a Python
// that took that long to start printed, and the stop, came after the page had given up on the answer. A timer that
// keeps running (for one line: the page ends the worker with it) has them come at once
setInterval(() => {}, 50);

onmessage = async (e: MessageEvent) => {
  const m = parseToShellWorker(e.data);
  if (!m) return;
  if ('stop' in m) return stop.abort();
  if ('refetched' in m) return asked.get(m.refetched.n)?.(m.refetched);
  if (!('job' in m)) return onNews(m);
  postMessage(
    await runJob(
      m.job,
      m.port,
      {
        post: (msg, transfer = []) => postMessage(msg, { transfer }),
        onNews: (f) => (onNews = f),
        ...(netFetch ? { fetch: netFetch } : {})
      },
      stop.signal
    )
  );
};
