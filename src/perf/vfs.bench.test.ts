// The filesystem's own work at 1,000, 10,000 and 50,000 files, in Node (fake-indexeddb stands in for the browser's
// database, so times that read the database say more by how they grow than by their size). Skipped by `npm test`;
// writes the median of 5 runs (after one not counted) of each, in ms, as a Markdown table to the file it is given:
//   VFS_BENCH=tmp/perf/vfs.md npx vitest run src/perf/vfs.bench.test.ts
// Loading the catalog from what is stored (plain, and with a passphrase), resolving paths, listing a folder, moving a
// top folder with a deep subtree, 500 changes at once, and a change heard by 100 listeners; and the tree alone, in
// memory. The files lie in 10 top folders, each with 10 folders three deep.
import 'fake-indexeddb/auto';
import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { db, PREVIEW_CHARS } from '../lib/db/schema';
import { seal, setDataKey } from '../lib/db/sealed';
import { generateDataKey, type DataKey } from '../lib/crypto/data';
import { allFiles, atPath, ensureCatalog, folderAt, resetCatalog, tree, userFs, withTakenPaths } from '../lib/db/catalog';
import { createFile, newFile, setText } from '../lib/db/files';
import { moveFolder } from '../lib/db/paths';
import { onFilesChange } from '../lib/db/changes';
import { folderOf } from '../lib/paths';
import { Tree } from '../lib/vfs/tree';
import type { DirNode, FileNode, Node } from '../lib/vfs/types';
import type { StoreOp } from '../lib/vfs/store';

const SIZES = [1_000, 10_000, 50_000];
const RUNS = 5;

