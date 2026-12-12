// The shell's worker script: the app imports it bundled into one script (?sandbox-worker, vite.config.ts) and hands its
// text to the sandbox page, which starts it for one run with { job, port }, tells it to stop ({ stop }) at the run's
// time limit or the user's stop, and ends it then. Its other messages are about the workers it started for the run's
// python3 and node (PageNews).
import { runJob } from './shell-host';
import { parseToShellWorker, type PageNews } from './shell-protocol';

let onNews: (m: PageNews) => void = () => {};
/** Aborted when the page stops the line: it ends with what it printed until then */
const stop = new AbortController();
onmessage = async (e: MessageEvent) => {
  const m = parseToShellWorker(e.data);
  if (!m) return;
  if ('stop' in m) return stop.abort();
  if (!('job' in m)) return onNews(m);
  postMessage(
    await runJob(
      m.job,
      m.port,
      {
        post: (msg, transfer = []) => postMessage(msg, { transfer }),
        onNews: (f) => (onNews = f)
      },
      stop.signal
    )
  );
};
