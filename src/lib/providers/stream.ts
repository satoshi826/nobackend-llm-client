// What the chat adapters share in streaming an answer: starting and ending it, and numbering its blocks
import type { ProviderEvent } from './types';
import { parseSSEJson } from './sse';
import { failureOf, isAbort } from './errors';
import { t as tp } from './messages';

/**
 * An answer's events: 'start' once the provider answers, then what `read` makes of the JSON of its stream's events.
 * Not reaching the provider, or an error answer, ends it with that error; the user stopping it, or the connection
 * dropping, ends it with that error after what `close` makes of the blocks left open
 */
export async function* streamAnswer(
  signal: AbortSignal,
  corsHint: string | undefined,
  send: () => Promise<Response>,
  read: (data: AsyncIterable<unknown>, res: Response) => AsyncIterable<ProviderEvent>,
  close: () => Iterable<ProviderEvent>
): AsyncGenerator<ProviderEvent> {
  let res: Response;
  try {
    res = await send();
  } catch (e) {
    yield { type: 'error', error: failureOf(e, corsHint) };
    return;
  }
  if (!res.body) {
    yield { type: 'error', error: { kind: 'server', message: tp('stream.emptyBody') } };
    return;
  }
  yield { type: 'start' };
  try {
    yield* read(parseSSEJson(res.body, signal), res);
  } catch (e) {
    yield* close();
    yield isAbort(e) || signal.aborted
      ? { type: 'error', error: { kind: 'aborted', message: tp('stream.stopped') } }
      : { type: 'error', error: { kind: 'network-or-cors', message: tp('stream.disconnected') } };
  }
}

/** A tool call's input from its JSON arguments: {} for none, and for arguments that do not parse, with the error */
export function parseArgs(args: string): { input: unknown; parseError?: string } {
  try {
    return { input: args ? JSON.parse(args) : {} };
  } catch (e) {
    return { input: {}, parseError: String(e) };
  }
}

/**
 * An answer's blocks numbered in order, for a stream whose text and reasoning come in pieces without blocks of their
 * own: each run of pieces of one kind is a block
 */
export class Blocks {
  private count = 0;
  private open: { kind: 'text' | 'reasoning'; index: number } | undefined;

  /** No block started yet */
  get empty(): boolean {
    return this.count === 0;
  }

  /** A piece of text or reasoning: in the open block when it is of its kind, else in a new one */
  *add(kind: 'text' | 'reasoning', text: string): Generator<ProviderEvent> {
    if (!text) return;
    if (this.open?.kind !== kind) {
      this.open = { kind, index: yield* this.next() };
      yield { type: `${kind}-start`, index: this.open.index };
    }
    yield { type: `${kind}-delta`, index: this.open.index, delta: text };
  }

  /** The next block's number (a tool call's too), the open block closed first */
  *next(): Generator<ProviderEvent, number> {
    yield* this.close();
    return this.count++;
  }

  *close(): Generator<ProviderEvent> {
    if (this.open) yield { type: `${this.open.kind}-end`, index: this.open.index };
    this.open = undefined;
  }
}
