// The page ax:call runs a session in (served by the dev server, in a headless browser): the app's features, and
// runSession for app.ts to call, which gives each call's result as the tester reads it, and what the session left.
import '../../../src/features';
import { formatStep, runSession, type AxState, type Turn } from './session';

// The same clock for every run of a session (10:00 on 30 November 2026, as scripts/ax/view/ has it): a file's time,
// which ls -l shows, then comes out the same when ax:call runs the session's calls again
const start = new Date(2026, 10, 30, 10, 0, 0).getTime();
const began = performance.now();
Date.now = () => start + Math.floor(performance.now() - began);

declare global {
  interface Window {
    axRun?(scene: string, turns: Turn[]): Promise<{ printed: string[]; images: string[][]; state: AxState }>;
  }
}

window.axRun = async (scene, turns) => {
  const steps = turns.flatMap((t) => t.steps);
  const { results, state } = await runSession(scene, turns);
  const printed = results.map((r, i) => {
    const step = steps[i];
    if (!step) throw new Error(`No call for result ${i + 1}`);
    return formatStep(i + 1, step, r);
  });
  return { printed, images: results.map((r) => r.images ?? []), state };
};
