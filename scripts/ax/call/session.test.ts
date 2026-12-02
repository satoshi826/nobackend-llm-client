import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import '../../../src/features';
import { setFileToolsVariant } from '../../../src/features/files';
import { atPath, ensureCatalog, folderPath } from '../../../src/lib/db/catalog';
import { readText } from '../../../src/lib/db/files';
import { conversations } from '../../../src/state/conversations';
import { fetchFixture } from './fixtures';
import { formatStep, runSession, type Step } from './session';

beforeAll(() => {
  // What the browser gives the app: images an attachment shows are measured, and messages being written are drawn per frame
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }));
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));
  // The calls below are the classic file tools'
  setFileToolsVariant('classic');
});
afterAll(() => setFileToolsVariant('bash'));

/** A session of one turn: each call's result */
const results = async (scene: string, steps: Step[], request?: string) => (await runSession(scene, [{ ...(request ? { request } : {}), steps }])).results;

const exists = async (path: string) => {
  await ensureCatalog();
  return atPath(path);
};

describe('a session of calls in a scene', () => {
  it('sets the scene up as the snapshot does, and runs the calls on it: a move out of /attachments/ is refused, a copy is made', async () => {
    const steps: Step[] = [
      { name: 'move_file', arguments: { path: '/attachments/beach.png', to: 'images/beach.png' } },
      { name: 'move_file', arguments: { path: '/attachments/beach.png', to: 'images/beach.png', copy: true } }
    ];
    const [moved, copied] = await results('attachment', steps);
    expect(moved.result).toEqual({ content: expect.stringContaining('copy: true'), isError: true });
    expect(copied.result).toEqual({ content: 'Copied "/attachments/beach.png" to "/user/trip-blog/images/beach.png".', isError: false });
    expect((await exists('trip-blog/images/beach.png'))?.mime).toBe('image/png');
    expect(await exists('trip-blog/index.html')).toBeDefined();
  });

  it('starts every session from the scene: what an earlier one made is gone', async () => {
    const [listed] = await results('attachment', [{ name: 'list_files', arguments: {} }]);
    expect(listed.result?.content).toContain('index.html');
    expect(listed.result?.content).not.toContain('images/beach.png');
  });

  it('gives the result that makes the working folder, and the tools sent from then on', async () => {
    const steps: Step[] = [
      { name: 'write_file', arguments: { path: 'index.html', content: '<p>1</p>' } },
      { name: 'write_file', arguments: { path: '/user/click-counter/index.html', content: '<p>1</p>' } }
    ];
    const [unnamed, made] = await results('no-folder', steps);
    expect(unnamed.result?.isError).toBe(true);
    expect(unnamed.tools).toBeUndefined();
    expect(made.result?.content).toContain('This made the working folder /user/click-counter/');
    expect(made.tools?.added.map((t) => t.function.name)).toContain('preview_page');
    expect(made.tools?.changed.map((t) => t.function.name)).toContain('write_file');
    expect(folderPath(conversations.value.find((c) => c.id === 'c-none')?.workDirId)).toBe('click-counter/');
    expect(formatStep(2, steps[1], made)).toMatch(/^## Call 2: write_file\nResult:\nCreated "\/user\/click-counter\/index.html"[^]*\[app\] From the next request on, these tools are also sent:\n\{"name":"search_files"/);
  });

  it('shows the approval card and the user’s answer: approved by default, declined when the step says so', async () => {
    const [declined, deleted] = await results('working-folder', [
      { name: 'delete_file', arguments: { path: 'notes.md' }, decline: true },
      { name: 'delete_file', arguments: { path: 'notes.md' } }
    ]);
    expect(declined.asked).toEqual([expect.stringMatching(/^An approval card was shown to the user \(Delete file; plan: \{"kind":"delete","path":"\/user\/sales-report\/notes.md".*\); the user declined\.$/)]);
    expect(declined.result).toEqual({ content: 'The user denied running this tool.', isError: true });
    expect(deleted.asked[0]).toMatch(/the user approved\.$/);
    expect(deleted.result).toEqual({ content: 'Deleted "/user/sales-report/notes.md".', isError: false });
  });

  it('answers a fetch from the fixtures, after the fetch page asked; an address not there fails as a fetch fails', async () => {
    const request = 'Save https://example.com/data/q4.csv into the folder and tell me how many rows it has.';
    const [saved, missing, declined] = await results('working-folder', [
      { name: 'fetch_file', arguments: { url: 'https://example.com/data/q4.csv' } },
      { name: 'fetch_file', arguments: { url: 'https://example.com/data/q3.csv' } },
      { name: 'fetch_file', arguments: { url: 'https://example.com/data/q4.csv', path: 'q4-again.csv' }, decline: true }
    ], request);
    expect(saved.asked).toEqual(['The fetch page asked the user whether to save https://example.com/data/q4.csv; the user allowed it.']);
    expect(saved.result?.content).toMatch(/^Saved "\/user\/sales-report\/q4.csv" from https:\/\/example.com\/data\/q4.csv \(text\/csv/);
    expect((await readText((await exists('sales-report/q4.csv'))!.id)).trim().split('\n')).toHaveLength(13);
    expect(missing.asked[0]).toContain('(an address the model put together: the page marks its new parts)');
    expect(missing.result).toEqual({ content: expect.stringContaining('404'), isError: true });
    expect(declined.result?.isError).toBe(true);
    expect(await exists('sales-report/q4-again.csv')).toBeUndefined();
  });

  it('gives arguments that are not JSON back as the app does', async () => {
    const [r] = await results('no-folder', [{ name: 'list_files', arguments: '{"pattern": "/"' }]);
    expect(r.result?.isError).toBe(true);
    expect(r.result?.content).toContain('Could not parse the arguments');
  });
});

describe('what a session leaves', () => {
  it('runs turn after turn, each after the answer that ended the one before, and gives the files before and after each', async () => {
    const page = '/user/click-counter/index.html';
    const { results: r, state } = await runSession('no-folder', [
      { request: 'Make a page.', steps: [{ name: 'write_file', arguments: { path: page, content: '<button>1</button>' } }], answer: 'Made it.' },
      { request: 'Make the button bigger.', steps: [{ name: 'edit_file', arguments: { path: 'index.html', old_string: '<button>', new_string: '<button style="font-size:2em">' } }] }
    ]);
    expect(r.map((x) => x.result?.isError)).toEqual([false, false]);
    expect(state.before['click-counter/index.html']).toBeUndefined();
    expect(state.before['/skills/skill-creator/SKILL.md']?.text).toContain('name: skill-creator');
    expect(state.turns.map((t) => t.files['click-counter/index.html']?.text)).toEqual(['<button>1</button>', '<button style="font-size:2em">1</button>']);
    expect(state.turns.map((t) => t.answer)).toEqual(['Made it.', undefined]);
    expect(state.turns[1].calls[0]).toMatchObject({ name: 'edit_file', arguments: { path: 'index.html' }, result: { isError: false } });
    expect(state.workDir).toBe('click-counter/');
    expect(state.tokens.requests).toBe(4);
  });
});

describe('the fixtures', () => {
  const text = (url: string) => {
    const r = fetchFixture(url);
    return 'data' in r ? new TextDecoder().decode(r.data) : r;
  };

  it('give three.js up to 0.170 as one file, and from 0.171 on with three.core.js beside it, as the real ones are', () => {
    expect(text('https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js')).toContain('export class Scene');
    expect(text('https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.core.js')).toEqual({ miss: 'failed', failure: { kind: 'status', host: 'cdn.jsdelivr.net', status: 404 } });
    expect(text('https://unpkg.com/three@0.172.0/build/three.module.min.js')).toContain("export * from './three.core.js'");
    expect(text('https://cdn.jsdelivr.net/npm/three@0.172.0/build/three.core.js')).toContain('export class Scene');
  });

  it('give Chart.js and p5.js by the addresses their CDNs serve', () => {
    for (const url of [
      'https://cdn.jsdelivr.net/npm/chart.js',
      'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js',
      'https://unpkg.com/chart.js@3.9.1/dist/chart.min.js',
      'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js'
    ])
      expect(text(url), url).toContain('window.Chart = Chart');
    expect(text('https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.min.js')).toMatchObject({ miss: 'failed' });
    for (const url of ['https://cdn.jsdelivr.net/npm/p5@1.9.4/lib/p5.min.js', 'https://unpkg.com/p5', 'https://cdnjs.cloudflare.com/ajax/libs/p5.js/1.9.4/p5.js'])
      expect(text(url), url).toContain('window.p5 = p5');
    expect(text('https://cdn.jsdelivr.net/npm/p5@1.9.4/lib/addons/p5.sound.min.js')).toMatchObject({ miss: 'failed' });
  });

  it('fail an address they do not have: not found on their hosts, unreachable elsewhere', () => {
    expect(text('https://example.com/other.csv')).toEqual({ miss: 'failed', failure: { kind: 'status', host: 'example.com', status: 404 } });
    expect(text('https://files.example.org/a.csv')).toEqual({ miss: 'failed', failure: { kind: 'unreachable', host: 'files.example.org', relay: false } });
  });
});
