// What a request starts with stays the same as a conversation goes on (session.ts), so a provider's prompt cache serves
// it: files written, edited and deleted, a skill added by the user, and a tool loaded change no earlier part of it; old
// results left out change it once
import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import '../../src/features';
import type { SessionRequest } from './scenes';
import { runEditingSession } from './session';

let requests: SessionRequest[] = [];

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 10, 30, 10, 0, 0) });
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }));
  requests = await runEditingSession();
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a long editing session', () => {
  it('sends every request with the system prompt and the messages of the one before it, unchanged, at its start, but once, when old results are left out', () => {
    const leftOut = (r: SessionRequest) => JSON.stringify(r.body.messages).split('[Left out').length - 1;
    const prunes: number[][] = [];
    for (const [i, r] of requests.entries()) {
      if (i === 0) continue;
      if (leftOut(r) > leftOut(requests[i - 1])) {
        prunes.push([r.turn, r.step]);
        continue;
      }
      const before = requests[i - 1].body.messages;
      expect(r.body.messages.slice(0, before.length), `turn ${r.turn}, step ${r.step}`).toEqual(before);
    }
    // The model's context (10,000 tokens) is passed at the start of turn 7: every result of turns 1 to 5 that can be
    // got again is left out at once
    expect(prunes).toEqual([[7, 1]]);
  });

  it('sends the same tools until the model loads one', () => {
    const loads = requests.filter((r, i) => i > 0 && JSON.stringify(r.body.tools) !== JSON.stringify(requests[i - 1].body.tools));
    // delete_file, loaded with load_tools in turn 4
    expect(loads.map((r) => [r.turn, r.step])).toEqual([[4, 2]]);
  });
});
