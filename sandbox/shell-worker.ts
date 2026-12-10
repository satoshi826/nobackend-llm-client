// The shell's worker script: the app imports it bundled into one script (?sandbox-worker, vite.config.ts) and hands its
// text to the sandbox page, which starts it for one run with { job, port } and stops it after the run's time limit.
// Later messages from the page are about the Python workers it started for the run's python3 ({ pythonEnded, why }).
import { runJob } from './shell-host';
import { parseToShellWorker } from './shell-protocol';

let onEnded: (n: number, why: string) => void = () => {};
onmessage = async (e: MessageEvent) => {
  const m = parseToShellWorker(e.data);
  if (!m) return;
  if ('pythonEnded' in m) return onEnded(m.pythonEnded, m.why);
  postMessage(
    await runJob(m.job, m.port, {
      post: (msg, transfer = []) => postMessage(msg, { transfer }),
      onEnded: (f) => (onEnded = f)
    })
  );
};
