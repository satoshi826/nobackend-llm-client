// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runJob, type PageLink } from './shell-host';
import type { PageNews, ShellJob } from './shell-protocol';

const dir = (id: string, path: string) => ({ id, path, kind: 'dir' as const, size: 0, mtime: 0, mode: 0o755, owner: 'user' });
const job = (line: string): ShellJob => ({
  line,
  cwd: '/user',
  env: {},
  tty: true,
  tree: [dir('root', '/'), dir('user', '/user')],
  scratch: [],
  missing: {},
  limits: { stdout: 8000, stderr: 2000, buffer: 1 << 20 },
  code: 'run',
  languages: ['javascript', 'python'],
  curl: true,
  sees: false
});
const dec = new TextDecoder();

/** A page whose code workers print a line, then never end: node's through the page, Python's over its port */
function busyPage(): PageLink {
  let news: (m: PageNews) => void = () => {};
  return {
    post(m, transfer) {
      if ('nodeStart' in m) return news({ nodeOut: m.nodeStart.n, stream: 'stdout', text: 'node began\n' });
      if ('hold' in m && m.hold) return news({ left: { ms: 60_000, url: 'blob:near' } });
      if (!('pythonStart' in m)) return;
      const port = transfer?.[0];
      if (!(port instanceof MessagePort)) throw new Error('no port');
      port.onmessage = () => {
        port.postMessage({ started: true });
        port.postMessage({ running: true });
        port.postMessage({ out: { stream: 'stdout', bytes: new TextEncoder().encode('python began\n') } });
        port.postMessage({ out: { stream: 'stderr', bytes: new TextEncoder().encode('a warning\n') } });
        port.postMessage({ doing: 'bpy.ops.object.convert(), called at line 3 of /user/a.py' });
      };
    },
    onNews(f) {
      news = f;
    }
  };
}

describe('a line stopped while its code runs', () => {
  it('ends with what the line and its code printed until then, and exit status 143', async () => {
    const cases: [string, string, string][] = [
      ['echo first; node -e "for (;;) {}"; echo never', 'first\nnode began\n', ''],
      ['echo first; python3 -c "while True: pass"; echo never', 'first\npython began\n', 'a warning\npython3: stopped in bpy.ops.object.convert(), called at line 3 of /user/a.py\n'],
      ['blender -b --python-expr "while True: pass"', 'python began\n', 'a warning\nblender: stopped in bpy.ops.object.convert(), called at line 3 of /user/a.py\n']
    ];
    for (const [line, stdout, stderr] of cases) {
      const stop = new AbortController();
      const ch = new MessageChannel();
      // Pyodide's files, asked of the app first
      ch.port1.onmessage = (e: MessageEvent<{ n: number } | { printed: string }>) => {
        // Stopped once the code has said all it does
        if ('printed' in e.data) return /node began|a warning/.test(e.data.printed) && stop.abort();
        ch.port1.postMessage({ n: e.data.n, pyodide: { worker: '', mjs: new Blob(), asm: new Blob(), wasm: new Blob(), stdlib: new Blob(), lock: '{}' } });
      };
      const r = await runJob(job(line), ch.port2, busyPage(), stop.signal);
      ch.port1.close();
      if ('error' in r) throw new Error(r.error);
      expect([r.code, dec.decode(r.stdout), dec.decode(r.stderr), r.changes]).toEqual([143, stdout, stderr, []]);
    }
  });
});

describe("a line's waits", () => {
  afterEach(() => void vi.restoreAllMocks());

  it('are within its time, and waited for once where the line is first run to see the code it would run', async () => {
    const run = async (line: string) => {
      const ch = new MessageChannel();
      const timers = vi.spyOn(globalThis, 'setTimeout').mockClear();
      const r = await runJob({ ...job(line), code: 'dry', limitMs: 2000 }, ch.port2);
      ch.port1.close();
      if ('error' in r) throw new Error(r.error);
      return { err: dec.decode(r.stderr), scripts: r.scripts.length, waited: timers.mock.calls.some(([, ms]) => ms === 300 || ms === 30_000) };
    };
    expect(await run('sleep 0.3; echo node')).toEqual({ err: '', scripts: 0, waited: true });
    expect(await run('sleep 30 && node -e "1"')).toEqual({ err: '', scripts: 1, waited: false });
    expect((await run('sleep 0.3; time -p node -e "1"')).waited).toBe(false);
    expect((await run('sleep 30')).err).toBe('sleep: 30 s is longer than the line may run (2 s)\n');
  });

  it('leave out what the app takes to draw a picture, done or failed', async () => {
    const scene = { id: 's', path: '/user/a.glb', kind: 'file' as const, size: 4, mtime: 0, mode: 0o644, owner: 'user' };
    for (const answer of [{ drawn: [{ png: new Blob(['p']), samples: 4, of: 4 }] }, { error: 'no room' }]) {
      const ch = new MessageChannel();
      const events: string[] = [];
      ch.port1.onmessage = (e: MessageEvent<{ n: number; render?: object }>) => {
        if (e.data.render) events.push('drawn');
        ch.port1.postMessage({ n: e.data.n, ...(e.data.render ? answer : { data: new TextEncoder().encode('glTF') }) });
      };
      const base = job('render a.glb');
      await runJob({ ...base, tree: [...base.tree, scene] }, ch.port2, { post: (m) => void ('hold' in m && events.push(m.hold ? 'held' : 'released')), onNews() {} });
      ch.port1.close();
      expect(events).toEqual(['held', 'drawn', 'released']);
    }
  });
});

describe("a conversation's tasks", () => {
  const run = async (line: string, tasks?: ShellJob['tasks']) => {
    const ch = new MessageChannel();
    const r = await runJob({ ...job(line), ...(tasks ? { tasks } : {}) }, ch.port2);
    ch.port1.close();
    if ('error' in r) throw new Error(r.error);
    return { out: dec.decode(r.stdout), err: dec.decode(r.stderr), code: r.code, stops: r.stops, starts: r.starts };
  };
  const two = [
    { n: 1, state: '40% after 3 min', title: 'render a.glb --frames all -o a.mp4' },
    { n: 3, state: 'waiting', title: 'render b.glb --frames all -o b.mp4' }
  ];

  it('are listed by jobs and stopped by kill, by their numbers, once each', async () => {
    expect((await run('jobs', two)).out).toBe('[1] 40% after 3 min  render a.glb --frames all -o a.mp4\n[3] waiting  render b.glb --frames all -o b.mp4\nDo not wait or look again: end your answer, and you are told when one ends.\n');
    expect(await run('kill -9 %3 && jobs; kill 3 2', two)).toEqual({
      out: '[1] 40% after 3 min  render a.glb --frames all -o a.mp4\nDo not wait or look again: end your answer, and you are told when one ends.\n',
      err: 'kill: 3: no task of this number started by a call of this conversation is running\nkill: 2: no task of this number started by a call of this conversation is running\n',
      code: 1,
      stops: [3],
      starts: []
    });
    expect((await run('jobs', [])).out).toBe('no task started by a call of this conversation is running\n');
    expect((await run('wait', two)).err).toMatch(/^wait: a line cannot stay open for a task\. Do not wait or look again/);
  });

  it('are not there for a line that can start none', async () => {
    expect((await run('jobs')).err).toBe('bash: line 1: not supported in this shell: jobs\n');
  });
});
