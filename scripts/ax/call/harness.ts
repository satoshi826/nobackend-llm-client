// The page ax:call runs a session in (served by the dev server, in a headless browser): the app's features, and
// runSession for app.ts to call, which gives each call's result as the tester reads it, and what the session left.
import '../../../src/features';
import { formatStep, runSession, type AxState, type Turn } from './session';

declare global {
  interface Window {
    axRun?(scene: string, turns: Turn[]): Promise<{ printed: string[]; state: AxState }>;
  }
}

window.axRun = async (scene, turns) => {
  const steps = turns.flatMap((t) => t.steps);
  const { results, state } = await runSession(scene, turns);
  return { printed: results.map((r, i) => formatStep(i + 1, steps[i], r)), state };
};
