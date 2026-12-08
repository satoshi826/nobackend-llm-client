import { describe, expect, it } from 'vitest';
import { parsePythonArgs, PYTHON_USAGE } from './python-args';

describe('parsePythonArgs', () => {
  it('reads -c, -m, a file, - and nothing as what runs, with the arguments after it', () => {
    expect(parsePythonArgs(['-c', 'print(1)', 'a', '-x'])).toEqual({ kind: 'code', code: 'print(1)', args: ['a', '-x'], isolated: false });
    expect(parsePythonArgs(['-m', 'json.tool', 'f.json'])).toEqual({ kind: 'module', module: 'json.tool', args: ['f.json'], isolated: false });
    expect(parsePythonArgs(['analyze.py', '--top', '3'])).toEqual({ kind: 'file', path: 'analyze.py', args: ['--top', '3'], isolated: false });
    expect(parsePythonArgs(['-', 'x'])).toEqual({ kind: 'stdin', args: ['x'], isolated: false });
    expect(parsePythonArgs([])).toEqual({ kind: 'stdin', args: [], isolated: false });
  });

  it('takes options clustered, and the value of -c or -m attached', () => {
    expect(parsePythonArgs(['-uBI', 'x.py'])).toEqual({ kind: 'file', path: 'x.py', args: [], isolated: true });
    expect(parsePythonArgs(['-Ic', 'pass'])).toEqual({ kind: 'code', code: 'pass', args: [], isolated: true });
    expect(parsePythonArgs(['-mhttp.server'])).toMatchObject({ kind: 'module', module: 'http.server' });
    expect(parsePythonArgs(['--', '-x.py', 'a'])).toEqual({ kind: 'file', path: '-x.py', args: ['a'], isolated: false });
  });

  it('answers the version and help', () => {
    expect(parsePythonArgs(['-V'])).toEqual({ kind: 'version' });
    expect(parsePythonArgs(['--version'])).toEqual({ kind: 'version' });
    expect(parsePythonArgs(['-h'])).toEqual({ kind: 'help' });
  });

  it('refuses options it does not take, and -c with no code', () => {
    expect(parsePythonArgs(['-O', 'x.py'])).toEqual({ kind: 'error', message: `option -O is not supported in this shell\nusage: ${PYTHON_USAGE}` });
    expect(parsePythonArgs(['--check-hash-based-pycs', 'always'])).toMatchObject({ kind: 'error' });
    expect(parsePythonArgs(['-c'])).toEqual({ kind: 'error', message: `Argument expected for the -c option\nusage: ${PYTHON_USAGE}` });
  });
});
