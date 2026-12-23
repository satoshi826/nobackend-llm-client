// What the page (page/main.ts) tells the CLI, which prints it and asks the user in the terminal. The page makes the
// words; the CLI knows how a terminal shows them (terminal.ts)
import { fieldsOf, isOneOf, isRecord, listOf, stringOf } from '../src/lib/parse.ts';

const STYLES = ['add', 'del', 'dim', 'strong', 'error'] as const;

/** A line for the terminal, and how it is shown */
export interface Line {
  text: string;
  as?: (typeof STYLES)[number];
}

/** What the user picks by its key */
export interface Choice {
  key: string;
  label: string;
}

/** The user's answer to a question: a choice's key, or words of their own; null: there is no terminal to ask in */
export type Reply = { key: string } | { text: string } | null;

export type Event =
  /** The next piece of the answer's text */
  | { type: 'text'; text: string }
  | { type: 'note'; lines: Line[] }
  /** Asks the user, and waits for `answer(id)`; own: what words of their own mean */
  | { type: 'ask'; id: string; lines: Line[]; choices: Choice[]; own: string }
  /** The fetch page asks, in its own frame (fetch.ts) */
  | { type: 'fetch' }
  /** Nothing runs any more; ok: the answer came to its end */
  | { type: 'idle'; ok: boolean };

/** What the CLI opens the page with */
export interface Opening {
  /** The database of the folder's conversations and settings */
  database: string;
  /** The folder's name in the app */
  folder: string;
  lang: 'ja' | 'en' | 'zh';
  /** Go on with the folder's last conversation */
  last: boolean;
  /** 'provider/model' (the last used one, or the provider's default when not given) */
  model?: string;
}

export const linesOf = (v: unknown): Line[] =>
  listOf(v)
    .map(fieldsOf)
    .map((l) => ({ text: stringOf(l.text) ?? '', ...(isOneOf(STYLES, l.as) ? { as: l.as } : {}) }));

/** An event as it came through the browser's pipe */
export function parseEvent(raw: unknown): Event {
  const e = isRecord(raw) ? raw : {};
  switch (e.type) {
    case 'text':
      return { type: 'text', text: stringOf(e.text) ?? '' };
    case 'note':
      return { type: 'note', lines: linesOf(e.lines) };
    case 'ask':
      return {
        type: 'ask',
        id: stringOf(e.id) ?? '',
        lines: linesOf(e.lines),
        choices: listOf(e.choices)
          .map(fieldsOf)
          .map((c) => ({ key: stringOf(c.key) ?? '', label: stringOf(c.label) ?? '' })),
        own: stringOf(e.own) ?? ''
      };
    case 'fetch':
      return { type: 'fetch' };
    case 'idle':
      return { type: 'idle', ok: e.ok === true };
    default:
      throw new Error(`Not an event of the page: ${JSON.stringify(raw)}`);
  }
}