/** Median ms of RUNS runs of fn, after one not counted, by name and size */
const results = new Map<string, Map<number, number>>();
function bench(name: string, n: number, fn: () => unknown) {
  it(name, { timeout: 600_000 }, async () => {
    const times: number[] = [];
    for (let i = 0; i <= RUNS; i++) {
      const t = performance.now();
      await fn();
      if (i) times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    if (!results.has(name)) results.set(name, new Map());
    results.get(name)!.set(n, times[RUNS >> 1]!);
  });
}

afterAll(() => {
  const rows = [...results].map(([name, by]) => `| ${name} | ${SIZES.map((n) => (by.has(n) ? by.get(n)!.toFixed(2) : '–')).join(' | ')} |`);
  if (process.env.VFS_BENCH) writeFileSync(process.env.VFS_BENCH, [`| ms (median of ${RUNS}) | ${SIZES.join(' | ')} |`, `| --- |${SIZES.map(() => ' ---: |').join('')}`, ...rows, ''].join('\n'));
});

const pathOf = (i: number) => `top-${i % 10}/sub-${Math.floor(i / 10) % 10}/deep/er/notes-${i}.md`;

/** The nodes of n files and their folders, as the store keeps them */
function nodesOf(n: number): Node[] {
  const dirs = new Map<string, DirNode>();
  const out: Node[] = [];
  const dirOf = (path: string): string | null => {
    if (!path) return null;
    const had = dirs.get(path);
    if (had) return had.id;
    const name = path.slice(0, -1).split('/').at(-1)!;
    const d: DirNode = { id: `d:${path}`, parent: dirOf(folderOf(path.slice(0, -1))), name, kind: 'dir', createdAt: 1, updatedAt: 1, attrs: {} };
    dirs.set(path, d);
    out.push(d);
    return d.id;
  };
  for (let i = 0; i < n; i++) {
    const path = pathOf(i);
    const text = `# Notes ${i}`;
    const f: FileNode = {
      id: `f${i}`,
      parent: dirOf(folderOf(path)),
      name: path.split('/').at(-1)!,
      kind: 'file',
      createdAt: i,
      updatedAt: i,
      attrs: { origin: { kind: 'made' } },
      mime: 'text/markdown',
      bytes: text.length,
      current: { at: i, by: 'model' },
      preview: text.slice(0, PREVIEW_CHARS)
    };
    out.push(f);
  }
  return out;
}

async function store(n: number, key: DataKey | null) {
  await Promise.all(db().tables.map((t) => t.clear()));
  setDataKey(key);
  const nodes = nodesOf(n);
  await db().nodes.bulkPut(await Promise.all(nodes.map((x) => seal('nodes', x, key))));
  await db().fileData.put(await seal('fileData', { id: 'f0:current', fileId: 'f0', text: '# Notes 0' }, key));
  resetCatalog();
  await ensureCatalog();
}

for (const n of SIZES) {
  describe.runIf(process.env.VFS_BENCH)(`${n} files`, () => {
    beforeAll(() => store(n, null));
    bench('load the catalog (read, build the tree and its paths)', n, async () => {
      resetCatalog();
      await ensureCatalog();
    });
    bench('resolve 1,000 paths', n, () => {
      for (let i = 0; i < 1000; i++) atPath(pathOf((i * 7919) % n));
    });
    bench('list a folder: by the paths of every file', n, () => {
      allFiles().filter((f) => folderOf(f.path) === 'top-3/sub-4/deep/er/');
    });
    bench('list a folder: its children in the tree', n, () => {
      tree.children(folderAt('top-3/sub-4/deep/er/')!.id);
    });
    bench('move a top folder (a tenth of the files, four deep) and back', n, async () => {
      await withTakenPaths(() => moveFolder('top-1/', 'moved/top-1/'));
      await withTakenPaths(() => moveFolder('moved/top-1/', 'top-1/'));
    });
    let batch = 0;
    bench('500 new files in one commit', n, async () => {
      const b = batch++;
      const dir: DirNode = { id: `batch-${b}`, parent: null, name: `batch-${b}`, kind: 'dir', createdAt: 1, updatedAt: 1, attrs: {} };
      const ops: StoreOp[] = [{ op: 'put', node: dir }];
      for (let i = 0; i < 500; i++) {
        const node: FileNode = { id: `b${b}-${i}`, parent: dir.id, name: `n-${i}.md`, kind: 'file', createdAt: 1, updatedAt: 1, attrs: { origin: { kind: 'made' } }, mime: 'text/markdown', bytes: 1, current: { at: 1, by: 'model' }, preview: 'x' };
        ops.push({ op: 'put', node, contents: { current: 'x' } });
      }
      await userFs.commit(ops);
    });
    let one = 0;
    bench('500 new files one by one', n, async () => {
      const b = one++;
      for (let i = 0; i < 500; i++) await createFile(newFile({ id: `o${b}-${i}`, path: `one-${b}/n-${i}.md`, origin: { kind: 'made' }, text: 'x', by: 'model' }), 'x');
    });
    bench('a change heard by 100 listeners', n, async () => {
      const stops = Array.from({ length: 100 }, () => onFilesChange(() => {}));
      await setText('f0', `# Notes 0 ${Math.random()}`, 'user');
      for (const stop of stops) stop();
    });
  });

  describe.runIf(process.env.VFS_BENCH)(`${n} files, with a passphrase`, () => {
    beforeAll(async () => store(n, await generateDataKey()));
    bench('load the catalog with a passphrase (read, decrypt, build the tree and its paths)', n, async () => {
      resetCatalog();
      await ensureCatalog();
    });
  });

  describe.runIf(process.env.VFS_BENCH)(`${n} files, the tree alone (memory)`, () => {
    const nodes = nodesOf(n);
    const t = new Tree();
    t.put(nodes);
    const top = nodes.find((x) => x.kind === 'dir' && x.name === 'top-1')!;
    // The tree alone: what a folder's rename costs in memory
    bench('tree alone: build it with every path', n, () => {
      new Tree().put(nodes);
    });
    bench('tree alone: rename a top folder (its subtree\'s paths again)', n, () => {
      t.put([{ ...top, name: 'renamed' }]);
      t.put([top]);
    });
  });
}
