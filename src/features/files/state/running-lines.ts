// The bash lines that take long: since when each runs and what it printed last, for its card. One that ends within
// SHOW_AFTER_MS is never here, so its card shows nothing that goes again at once
import { signal } from '@preact/signals';

const SHOW_AFTER_MS = 3000;

export interface RunningLine {
  /** When it began (Date.now()) */
  since: number;
  /** The last lines it printed so far, as the sandbox sent them ('' before the first) */
  printed: string;
}

/**
 * By tool call. One that ended stays until another line runs: its card shows it until the call's result takes its
 * place, with nothing between them
 */
export const runningLines = signal<Readonly<Record<string, RunningLine>>>({});
const ended = new Set<string>();

/** Follow the line the call runs from now on: told what it printed last, until it ends */
export function followLine(toolCallId: string): { printed(last: string): void; end(): void } {
  // The call's own line before it too: the one that made its plan
  runningLines.value = Object.fromEntries(Object.entries(runningLines.value).filter(([id]) => !ended.has(id)));
  ended.clear();
  const line = { since: Date.now(), printed: '' };
  const show = () => (runningLines.value = { ...runningLines.value, [toolCallId]: { ...line } });
  let shown = false;
  const timer = setTimeout(() => {
    shown = true;
    show();
  }, SHOW_AFTER_MS);
  return {
    printed(last) {
      line.printed = last;
      if (shown) show();
    },
    end() {
      clearTimeout(timer);
      ended.add(toolCallId);
    }
  };
}
