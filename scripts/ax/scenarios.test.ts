import 'fake-indexeddb/auto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import '../../src/features';
import { runSession } from './call/session';
import { runOf, SCENARIOS } from './scenarios';
import { SCENES } from './scenes';

beforeAll(() => {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }));
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));
});

/** Every tool a scene's model may be sent (view/), loaded or not */
const VIEW = join(import.meta.dirname, 'view');
const TOOLS = new Set(
  readdirSync(VIEW, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.md'))
    .flatMap((f) => [...readFileSync(join(VIEW, f), 'utf8').matchAll(/^### (\w+) \(\d+ tokens\)$/gm)].map((m) => m[1]))
);

describe('the scenarios', () => {
  it('have ids of their own, scenes and tools there are', () => {
    expect(new Set(SCENARIOS.map((s) => s.id)).size).toBe(SCENARIOS.length);
    for (const s of SCENARIOS) {
      expect(SCENES.map((x) => x.name)).toContain(s.scene);
      for (const t of [...s.tools, ...(s.shell?.tools ?? []), ...(s.decline ?? []), ...(s.noSave ?? [])]) expect(TOOLS, `${s.id}: ${t}`).toContain(t);
      if (s.heldOut) expect(SCENARIOS.map((x) => x.id), `${s.id} is held out from`).toContain(s.heldOut);
    }
  });

  // A check that a session with no call and no answer passes judges nothing
  for (const s of SCENARIOS)
    it(`${s.id} fails a session that does nothing`, async () => {
      const { state } = await runSession(s.scene, s.requests.map((request) => ({ request, steps: [] })));
      expect(Object.values(s.check(runOf(state)))).toContain(false);
    });
});
