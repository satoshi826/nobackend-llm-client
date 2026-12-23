// Streams between commands: pipes with back-pressure, the shell's own outputs, and helpers commands read and write with.
import type { CommandContext, Gap, Sink, Source } from './types';

const encoder = new TextEncoder();
/** A byte order mark stays, as in bash's commands: what a line writes back is what it read */
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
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
  private next: () => Promise<Uint8Array | null>;
  constructor(next: () => Promise<Uint8Array | null>) {
    this.next = next;
  }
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

/** Collects what is written, up to `max` bytes; past it, throws TooBig */
export class Collector implements Sink {
  private parts: Uint8Array[] = [];
  private size = 0;
  private max: number;
  constructor(max: number) {
    this.max = max;
  }
  async write(d: Uint8Array | string) {
    const b = toBytes(d);
    if (this.size + b.length > this.max) throw new TooBig();
    this.parts.push(b);
    this.size += b.length;
  }
  bytes() {
    return concat(this.parts);
  }
}

const lineBreaks = (b: Uint8Array) => {
  let n = 0;
  for (let i = b.indexOf(10); i >= 0; i = b.indexOf(10, i + 1)) n++;
  return n;
};
const isContinuation = (byte: number | undefined) => byte !== undefined && (byte & 0xc0) === 0x80;

/**
 * Keeps the start and the end of what is written, `head` and `tail` bytes, and counts what is left out between them
 * (Gap). Each part ends at a line break where that keeps at least three quarters of it, else at a whole character
 */
export class Ends implements Sink {
  private first: Uint8Array[] = [];
  private firstSize = 0;
  /** The first byte after the start, once there is one */
  private next: number | undefined;
  private last: Uint8Array[] = [];
  private lastSize = 0;
  private total = 0;
  private breaks = 0;
  private head: number;
  private tail: number;
  constructor(head: number, tail: number) {
    this.head = head;
    this.tail = tail;
  }
  async write(d: Uint8Array | string) {
    let b = toBytes(d);
    this.total += b.length;
    this.breaks += lineBreaks(b);
    if (this.firstSize < this.head) {
      const part = b.subarray(0, this.head - this.firstSize);
      this.first.push(part);
      this.firstSize += part.length;
      b = b.subarray(part.length);
    }
    if (!b.length) return;
    this.next ??= b[0];
    this.last.push(b);
    this.lastSize += b.length;
    // Dropped in steps, so that a stream of small writes is not copied on each one; the byte before the end stays
    if (this.lastSize > 2 * this.tail + 4096) {
      const all = concat(this.last);
      this.last = [all.slice(all.length - this.tail - 1)];
      this.lastSize = this.tail + 1;
    }
  }
  /** What was kept, and where the bytes left out were */
  result(): { bytes: Uint8Array; gap?: Gap } {
    const first = concat(this.first);
    const rest = concat(this.last);
    if (this.total <= this.head + this.tail) return { bytes: concat([first, rest]) };
    // rest holds more than the end: the byte before it is there too
    const last = rest.subarray(rest.length - this.tail);
    const before = rest[rest.length - this.tail - 1];
    // The start ends after a line break, or before a character it would cut
    let h = first.lastIndexOf(10) + 1;
    if (h < (first.length * 3) / 4) for (h = first.length; h > 0 && isContinuation(h < first.length ? first[h] : this.next); h--);
    // The end starts after a line break, or at a whole character
    let t = last.indexOf(10) + 1;
    if (t === 0 || t > last.length / 4) for (t = 0; t < last.length && isContinuation(last[t]); t++);
    const head = first.subarray(0, h);
    const tail = last.subarray(t);
    const breaks = lineBreaks(head);
    const left = this.total - head.length - tail.length;
    const endsLine = (t > 0 ? last[t - 1] : before) === 10;
    return { bytes: concat([head, tail]), gap: { at: head.length, bytes: left, from: breaks + 1, to: this.breaks - lineBreaks(tail) + (endsLine ? 0 : 1) } };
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
