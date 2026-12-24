// What a line printed so far, told to the app while it runs, for its card to show that it goes on: the end of it only,
// and not at every write.
import { concat } from '../src/lib/shell/io';
import { PRINTED_MAX } from './shell-protocol';

/** The most lines told */
const LINES = 5;
/** It is told at most this often, in ms */
const EVERY_MS = 500;

const encoder = new TextEncoder();
/** The end of what was written, with `d` after it */
const end = (written: Uint8Array, d: Uint8Array | string) => concat([written, (typeof d === 'string' ? encoder.encode(d) : d).subarray(-PRINTED_MAX)]).slice(-PRINTED_MAX);
/** Its last lines, each as a terminal leaves it after the carriage returns in it (a progress bar's) */
const lastLines = (b: Uint8Array) =>
  new TextDecoder()
    .decode(b)
    .trimEnd()
    .split('\n')
    .slice(-LINES)
    .map((l) => l.trimEnd())
    .map((l) => l.slice(l.lastIndexOf('\r') + 1))
    .join('\n');

export function progress(tell: (printed: string) => void) {
  let line = new Uint8Array();
  let code = new Uint8Array();
  let told = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const changed = () => {
    timer ??= setTimeout(() => {
      timer = undefined;
      const printed = lastLines(concat([line, code]));
      if (printed !== told) tell((told = printed));
    }, EVERY_MS);
  };
  return {
    /** The line's own output: what its code printed on the way there is in it now, or was not for it (a pipe's, a file's) */
    line: (d: Uint8Array | string) => {
      if (!d.length) return;
      line = end(line, d);
      code = new Uint8Array();
      changed();
    },
    /** What its code (python3, node) prints as it runs, which reaches the output only once that ends */
    code: (d: Uint8Array | string) => {
      code = end(code, d);
      changed();
    },
    stop: () => clearTimeout(timer)
  };
}
