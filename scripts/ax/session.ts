// The turns of the scene long-session (scenes.ts), played as the app plays them: what each request sends, and how much
// of it starts as the request before it did (what a provider's prompt cache can serve), which view.test.ts writes out
// (view/session.md) and session.test.ts checks
import { estimateTokens } from '../../src/lib/chat/context';
import { playSession, salesFolder, SCENES, setUpScene, type SessionRequest, type WireBody } from './scenes';

/** Play the session from an empty store, as the scene long-session has it: every request */
export async function runEditingSession(): Promise<SessionRequest[]> {
  const scene = SCENES.find((s) => s.name === 'long-session');
  if (!scene) throw new Error('No scene long-session');
  const requests: SessionRequest[] = [];
  await setUpScene({
    ...scene,
    async setup(conv) {
      await salesFolder(conv);
      await playSession(conv, { contextLength: scene.contextLength, onRequest: (r) => requests.push(r) });
      return [];
    }
  });
  return requests;
}

/** Tokens of what a request sends, in the order a prompt cache reads it: the tools, the system prompt, each message */
function pieces(b: WireBody): string[] {
  const [system, ...rest] = b.messages;
  return [JSON.stringify(b.tools ?? []), JSON.stringify(system), ...rest.map((m) => JSON.stringify(m))];
}

/**
 * Each request's tokens, and how many of them start as the request before it did (whole pieces: the tools, the system
 * prompt, then message by message), which a provider's prompt cache serves when that request was cached
 */
export function prefixTable(requests: SessionRequest[]): { turn: number; step: number; tokens: number; repeated: number }[] {
  let before: string[] = [];
  return requests.map(({ turn, step, body }) => {
    const now = pieces(body);
    let repeated = 0;
    for (const [i, p] of now.entries()) {
      if (p !== before[i]) break;
      repeated += estimateTokens(p);
    }
    before = now;
    return { turn, step, tokens: now.reduce((k, p) => k + estimateTokens(p), 0), repeated };
  });
}
