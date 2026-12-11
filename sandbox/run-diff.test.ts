import { describe, expect, it } from 'vitest';
import { runDiff, type RunTree } from './run-diff';

const b = (s: string) => new TextEncoder().encode(s);
const tree = (files: Record<string, string>, dirs: string[]): RunTree => ({ files: new Map(Object.entries(files).map(([p, s]) => [p, b(s)])), dirs: new Set(dirs) });

describe('runDiff', () => {
  it('gives nothing for files left as they were', () => {
    const t = tree({ '/user/a/x.txt': 'x' }, ['/user', '/user/a']);
    expect(runDiff(t, tree({ '/user/a/x.txt': 'x' }, ['/user', '/user/a']))).toEqual([]);
  });

  it('gives folders made outer first, writes, removes, and folders removed inner first', () => {
    const given = tree({ '/user/a/old.txt': 'old', '/user/a/same.txt': 's', '/user/a/d/e/f.txt': 'f' }, ['/user', '/user/a', '/user/a/d', '/user/a/d/e']);
    const found = tree({ '/user/a/same.txt': 'changed', '/user/a/n/m/new.txt': 'new' }, ['/user', '/user/a', '/user/a/n', '/user/a/n/m']);
    expect(runDiff(given, found)).toEqual([
      { op: 'mkdir', path: '/user/a/n' },
      { op: 'mkdir', path: '/user/a/n/m' },
      { op: 'write', path: '/user/a/n/m/new.txt', data: b('new') },
      { op: 'write', path: '/user/a/same.txt', data: b('changed') },
      { op: 'remove', path: '/user/a/old.txt' },
      { op: 'remove', path: '/user/a/d/e/f.txt' },
      { op: 'rmdir', path: '/user/a/d/e' },
      { op: 'rmdir', path: '/user/a/d' }
    ]);
  });

  it('takes a file removed whose bytes were written elsewhere as moved, each pairing once', () => {
    const given = tree({ '/user/a/x.csv': 'same', '/user/a/y.csv': 'same' }, ['/user', '/user/a']);
    const found = tree({ '/user/a/out/x.csv': 'same' }, ['/user', '/user/a', '/user/a/out']);
    expect(runDiff(given, found)).toEqual([
      { op: 'mkdir', path: '/user/a/out' },
      { op: 'rename', from: '/user/a/x.csv', to: '/user/a/out/x.csv' },
      { op: 'remove', path: '/user/a/y.csv' }
    ]);
  });

  it('never takes a file it was not given as removed, and ignores __pycache__', () => {
    const given = tree({ '/user/a/m.py': 'x = 1' }, ['/user', '/user/a']);
    const found = tree({ '/user/a/m.py': 'x = 1', '/user/a/__pycache__/m.cpython-314.pyc': 'bytecode' }, ['/user', '/user/a', '/user/a/__pycache__']);
    expect(runDiff(given, found)).toEqual([]);
    // A file the shell had but did not give (too large, say) is not in either tree: nothing is said of it
    expect(runDiff(tree({}, ['/user', '/user/a']), tree({}, ['/user', '/user/a']))).toEqual([]);
  });
});
