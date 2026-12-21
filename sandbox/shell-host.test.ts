// @vitest-environment node
import { describe, expect, it } from 'vitest';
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
      if (!('pythonStart' in m)) return;
      const port = transfer?.[0];
      if (!(port instanceof MessagePort)) throw new Error('no port');
      port.onmessage = () => {
        port.postMessage({ started: true });
        port.postMessage({ running: true });
        port.postMessage({ out: { stream: 'stdout', bytes: new TextEncoder().encode('python began\n') } });
        port.postMessage({ out: { stream: 'stderr', bytes: new TextEncoder().encode('a warning\n') } });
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
      ['echo first; python3 -c "while True: pass"; echo never', 'first\npython began\n', 'a warning\n']
    ];
    for (const [line, stdout, stderr] of cases) {
      const stop = new AbortController();
      const ch = new MessageChannel();
      // Pyodide's files, asked of the app first
      ch.port1.onmessage = (e: MessageEvent<{ n: number }>) => {
        ch.port1.postMessage({ n: e.data.n, pyodide: { worker: '', mjs: new Blob(), asm: new Blob(), wasm: new Blob(), stdlib: new Blob(), lock: '{}', manifold: { mjs: new Blob(), wasm: new Blob() } } });
      };
      setTimeout(() => stop.abort(), 200);
      const r = await runJob(job(line), ch.port2, busyPage(), stop.signal);
      ch.port1.close();
      if ('error' in r) throw new Error(r.error);
      expect([r.code, dec.decode(r.stdout), dec.decode(r.stderr), r.changes]).toEqual([143, stdout, stderr, []]);
    }
  });
});
