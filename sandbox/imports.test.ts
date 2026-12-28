import { expect, it } from 'vitest';
import { importsOf } from './imports';
import type { CodeScript } from './shell-protocol';

/** The paths found, with whether there may be more */
async function at(files: Record<string, string>, s: Partial<CodeScript> & Pick<CodeScript, 'argv'>) {
  const r = await importsOf({ cwd: '/w', isFile: async (p) => p in files, textAt: async (p) => files[p] }, { kind: 'file', ...(s.path ? { text: files[s.path] } : {}), ...s });
  for (const f of r.imports ?? []) expect(f.text).toBe(files[f.path]);
  return { ...(r.imports && { imports: r.imports.map((f) => f.path) }), ...(r.importsMore && { importsMore: true }) };
}

it('finds what a node script imports, and what those import, in the folders', async () => {
  const files = {
    '/w/src/main.mjs': `import a, { b } from './a.js';\nimport './side';\nexport * from "../lib";\nimport fs from 'fs';\nimport * as T from 'three';\nconst d = await import('./data.json');`,
    '/w/src/a.js': `const { x } = require('./deep/x');\nrequire('./gone');`,
    '/w/src/deep/x.cjs': `require('../a.js');`,
    '/w/src/side.js': '',
    '/w/lib/index.js': '',
    '/w/src/data.json': '{}',
    '/w/src/unused.js': ''
  };
  expect(await at(files, { argv: ['node', 'src/main.mjs'], path: '/w/src/main.mjs' })).toEqual({ imports: ['/w/lib/index.js', '/w/src/a.js', '/w/src/deep/x.cjs', '/w/src/side.js'] });
  expect(await at(files, { argv: ['node', '-e', ''], kind: 'code', text: `require('./src/' + name)` })).toEqual({ importsMore: true });
  expect(await at(files, { argv: ['node', '-e', ''], kind: 'code', text: `require('./src/side')` })).toEqual({ imports: ['/w/src/side.js'] });
});

it('finds what a Python script imports from its folder, packages with their __init__.py', async () => {
  const files = {
    '/w/run.py': `import os, helper as h\nfrom pkg.part import thing\nfrom pkg import (\n  other,  # a module\n  VALUE,\n)\nimport numpy`,
    '/w/helper.py': 'def f():\n    import late',
    '/w/late.py': '',
    '/w/pkg/__init__.py': '',
    '/w/pkg/part.py': 'from . import sibling\nfrom .other import y',
    '/w/pkg/other.py': '',
    '/w/pkg/sibling.py': '',
    '/w/pkg/unused.py': ''
  };
  expect(await at(files, { argv: ['python3', 'run.py'], path: '/w/run.py' })).toEqual({ imports: ['/w/helper.py', '/w/late.py', '/w/pkg/__init__.py', '/w/pkg/other.py', '/w/pkg/part.py', '/w/pkg/sibling.py'] });
  expect(await at(files, { argv: ['python3', '-c', ''], kind: 'code', text: 'import importlib, late\nimportlib.import_module(name)' })).toEqual({ imports: ['/w/late.py'], importsMore: true });
});
