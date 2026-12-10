// python3's command line, as CPython reads it: options first (clustered, as -uB), then what runs (-c CODE, -m
// MODULE, a script's path, or - for stdin; with none, stdin), then its own arguments. Only the options that mean
// something here are taken; any other is refused, as CPython refuses one it does not know (exit 2).

/** What a python3 command line runs, with sys.argv[1:] (args) */
export type PythonArgs =
  | { kind: 'version' }
  | { kind: 'help' }
  | { kind: 'code'; code: string; args: string[]; isolated: boolean }
  | { kind: 'module'; module: string; args: string[]; isolated: boolean }
  | { kind: 'file'; path: string; args: string[]; isolated: boolean }
  | { kind: 'stdin'; args: string[]; isolated: boolean }
  /** Refused: the message for stderr (exit 2) */
  | { kind: 'error'; message: string };

/** The options taken, for --help and the refusal */
export const PYTHON_USAGE = 'python3 [-uBI] [-c CODE | -m MODULE | FILE | -] [ARG]...';

/** Options that need nothing here: output is written as it comes (-u), no bytecode is written (-B) */
const NO_OPS = new Set(['u', 'B']);

/** argv without its name (python3's arguments) */
export function parsePythonArgs(argv: readonly string[]): PythonArgs {
  let isolated = false;
  for (const [i, a] of argv.entries()) {
    if (a === '--version') return { kind: 'version' };
    if (a === '--help') return { kind: 'help' };
    if (a === '--') {
      const [what, ...args] = argv.slice(i + 1);
      return what === undefined ? { kind: 'stdin', args: [], isolated } : runs(what, args, isolated);
    }
    if (a === '-' || !a.startsWith('-')) return runs(a, argv.slice(i + 1), isolated);
    if (a.startsWith('--')) return refuse(a);
    // A cluster of one-letter options; -c and -m take the rest of it, or the next argument, as their value
    for (let j = 1; j < a.length; j++) {
      const c = a.charAt(j);
      if (c === 'c' || c === 'm') {
        const [value, ...args] = j + 1 < a.length ? [a.slice(j + 1), ...argv.slice(i + 1)] : argv.slice(i + 1);
        if (value === undefined) return { kind: 'error', message: `Argument expected for the -${c} option\nusage: ${PYTHON_USAGE}` };
        return c === 'c' ? { kind: 'code', code: value, args, isolated } : { kind: 'module', module: value, args, isolated };
      }
      if (c === 'V') return { kind: 'version' };
      if (c === 'h') return { kind: 'help' };
      if (c === 'I') isolated = true;
      else if (!NO_OPS.has(c)) return refuse(`-${c}`);
    }
  }
  return { kind: 'stdin', args: [], isolated };
}

const runs = (what: string, args: string[], isolated: boolean): PythonArgs => (what === '-' ? { kind: 'stdin', args, isolated } : { kind: 'file', path: what, args, isolated });

const refuse = (option: string): PythonArgs => ({ kind: 'error', message: `option ${option} is not supported in this shell\nusage: ${PYTHON_USAGE}` });
