// Streams between commands: pipes with back-pressure, the shell's own outputs, and helpers commands read and write with.
import type { CommandContext, Sink, Source } from './types';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
export const bytes = (s: string) => encoder.encode(s);
export const text = (b: Uint8Array) => decoder.decode(b);
const toBytes = (d: Uint8Array | string) => (typeof d === 'string' ? bytes(d) : d);

/** Thrown into a writer whose reader has gone (bash: SIGPIPE, status 141) */
export class BrokenPipe extends Error {}

/** A stream bigger than the shell holds */
export class TooBig extends Error {}

export const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** What a reader gets: chunks from `next`, and what an earlier reader gave back first */
export class Input implements Source {
  private back: Uint8Array[] = [];
  constructor(private next: () => Promise<Uint8Array | null>) {}
  async read() {
    return this.back.pop() ?? (await this.next());
  }
  unread(chunk: Uint8Array) {
    if (chunk.length) this.back.push(chunk);
  }
}

export const empty = () => new Input(async () => null);
export const fromBytes = (b: Uint8Array) => {
  let done = false;
  return new Input(async () => (done || !b.length ? null : ((done = true), b)));
};

/** A pipe: the writer waits while more than HIGH bytes wait to be read; a write after the reader closed throws */
export class Pipe implements Sink {
  private chunks: Uint8Array[] = [];
  private size = 0;
  private ended = false;
  private gone = false;
  private wake: (() => void) | null = null;
  private drained: (() => void) | null = null;
  static HIGH = 64 * 1024;

  readonly input = new Input(async () => {
    while (!this.chunks.length && !this.ended) await new Promise<void>((r) => (this.wake = r));
    const c = this.chunks.shift() ?? null;
    if (c) this.size -= c.length;
    this.drained?.();
    this.drained = null;
    return c;
  });

  async write(d: Uint8Array | string) {
    if (this.gone) throw new BrokenPipe();
    const b = toBytes(d);
    if (!b.length) return;
    this.chunks.push(b);
    this.size += b.length;
    this.wake?.();
    this.wake = null;
    while (this.size > Pipe.HIGH && !this.gone) await new Promise<void>((r) => (this.drained = r));
  }
  /** The writer is done */
  end() {
    this.ended = true;
    this.wake?.();
    this.wake = null;
  }
  /** The reader is done: later writes throw BrokenPipe */
  close() {
    this.gone = true;
    this.chunks = [];
    this.drained?.();
    this.drained = null;
  }
}

/** Collects what is written, up to `max` bytes; past it: throws TooBig, or keeps the start ('head') or end ('tail') */
export class Collector implements Sink {
  private parts: Uint8Array[] = [];
  size = 0;
  cut = false;
  constructor(
    private max: number,
    private over: 'throw' | 'head' | 'tail'
  ) {}
  async write(d: Uint8Array | string) {
    const b = toBytes(d);
    if (this.size + b.length <= this.max) {
      this.parts.push(b);
      this.size += b.length;
      return;
    }
    if (this.over === 'throw') throw new TooBig();
    this.cut = true;
    if (this.over === 'head') {
      if (this.size < this.max) this.parts.push(b.subarray(0, this.max - this.size));
      this.size = this.max;
      return;
    }
    const all = concat([...this.parts, b]);
    this.parts = [all.subarray(Math.max(0, all.length - this.max))];
    this.size = this.parts[0].length;
  }
  bytes() {
    return concat(this.parts);
  }
}

/** Everything a source gives, up to `max` bytes (TooBig past it) */
export async function readAll(src: Source, max: number): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for (let c = await src.read(); c; c = await src.read()) {
    size += c.length;
    if (size > max) throw new TooBig();
    parts.push(c);
  }
  return concat(parts);
}

/** One line (without its newline) from a source, leaving the rest there; null at the end */
export async function readLine(src: Source, delim = 10): Promise<{ line: string; ended: boolean } | null> {
  const parts: Uint8Array[] = [];
  for (let c = await src.read(); c; c = await src.read()) {
    const at = c.indexOf(delim);
    if (at >= 0) {
      parts.push(c.subarray(0, at));
      src.unread(c.subarray(at + 1));
      return { line: text(concat(parts)), ended: true };
    }
    parts.push(c);
  }
  return parts.length ? { line: text(concat(parts)), ended: false } : null;
}

/** Text split into lines; `last` is whether the text ended with a newline (an empty text has no lines) */
export function splitLines(s: string): { lines: string[]; last: boolean } {
  if (!s) return { lines: [], last: true };
  const last = s.endsWith('\n');
  const lines = (last ? s.slice(0, -1) : s).split('\n');
  return { lines, last };
}

/** Lines joined back, each ended by a newline */
export const joinLines = (lines: string[]) => lines.map((l) => `${l}\n`).join('');

/** What a missing operand or a bad option prints: the message, then GNU's pointer to --help; status 1 unless given */
export async function usageError(ctx: CommandContext, message: string, code = 1): Promise<number> {
  const name = ctx.argv[0];
  await ctx.stderr.write(`${name}: ${message}\nTry '${name} --help' for more information.\n`);
  return code;
}
