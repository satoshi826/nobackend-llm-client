// Which flows a change needs: every flow has its entry in flows.json, and what is not known needs them all
import { describe, expect, it } from 'vitest';
import { areaOf, areasOf, coversFile, flowsByModule, flowsFor, parseCovers, shardOf, type Known } from './covers';
import recorded from './flows.json';

const cover = (loads: string[], chromium?: number) => ({ seconds: { chromium }, loads });

describe('flows.json', () => {
  const texts = import.meta.glob<string>('./flows/*.ts', { query: '?raw', import: 'default', eager: true });
  const flows = flowsByModule(Object.fromEntries(Object.entries(texts).map(([path, text]) => [path.replace('./flows/', ''), text])));

  it('has an entry for every flow, and none for a flow that is gone (record one: npm run e2e -- --record --flows <name>)', () => {
    expect(Object.keys(recorded)).toEqual([...new Set([...flows.values()].flat())].sort());
  });

  it('is written as it is read', () => {
    const text = coversFile(parseCovers(recorded));
    expect(JSON.parse(text)).toEqual(recorded);
  });
});

it('tells the flows a module is run by: its own, and those of the modules that import it', () => {
  const flow = (name: string) => `export const x: Flow = {\n  name: '${name}',\n`;
  const flows = flowsByModule({
    'helpers.ts': "import type { Page } from 'playwright';\n",
    'back.ts': `import { ask } from './helpers.ts';\n${flow('back')}`,
    'drawer.ts': `import { back } from './back.ts';\n${flow('drawer')}`,
    'chat.ts': `import { ask } from './helpers.ts';\n${flow('chat')}`,
    'index.ts': "import { chat } from './chat.ts';\nimport { back } from './back.ts';\n"
  });
  expect(flows.get('scripts/e2e/flows/helpers.ts')?.toSorted()).toEqual(['back', 'chat', 'drawer']);
  expect(flows.get('scripts/e2e/flows/back.ts')?.toSorted()).toEqual(['back', 'drawer']);
  expect(flows.get('scripts/e2e/flows/chat.ts')).toEqual(['chat']);
});

it('tells code by the folder it is in, and what a flow loads without what every visit does', () => {
  expect(['src/lib/scene/a/b.ts', 'src/lib/parse.ts', 'src/features/media/x.tsx', 'sandbox/node.js'].map(areaOf)).toEqual(['src/lib/scene', 'src/lib', 'src/features/media', 'sandbox']);
  const files = { 'main.js': ['src/main.tsx', 'src/lib/parse.ts'], 'scene.js': ['src/lib/scene/a.ts', 'src/lib/parse.ts'] };
  expect([...areasOf(['main.js', 'scene.js', 'picture.png'], files, new Set(files['main.js']))]).toEqual(['src/lib/scene']);
});

describe('the flows a change needs', () => {
  const known: Known = {
    flows: ['chat', 'scene', 'shell'],
    covers: { chat: cover([]), scene: cover(['src/lib/scene', 'sandbox']), shell: cover(['sandbox']) },
    madeOf: { config: ['vite.config.ts'], files: { 'main.js': ['src/main.tsx'], 'scene.js': ['src/lib/scene/a.ts'], 'node.js': ['sandbox/node.js'], 'odd.js': ['src/lib/odd/a.ts'], 'help.js': ['docs/help.md'] } },
    everyVisit: new Set(['src/main.tsx']),
    modules: new Map([['scripts/e2e/flows/chat.ts', ['chat']]])
  };
  const all = ['chat', 'scene', 'shell'];
  it.each([
    ['code loaded on demand', 'src/lib/scene/a.ts', ['scene']],
    ['a new file beside it', 'src/lib/scene/new.ts', ['scene']],
    ['what two flows load', 'sandbox/node.js', ['scene', 'shell']],
    ['code every visit loads', 'src/main.tsx', all],
    ['code no flow is known to load', 'src/lib/odd/a.ts', all],
    ['the build', 'vite.config.ts', all],
    ['a file nothing is known of', 'public/icon.svg', all],
    ['the runner', 'scripts/e2e/run.ts', all],
    ["a flow's own module", 'scripts/e2e/flows/chat.ts', ['chat']],
    ['a test', 'src/lib/scene/a.test.ts', []],
    ['a doc', 'docs/principles.md', []],
    ['a doc the app is made of', 'docs/help.md', all]
  ])('%s', (_, file, names) => {
    expect([...flowsFor([file], known).names].sort()).toEqual(names);
  });

  it('has a flow not recorded in every one, and says why each file needs what it does', () => {
    const { names, why } = flowsFor(['docs/principles.md', 'src/lib/scene/a.ts'], { ...known, flows: [...known.flows, 'new'] });
    expect([...names].sort()).toEqual(['new', 'scene']);
    expect(why).toEqual(['  new: not in scripts/e2e/flows.json yet', '  docs/principles.md: no flow', '  src/lib/scene/a.ts: the 1 flows that load src/lib/scene']);
  });
});

it('shares the flows over machines so that each has as much to do, none left out', () => {
  const covers = { a: cover([], 100), b: cover([], 60), c: cover([], 50), d: cover([], 10) };
  const flows = ['d', 'c', 'b', 'a', 'unknown'].map((name) => ({ name }));
  const parts = [1, 2].map((n) => shardOf(flows, covers, 'chromium', n, 2).map((f) => f.name));
  expect(parts).toEqual([['a', 'unknown'], ['b', 'c', 'd']]);
  expect(shardOf(flows, covers, 'chromium', 1, 1).map((f) => f.name)).toEqual(['a', 'b', 'c', 'unknown', 'd']);
});
it('gives each machine its part of the flows that draw in 3D, which it runs one after another', () => {
  const covers = { a: cover([], 100), x: cover([], 90), y: cover([], 80), b: cover([], 70), c: cover([], 20) };
  const flows = ['a', 'b', 'c', 'x', 'y'].map((name) => ({ name, draws3d: 'xy'.includes(name) }));
  // By the total alone x and y would go together: 170 s of drawing, while the other machine is done after 100 s
  expect([1, 2].map((n) => shardOf(flows, covers, 'chromium', n, 2).map((f) => f.name))).toEqual([['x'], ['a', 'y', 'b', 'c']]);
});
