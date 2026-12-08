// The shell's worker script: the app imports it bundled into one script (?sandbox-worker, vite.config.ts) and hands its
// text to the sandbox page, which starts it for one run with { job, port } and stops it after the run's time limit.
// Later messages from the page are about the Python workers it started for the run's python3 ({ pythonEnded, why }).
import { runJob } from './shell-host';
import type { ShellJob } from './shell-protocol';

let onEnded: (n: number, why: string) => void = () => {};
onmessage = async (e: MessageEvent<{ job: ShellJob; port: MessagePort } | { pythonEnded: number; why: string }>) => {
  if ('pythonEnded' in e.data) return onEnded(e.data.pythonEnded, String(e.data.why));
  postMessage(
    await runJob(e.data.job, e.data.port, {
      post: (m, transfer = []) => postMessage(m, { transfer }),
      onEnded: (f) => (onEnded = f)
    })
  );
};
