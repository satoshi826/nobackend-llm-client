// The page ax:call runs a session in (served by the dev server, in a headless browser): the app's features, and
// runSession for the CLI to call, which gives each call's result as the tester reads it.
import '../../../src/features';
import { formatStep, runSession, type Step } from './session';

declare global {
  interface Window {
    axRun?(scene: string, steps: Step[], request?: string): Promise<string[]>;
  }
}

window.axRun = async (scene, steps, request) => (await runSession(scene, steps, request)).map((r, i) => formatStep(i + 1, steps[i], r));
