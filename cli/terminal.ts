// What the CLI shows and asks in the terminal. The answer's text goes to standard output, all else to standard error,
// so an answer can be piped on. Nothing a model or a file says controls the terminal: only this file writes escape codes
import { createInterface, type Interface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { t } from './messages.ts';
import type { Choice, Line, Reply } from './protocol.ts';

export interface Streams {
  stdin: Readable & { isTTY?: boolean };
  stdout: Writable & { isTTY?: boolean };
  stderr: Writable & { isTTY?: boolean };
}

/** Characters that move the cursor, change colours, or show text in another order than it is in: shown as what they are */
const CONTROLS = /[\p{Cc}\p{Bidi_Control}]/gu;
/** Those, and what shows nothing or breaks a line unseen (but for what makes one emoji of two) */
const HIDDEN = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]|(?!(?<=\p{Emoji_Presentation}|\p{Extended_Pictographic}\ufe0f?|\p{Emoji_Modifier})[\ufe0f\u200d])\p{Default_Ignorable_Code_Point}/gu;
const named = (c: string) => {
  if (c === '\n' || c === '\t') return c;
  const code = c.codePointAt(0) ?? 0;
  return code < 0x20 ? String.fromCharCode(0x2400 + code) : code === 0x7f ? '␡' : `<U+${code.toString(16).toUpperCase().padStart(4, '0')}>`;
};
/** What an answer says: as the model wrote it, but for what controls a terminal */
export const answerText = (text: string): string => text.replace(CONTROLS, named);
/** What the user decides by: with nothing in it they do not see */
export const visible = (text: string): string => text.replace(HIDDEN, named);

const COLORS: Record<NonNullable<Line['as']>, string> = { add: '32', del: '31', dim: '2', strong: '1', error: '31' };

/** Lines pasted at once come one after another, this close together */
const PASTE_MS = 30;
/** A question takes answers once no key has come for this long after it is on the screen */
const QUIET_MS = 200;

export class Terminal {
  /** Whether there is a user to ask */
  readonly interactive: boolean;
  private readonly io: Streams;
  private readonly color: boolean;
  private readonly input: Interface | undefined;
  /** The question being asked: takes the line typed. A line typed while nothing is asked answers nothing */
  private answered: ((line: string | undefined) => void) | undefined;
  private atLineStart = true;
  private closed = false;

  /** interrupted: Ctrl-C; ended: the input is over (Ctrl-D) */
  constructor(io: Streams, interrupted: () => void) {
    this.io = io;
    this.interactive = !!io.stdin.isTTY && !!io.stderr.isTTY;
    this.color = !!io.stderr.isTTY && !process.env.NO_COLOR;
    if (!this.interactive) return;
    this.input = createInterface({ input: io.stdin, output: io.stderr, terminal: true, historySize: 0 });
    this.input.on('line', (line) => this.answered?.(line));
    this.input.on('SIGINT', interrupted);
    this.input.on('close', () => {
      this.closed = true;
      this.answered?.(undefined);
    });
  }

  close() {
    this.input?.close();
  }

  /** A piece of the answer */
  write(text: string) {
    const shown = answerText(text.replace(/\r\n/g, '\n'));
    if (!shown) return;
    this.io.stdout.write(shown);
    this.atLineStart = shown.endsWith('\n');
  }

  /** Ends the answer's last line */
  endLine() {
    if (!this.atLineStart) this.io.stdout.write('\n');
    this.atLineStart = true;
  }

  note(...lines: Line[]) {
    this.endLine();
    for (const l of lines) {
      const text = visible(l.text);
      this.io.stderr.write(`${l.as && this.color ? `\x1b[${COLORS[l.as]}m${text}\x1b[0m` : text}\n`);
    }
  }

  /** Resolves once no key has come for a while. What was typed before a question was on the screen, even what the terminal still holds, is no answer to it */
  private quiet(signal: AbortSignal): Promise<void> {
    const { input } = this;
    const { stdin } = this.io;
    return new Promise((resolve) => {
      let timer: NodeJS.Timeout | undefined;
      const again = () => {
        clearTimeout(timer);
        timer = setTimeout(done, QUIET_MS);
      };
      const done = () => {
        clearTimeout(timer);
        stdin.off('keypress', again);
        signal.removeEventListener('abort', done);
        input?.off('close', done);
        resolve();
      };
      stdin.on('keypress', again);
      signal.addEventListener('abort', done);
      input?.on('close', done);
      // Printing a long question held everything up: the time runs from here, not from before it
      setImmediate(again);
    });
  }

  private prompt(text: string) {
    const { input } = this;
    if (!input) return;
    this.endLine();
    // A line begun before is not the start of this one
    if (input.line) {
      input.write(null, { ctrl: true, name: 'e' });
      input.write(null, { ctrl: true, name: 'u' });
    }
    input.setPrompt(text);
    input.prompt();
  }

  /** The next line typed; undefined once the input is over, or the signal aborts */
  private line(signal: AbortSignal): Promise<string | undefined> {
    if (this.closed || signal.aborted) return Promise.resolve(undefined);
    this.prompt('> ');
    return new Promise((resolve) => {
      const done = (line: string | undefined) => {
        this.answered = undefined;
        signal.removeEventListener('abort', aborted);
        resolve(line);
      };
      const aborted = () => {
        this.io.stderr.write('\n');
        done(undefined);
      };
      signal.addEventListener('abort', aborted);
      this.answered = done;
    });
  }

  /** The user's next message, of several lines when pasted so; undefined once the input is over */
  message(): Promise<string | undefined> {
    const { input } = this;
    if (!input || this.closed) return Promise.resolve(undefined);
    this.prompt(`${t('prompt')}> `);
    return new Promise((resolve) => {
      const lines: string[] = [];
      let timer: NodeJS.Timeout | undefined;
      const done = () => {
        this.answered = undefined;
        resolve(lines.length ? lines.join('\n') : undefined);
      };
      this.answered = (line) => {
        clearTimeout(timer);
        if (line === undefined) return done();
        lines.push(line);
        // A paste may end within a line, which the user then ends
        timer = setTimeout(() => {
          if (!input.line) done();
        }, PASTE_MS);
      };
    });
  }

  /** Asks until the user picks a choice, or says something of their own where that means something; null: nobody to ask, or the signal aborted */
  async ask(q: { lines: Line[]; choices: Choice[]; own: string }, signal: AbortSignal): Promise<Reply> {
    this.note(...q.lines);
    if (!this.interactive) return null;
    const width = Math.max(...q.choices.map((c) => c.key.length));
    this.note(...q.choices.map((c) => ({ text: `  ${c.key.padEnd(width)}  ${c.label}` })), ...(q.own ? [{ text: `  ${'…'.padEnd(width)}  ${q.own}` }] : []));
    await this.quiet(signal);
    for (;;) {
      const line = (await this.line(signal))?.trim();
      if (line === undefined) return null;
      const typed = line.toLowerCase().replace(/^yes$/, 'y').replace(/^no$/, 'n');
      const choice = q.choices.find((c) => c.key === typed);
      if (choice) return { key: choice.key };
      if (line && q.own) return { text: line };
    }
  }
}
