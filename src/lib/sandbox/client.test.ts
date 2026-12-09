import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageApi, PageLog, RunResult } from './client';

// The app's side of the sandbox, against stand-ins for the sandbox frame: the frame announces itself on the window, the
// app hands it a private port, and from then on only that port is listened to.
interface Sandbox {
  /** What the app sent over the port */
  got: any[];
  send(m: unknown): void;
  /** Called for each message the app sends */
  onMessage?: (m: any, s: Sandbox) => void;
  /** What the app connected it with: on the page of the allowed sites, those sites and their CSP */
  allow?: { hosts: string[]; csp: string };
  /** Whether it may ask for GETs to be fetched again through the app */
  refetch?: boolean;
}
let sandboxes: Sandbox[];
let ports: MessagePort[];
/** How a sandbox made from now on answers */
let respond: Sandbox['onMessage'];
/** After how long a sandbox made from now on says that the page it was given has started (never: null) */
let startsAfter: number | null;

function frame() {
  const f = {
    removed: false,
    src: '',
    style: {},
    setAttribute() {},
    remove: () => void (f.removed = true),
    contentWindow: {
      postMessage(m: { type: string; allow?: Sandbox['allow']; refetch?: boolean }, _origin: string, [port]: MessagePort[]) {
        expect(m.type).toBe('connect');
        ports.push(port);
        const s: Sandbox = { got: [], send: (x) => {
          port.postMessage(x);
        }, onMessage: respond, allow: m.allow, refetch: m.refetch };
        const starts = startsAfter;
        port.onmessage = (e) => {
          s.got.push(e.data);
          if (e.data.type === 'render' && starts !== null) setTimeout(() => s.send({ type: 'started' }), starts);
          s.onMessage?.(e.data, s);
        };
        sandboxes.push(s);
      }
    }
  };
  return f;
}
type Frame = ReturnType<typeof frame>;

/** A message on the app's window, from `source` */
function post(source: unknown, data: unknown) {
  window.dispatchEvent(Object.assign(new Event('message'), { source, data }));
}
const announce = (f: Frame) => post(f.contentWindow, { type: 'sandbox-ready' });
/** Let messages on the ports go across */
const flush = () => new Promise((r) => setImmediate(r)).then(() => new Promise((r) => setImmediate(r)));

let frames: Frame[];
async function load() {
  vi.resetModules();
  return { ...(await import('./client')), ...(await import('./inspect')) };
}

beforeEach(() => {
  sandboxes = [];
  ports = [];
  frames = [];
  respond = undefined;
  startsAfter = 0;
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', {
    createElement: () => {
      const f = frame();
      frames.push(f);
      return f;
    },
    // The sandbox page loads and announces itself
    body: { append: (f: Frame) => queueMicrotask(() => announce(f)) }
  });
});
afterEach(() => {
  for (const p of ports) p.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('showing a page in the sandbox', () => {
  it('listens only to the sandbox page itself, not to what a shown page posts on the window', async () => {
    const { renderInFrame } = await load();
    const f = frame();
    const stop = renderInFrame(f as unknown as HTMLIFrameElement, '<p>hi</p>', () => {});
    // Something else (the shown page, another frame) claiming to be the sandbox gets no port
    post({}, { type: 'sandbox-ready' });
    post(f.contentWindow, { type: 'something-else' });
    await flush();
    expect(sandboxes).toHaveLength(0);

    announce(f);
    await vi.waitFor(() => expect(sandboxes[0]?.got[0]).toEqual({ type: 'render', html: '<p>hi</p>' }));
    stop();
  });

  it('answers the calls a page may make, checks what it sent, and refuses the rest', async () => {
    const { renderInFrame } = await load();
    const read = vi.fn(async (path: string) => (path === 'boom.txt' ? Promise.reject(new Error('cannot read')) : `text of ${path}`));
    const api: PageApi = { files: { list: async () => ['a.txt'], read, write: async () => {} } };
    const f = frame();
    const stop = renderInFrame(f as unknown as HTMLIFrameElement, '', () => {}, { page: { path: 'index.html', files: {}, api } });
    announce(f);
    await vi.waitFor(() => expect(sandboxes[0]?.got[0]).toMatchObject({ type: 'render', path: 'index.html', api: ['files.list', 'files.read', 'files.write'] }));

    const s = sandboxes[0];
    s.send({ type: 'call', id: 1, name: 'files.read', args: { path: 'a.txt' } });
    s.send({ type: 'call', id: 2, name: 'files.read', args: { path: 5 } });
    s.send({ type: 'call', id: 3, name: 'chat', args: { prompt: 'hi' } });
    s.send({ type: 'call', id: 4, name: 'files.read', args: { path: 'boom.txt' } });
    s.send({ type: 'call', id: '5', name: 'files.list' });
    await vi.waitFor(() => expect(s.got.filter((m) => m.type === 'callResult')).toHaveLength(4));
    await flush();
    const results = Object.fromEntries(s.got.filter((m) => m.type === 'callResult').map(({ id, ...r }) => [id, r]));
    expect(results).toEqual({
      1: { type: 'callResult', value: 'text of a.txt' },
      2: { type: 'callResult', error: 'path must be a string' },
      3: { type: 'callResult', error: 'chat is not available to this page' },
      4: { type: 'callResult', error: 'cannot read' }
    });
    expect(read).not.toHaveBeenCalledWith(5);
    stop();
  });

  it('gives a page without calls no answer to them', async () => {
    const { renderInFrame } = await load();
    const f = frame();
    const stop = renderInFrame(f as unknown as HTMLIFrameElement, '', () => {}, { page: { path: 'index.html', files: {} } });
    announce(f);
    await vi.waitFor(() => expect(sandboxes[0]?.got).toHaveLength(1));
    sandboxes[0].send({ type: 'call', id: 1, name: 'files.list' });
    await flush();
    expect(sandboxes[0].got.filter((m) => m.type === 'callResult')).toEqual([]);
    stop();
  });

  it('passes on console lines and saved storage only in their own shape', async () => {
    const { renderInFrame, STORAGE_LIMIT } = await load();
    const logs: PageLog[][] = [];
    const save = vi.fn();
    const f = frame();
    const stop = renderInFrame(f as unknown as HTMLIFrameElement, '', () => {}, { page: { path: 'index.html', files: {}, storage: { items: () => ({ theme: 'dark' }), save } }, onLog: (l) => logs.push(l) });
    announce(f);
    await vi.waitFor(() => expect(sandboxes[0]?.got[0]).toMatchObject({ storage: { theme: 'dark' } }));
    const s = sandboxes[0];
    s.send({ type: 'log', entries: [{ level: 'log', text: 'x'.repeat(2000) }, { level: 'alert', text: 'odd level' }, { level: 'error', text: 5 }, null, { level: 'csp', text: 'blocked' }] });
    s.send({ type: 'storage', items: { a: '1' } });
    s.send({ type: 'storage', items: { a: 1 } });
    s.send({ type: 'storage', items: { big: 'x'.repeat(STORAGE_LIMIT + 1) } });
    s.send({ type: 'storage', items: ['a'] });
    await vi.waitFor(() => expect(logs).toHaveLength(1));
    await flush();
    expect(logs[0]).toEqual([
      { level: 'log', text: 'x'.repeat(1000) },
      { level: 'csp', text: 'blocked' }
    ]);
    expect(save.mock.calls).toEqual([[{ a: '1' }]]);
    stop();
  });

  it('keeps of a page\'s storage only what storage can hold, as the page sent it', async () => {
    const { cleanStorage, STORAGE_LIMIT } = await load();
    expect(cleanStorage({ a: '1' })).toEqual({ a: '1' });
    expect(cleanStorage({ a: 1 })).toBeNull();
    expect(cleanStorage(['a'])).toBeNull();
    expect(cleanStorage('x')).toBeNull();
    expect(cleanStorage({ big: 'x'.repeat(STORAGE_LIMIT) })).toBeNull();
  });

  it('removes a page that stops answering, and one whose sandbox never loads', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const { renderInFrame } = await load();
    const f = frame();
    const stuck = vi.fn();
    const stop = renderInFrame(f as unknown as HTMLIFrameElement, '', stuck);
    announce(f);
    await vi.waitFor(() => expect(sandboxes).toHaveLength(1));
    // Answering each check keeps it shown
    sandboxes[0].onMessage = (m, s) => m.type === 'ping' && s.send({ type: 'pong', n: m.n });
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(1000);
      await flush();
    }
    expect(stuck).not.toHaveBeenCalled();
    // An endless loop: no more answers
    sandboxes[0].onMessage = undefined;
    await vi.advanceTimersByTimeAsync(7000);
    expect(stuck).toHaveBeenCalledOnce();
    stop();

    const never = vi.fn();
    renderInFrame(frame() as unknown as HTMLIFrameElement, '', never);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(never).toHaveBeenCalledOnce();
    // Closed before it loads: nothing more happens
    const closed = vi.fn();
    renderInFrame(frame() as unknown as HTMLIFrameElement, '', closed)();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(closed).not.toHaveBeenCalled();
  });
});

describe('trying a page in the sandbox', () => {
  it('starts it with the page\'s localStorage, or an empty one with freshStorage, names its files under its root, and reads back its text', async () => {
    const { inspectPage } = await load();
    respond = (m, s) => m.type === 'eval' && s.send({ type: 'evalResult', id: m.id, result: 'shown text' });
    const page = { path: 'index.html', files: {}, root: '/user/game/', storage: { items: () => ({ best: '9' }), save() {} } };
    const kept = await inspectPage('<p>hi</p>', page, { waitMs: 0 });
    const fresh = await inspectPage('<p>hi</p>', page, { waitMs: 0, freshStorage: true });
    expect(kept.text).toBe('shown text');
    expect(sandboxes[0].got[0]).toMatchObject({ type: 'render', root: '/user/game/', storage: { best: '9' } });
    expect(sandboxes[1].got[0].type).toBe('render');
    expect(sandboxes[1].got[0].storage).toBeUndefined();
    expect(fresh.text).toBe('shown text');
    expect(frames.every((f) => f.removed)).toBe(true);
  });
  it('tells a script past its time limit, the page answering, from a page that stops answering, and when that began', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const { inspectPage, SCRIPT_MS, STUCK_MS } = await load();
    /** A page that answers checks while `answers()`, and reads of its text, but never ends the script */
    let answers = () => true;
    respond = (m, s) => {
      if (!answers()) return;
      if (m.type === 'ping') s.send({ type: 'pong', n: m.n });
      if (m.type === 'eval' && m.code !== 'await forever()') s.send({ type: 'evalResult', id: m.id, result: 'shown text' });
    };
    const settle = async <T,>(p: Promise<T>) => {
      let done = false;
      void p.then(() => (done = true));
      while (!done) await vi.advanceTimersByTimeAsync(500);
      return p;
    };
    const waiting = await settle(inspectPage('<p>hi</p>', undefined, { waitMs: 1000, script: 'await forever()' }));
    expect(waiting).toMatchObject({ scriptTimedOut: true, text: 'shown text' });
    expect(waiting.closed).toBeUndefined();
    // Busy from 2 s after it opened: closed STUCK_MS later, during the wait
    const opened = Date.now();
    answers = () => Date.now() - opened < 2000;
    const busy = await settle(inspectPage('<p>hi</p>', undefined, { waitMs: 10_000 }));
    expect(busy.closed).toEqual({ stuck: 'wait', at: expect.any(Number) });
    expect((busy.closed as { at: number }).at).toBeLessThan(2000);
    expect(Date.now() - opened).toBeLessThan(2000 + STUCK_MS + 1500);
    // Busy from the script on
    let sent = Infinity;
    respond = (m, s) => {
      if (m.type === 'eval' && m.code === 'await forever()') sent = Date.now();
      if (Date.now() >= sent) return;
      if (m.type === 'ping') s.send({ type: 'pong', n: m.n });
    };
    const looping = await settle(inspectPage('<p>hi</p>', undefined, { waitMs: 1500, script: 'await forever()' }));
    expect(looping.closed).toMatchObject({ stuck: 'script' });
    expect(SCRIPT_MS).toBeGreaterThan(STUCK_MS);
    expect(frames.every((f) => f.removed)).toBe(true);
  });

  it('counts the wait, and how long the page went without answering, from the start the sandbox tells', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const { inspectPage, STUCK_MS } = await load();
    // Setting the page up takes the sandbox 3 s (a slow device): the page still gets its whole wait
    startsAfter = 3000;
    respond = (m, s) => {
      if (m.type === 'ping') s.send({ type: 'pong', n: m.n });
      if (m.type === 'eval') s.send({ type: 'evalResult', id: m.id, result: 'shown text' });
    };
    const r = inspectPage('<p>hi</p>', undefined, { waitMs: 1000 });
    const read = () => sandboxes[0]?.got.some((m) => m.type === 'eval');
    await vi.advanceTimersByTimeAsync(3900);
    expect(read()).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(read()).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await r).toMatchObject({ text: 'shown text' });
    // A page that never answers once started is closed STUCK_MS after its start, told as stuck from its start
    respond = undefined;
    const busy = inspectPage('<p>hi</p>', undefined, { waitMs: 10_000 });
    let closed = false;
    void busy.then(() => (closed = true));
    await vi.advanceTimersByTimeAsync(3000 + STUCK_MS);
    expect(closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await busy).toMatchObject({ closed: { stuck: 'wait', at: 0 } });
  });

  it('says the page did not start when its sandbox never announces itself, or never starts it, within the time limit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const { inspectPage, RUN_TIMEOUT_MS } = await load();
    startsAfter = null;
    const unstarted = inspectPage('<p>hi</p>', undefined, { waitMs: 0 });
    await vi.advanceTimersByTimeAsync(RUN_TIMEOUT_MS);
    expect(await unstarted).toMatchObject({ closed: { notStarted: true }, text: '' });
    expect(sandboxes[0].got.map((m) => m.type)).toEqual(['render']);
    vi.stubGlobal('document', { createElement: () => frame(), body: { append() {} } });
    const unloaded = inspectPage('<p>hi</p>', undefined, { waitMs: 0 });
    await vi.advanceTimersByTimeAsync(RUN_TIMEOUT_MS);
    expect(await unloaded).toMatchObject({ closed: { notStarted: true }, text: '' });
  });
});

describe('picturing a tried page', () => {
  it('lays it out at the view asked for, keeps its WebGL drawings, and sends the library with the picture asked for', async () => {
    const { inspectPage } = await load();
    respond = (m, s) => {
      if (m.type === 'eval') s.send({ type: 'evalResult', id: m.id, result: 'text' });
      // What arrives is checked: only an ImageBitmap is a picture
      if (m.type === 'shot') s.send({ type: 'shotResult', id: m.id, image: 'not a picture' });
    };
    const r = await inspectPage('<p>hi</p>', undefined, { waitMs: 0, screenshot: true, view: 'phone' });
    expect(frames[0].style).toMatchObject({ cssText: expect.stringContaining('width:375px;height:812px') });
    expect(sandboxes[0].got[0]).toMatchObject({ type: 'render', keepDrawings: true });
    const shot = sandboxes[0].got.find((m) => m.type === 'shot');
    expect(shot.code).toContain('domToCanvas');
    expect(r.screenshot).toEqual({ error: expect.any(String) });
    expect(r.text).toBe('text');
  });

  it('says why there is no picture in one clause, with the text it read, and asks for none unless asked', async () => {
    const { inspectPage } = await load();
    let error = 'no canvas';
    respond = (m, s) => {
      if (m.type === 'eval') s.send({ type: 'evalResult', id: m.id, result: 'text' });
      if (m.type === 'shot') s.send({ type: 'shotResult', id: m.id, error });
    };
    expect(await inspectPage('<p>hi</p>', undefined, { waitMs: 0, screenshot: true })).toMatchObject({ screenshot: { error: 'no canvas' }, text: 'text' });
    error = 'Failed to draw\n  the canvas.';
    expect((await inspectPage('<p>hi</p>', undefined, { waitMs: 0, screenshot: true })).screenshot).toEqual({ error: 'Failed to draw the canvas' });
    const plain = await inspectPage('<p>hi</p>', undefined, { waitMs: 0 });
    expect(plain.screenshot).toBeUndefined();
    expect(sandboxes[2].got.some((m) => m.type === 'shot')).toBe(false);
    expect(sandboxes[2].got[0].keepDrawings).toBeUndefined();
    expect(frames[2].style).toMatchObject({ cssText: expect.stringContaining('width:1024px;height:768px') });
  });
});

describe('running code in the sandbox', () => {
  it('sends the code and its files, and gives back the output in its own shape only', async () => {
    const { runJavaScript, runText } = await load();
    let run: any;
    respond = (m, s) => {
      run = m;
      s.send({ type: 'result', id: 'someone-else', logs: ['not mine'] });
      s.send({ type: 'result', id: m.id, logs: [1, 'line'], result: 42, error: 'boom' });
    };
    const r: RunResult = await runJavaScript('return 1', { files: { 'a.csv': 'x,y' } });
    expect(run).toMatchObject({ type: 'run', code: 'return 1', files: { 'a.csv': 'x,y' }, dom: false });
    expect(r).toEqual({ logs: ['1', 'line'], result: undefined, error: 'boom' });
    expect(runText({ logs: ['a'], result: '2' })).toBe('a\n→ 2');
    expect(runText(r)).toBe('1\nline\nError: boom');
    // Worker runs share one frame
    expect(frames).toHaveLength(1);
    expect(frames[0].removed).toBe(false);
  });

  it('runs code on the sandbox page of what it reaches, in one shared frame for each, and of the allowed sites one for the latest list', async () => {
    const { runJavaScript } = await load();
    respond = (m, s) => s.send({ type: 'result', id: m.id, logs: [] });
    await runJavaScript('1');
    await runJavaScript('1', { reach: 'web' });
    await runJavaScript('1', { reach: ['esm.sh'] });
    await runJavaScript('1', { reach: 'web' });
    await runJavaScript('1', { reach: ['esm.sh'] });
    expect(frames.map((f) => f.src)).toEqual(['/sandbox/', '/sandbox/web/', '/sandbox/allowlist/']);
    // The page of the allowed sites is told them, and their CSP, as it connects; the others are told nothing
    expect(sandboxes.map((s) => s.allow?.hosts)).toEqual([undefined, undefined, ['esm.sh']]);
    expect(sandboxes[2].allow?.csp).toContain('connect-src wss://esm.sh https://esm.sh;');
    // Another list: a frame of its own, the last one's removed
    await runJavaScript('1', { reach: ['esm.sh', 'unpkg.com', '*'] });
    expect(frames[2].removed).toBe(true);
    expect(sandboxes[3].allow?.hosts).toEqual(['esm.sh', 'unpkg.com']);
  });

  it('gives the sites not allowed that a run or a shown page asked for, as hosts only', async () => {
    const { renderInFrame, runJavaScript } = await load();
    respond = (m, s) => s.send({ type: 'result', id: m.id, logs: [], blocked: ['api.example.com', 'api.example.com', 'https://x.example/', 5] });
    expect((await runJavaScript('1', { reach: [] })).blocked).toEqual(['api.example.com']);
    const hosts: string[] = [];
    const f = frame();
    const stop = renderInFrame(f as unknown as HTMLIFrameElement, '', () => {}, { reach: [], onBlocked: (h) => hosts.push(h) });
    announce(f);
    await vi.waitFor(() => expect(sandboxes).toHaveLength(2));
    for (const host of ['cdn.example.com', 'not a host', 7]) sandboxes[1].send({ type: 'blocked', host });
    await vi.waitFor(() => expect(hosts).toEqual(['cdn.example.com']));
    stop();
  });

  it('hands over only to the page that announced itself first: code that sends its frame to another sandbox page gets nothing', async () => {
    const { renderInFrame, runJavaScript } = await load();
    respond = (m, s) => m.type === 'run' && s.send({ type: 'result', id: m.id, logs: [] });
    await runJavaScript('1');
    // The shared frame, now on a page that reaches more, announces itself again
    announce(frames[0]);
    await flush();
    expect(sandboxes).toHaveLength(1);

    const f = frame();
    const stop = renderInFrame(f as unknown as HTMLIFrameElement, '<p>hi</p>', () => {});
    announce(f);
    await vi.waitFor(() => expect(sandboxes).toHaveLength(2));
    announce(f);
    await flush();
    expect(sandboxes).toHaveLength(2);
    stop();
  });

  it('runs code on the page in a frame of its own, removed afterwards', async () => {
    const { runJavaScript } = await load();
    respond = (m, s) => s.send({ type: 'result', id: m.id, logs: [], result: 't' });
    expect(await runJavaScript('return document.title', { dom: true })).toEqual({ logs: [], result: 't', error: undefined });
    expect(frames[0].removed).toBe(true);
  });

  it('stops a run with no answer after its time limit, and gives the next run a fresh sandbox', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { runJavaScript, RUN_TIMEOUT_MS } = await load();
    const p = runJavaScript('while (true) {}');
    await vi.advanceTimersByTimeAsync(RUN_TIMEOUT_MS + 2000);
    expect((await p).error).toBe(`Stopped: no answer within ${RUN_TIMEOUT_MS + 2000} ms.`);
    expect(frames[0].removed).toBe(true);

    void runJavaScript('return 1');
    await vi.waitFor(() => expect(frames).toHaveLength(2));
  });

  it('stops a run when asked, with what it logged until then as the sandbox answers the stop', async () => {
    const { runJavaScript } = await load();
    respond = (m, s) => m.type === 'stop' && s.send({ type: 'result', id: m.id, logs: ['so far'], result: 'not a result', stopped: 'user' });
    const ctrl = new AbortController();
    const p = runJavaScript('console.log("so far"); while (true) {}', { signal: ctrl.signal });
    await vi.waitFor(() => expect(sandboxes[0]?.got[0]?.type).toBe('run'));
    ctrl.abort();
    expect(await p).toEqual({ logs: ['so far'], result: undefined, error: 'Stopped by the user.' });
    expect(sandboxes[0].got[1]).toEqual({ type: 'stop', id: sandboxes[0].got[0].id });
    // The shared frame stays for the next run
    expect(frames[0].removed).toBe(false);
  });

  it('gives the time limit as the error of a run stopped by it, with what it logged', async () => {
    const { runJavaScript } = await load();
    respond = (m, s) => s.send({ type: 'result', id: m.id, logs: ['started'], stopped: 'time' });
    expect(await runJavaScript('while (true) {}')).toEqual({ logs: ['started'], result: undefined, error: 'Stopped after 10 s.' });
  });

  it('takes a stop the sandbox does not answer as stopped with nothing printed, after a moment', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { runJavaScript } = await load();
    const ctrl = new AbortController();
    const p = runJavaScript('while (true) {}', { signal: ctrl.signal });
    await vi.waitFor(() => expect(sandboxes[0]?.got[0]?.type).toBe('run'));
    ctrl.abort();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toEqual({ logs: [], result: undefined, error: 'Stopped by the user.' });
  });

  it('stops code on the page by removing its frame, and one stopped before it starts is never sent', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { runJavaScript, RUN_TIMEOUT_MS } = await load();
    const p = runJavaScript('while (true) {}', { dom: true });
    await vi.advanceTimersByTimeAsync(RUN_TIMEOUT_MS);
    expect(await p).toEqual({ logs: [], result: undefined, error: 'Stopped after 10 s.' });
    expect(frames[0].removed).toBe(true);
    const ctrl = new AbortController();
    ctrl.abort();
    expect(await runJavaScript('return 1', { signal: ctrl.signal })).toEqual({ logs: [], result: undefined, error: 'Stopped by the user.' });
    expect(sandboxes.slice(1).every((s) => s.got.length === 0)).toBe(true);
  });
});

describe('fetching again through the app what a site refused the sandbox', () => {
  const bytes = () => new TextEncoder().encode('[1, 2]').buffer as ArrayBuffer;

  it('is offered to the sandbox only in a build that set it', async () => {
    const { renderInFrame, refetchThrough } = await load();
    const without = frame();
    const stop = renderInFrame(without as unknown as HTMLIFrameElement, '', () => {}, { reach: 'web' });
    announce(without);
    await vi.waitFor(() => expect(sandboxes).toHaveLength(1));
    expect(sandboxes[0].refetch).toBeUndefined();
    sandboxes[0].send({ type: 'refetch', id: 1, url: 'https://a.example/x.json' });
    await vi.waitFor(() => expect(sandboxes[0].got.find((m) => m.type === 'refetched')).toEqual({ type: 'refetched', id: 1, error: 'The app does not fetch it again.' }));
    stop();

    refetchThrough(async () => ({ url: 'https://a.example/x.json', mime: 'application/json', data: bytes() }));
    const f = frame();
    const stop2 = renderInFrame(f as unknown as HTMLIFrameElement, '', () => {}, { reach: 'web' });
    announce(f);
    await vi.waitFor(() => expect(sandboxes).toHaveLength(2));
    expect(sandboxes[1].refetch).toBe(true);
    stop2();
  });

  it('fetches only an https address the sandbox reaches, and passes on only an answer in its shape', async () => {
    const { renderInFrame, refetchThrough } = await load();
    const asked: string[] = [];
    refetchThrough(async (url) => {
      asked.push(url);
      if (url.endsWith('/declined')) return { error: 'The fetch was declined.' };
      if (url.endsWith('/odd')) return { url, mime: 'text/plain', data: 'not bytes' as unknown as ArrayBuffer };
      return { url: `${url}?final`, mime: 'application/json', data: bytes() };
    });
    const f = frame();
    const stop = renderInFrame(f as unknown as HTMLIFrameElement, '', () => {}, { reach: ['a.example'] });
    announce(f);
    await vi.waitFor(() => expect(sandboxes).toHaveLength(1));
    const s = sandboxes[0];
    s.send({ type: 'refetch', id: 1, url: 'https://a.example/data.json' });
    s.send({ type: 'refetch', id: 2, url: 'https://b.example/data.json' });
    s.send({ type: 'refetch', id: 3, url: 'http://a.example/data.json' });
    s.send({ type: 'refetch', id: 4, url: 'https://a.example/declined' });
    s.send({ type: 'refetch', id: 5, url: 'https://a.example/odd' });
    s.send({ type: 'refetch', id: '6', url: 'https://a.example/data.json' });
    s.send({ type: 'refetch', id: 7, url: 5 });
    await vi.waitFor(() => expect(s.got.filter((m) => m.type === 'refetched')).toHaveLength(6));
    const answers = Object.fromEntries(s.got.filter((m) => m.type === 'refetched').map(({ id, type: _type, ...r }) => [id, r]));
    expect(answers[1]).toMatchObject({ url: 'https://a.example/data.json?final', mime: 'application/json' });
    expect(new TextDecoder().decode(answers[1].data)).toBe('[1, 2]');
    const refused = { error: 'The app does not fetch it again.' };
    expect(answers[2]).toEqual(refused);
    expect(answers[3]).toEqual(refused);
    expect(answers[4]).toEqual({ error: 'The fetch was declined.' });
    expect(answers[5]).toEqual({ error: 'The fetch page sent no file.' });
    expect(answers[7]).toEqual(refused);
    expect(asked).toEqual(['https://a.example/data.json', 'https://a.example/declined', 'https://a.example/odd']);
    stop();
  });

  it('does not count the time a run waits for it, and ends the request with the run', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { runJavaScript, refetchThrough, RUN_TIMEOUT_MS } = await load();
    let ended: AbortSignal | undefined;
    refetchThrough((url, signal) => {
      ended = signal;
      return new Promise((resolve) => setTimeout(() => resolve({ url, mime: 'application/json', data: bytes() }), 3 * RUN_TIMEOUT_MS));
    });
    respond = (m, s) => {
      if (m.type === 'run') {
        s.onMessage = (a) => a.type === 'refetched' && s.send({ type: 'result', id: m.id, logs: ['got it'] });
        setTimeout(() => s.send({ type: 'refetch', id: 1, job: m.id, url: 'https://a.example/data.json' }), 1000);
      }
    };
    const p = runJavaScript('await fetch(...)', { reach: 'web' });
    await vi.advanceTimersByTimeAsync(3 * RUN_TIMEOUT_MS + 2000);
    expect(await p).toEqual({ logs: ['got it'], result: undefined, error: undefined });
    expect(ended?.aborted).toBe(true);
  });
});

describe('running a skill\'s script in the sandbox', () => {
  const job = { main: '/skill/a.js', args: ['x'], cwd: '/work', files: { '/skill/a.js': 'console.log(1)' }, readOnly: ['/skill'] };
  it('sends the job, and takes back its result in its own shape only', async () => {
    const { runScript } = await load();
    let got: any;
    respond = (m, s) => {
      got = m;
      s.send({ type: 'scriptResult', id: m.id, code: 2, stdout: 'out', stderr: 5, stdoutChars: 3, written: { '/work/a.txt': 'A', '/work/b.bin': new Uint8Array([1]), 'relative.txt': 'no', '/work/c': { not: 'data' } } });
    };
    const r = await runScript(job);
    expect(got).toMatchObject({ type: 'script', job, timeoutMs: 10_000 });
    expect(r).toEqual({ code: 2, stdout: 'out', stderr: '', stdoutChars: 3, stderrChars: 0, written: { '/work/a.txt': 'A', '/work/b.bin': new Uint8Array([1]) } });
  });

  it('gives what stopped it with what it printed until then, and none of what it wrote', async () => {
    const { runScript } = await load();
    respond = (m, s) => {
      if (m.type === 'script') s.send({ type: 'scriptResult', id: m.id, stdout: 'so far', stderr: 'warned', written: { '/work/a.txt': 'half' }, stopped: 'time' });
    };
    expect(await runScript(job)).toEqual({ code: 1, stdout: 'so far', stderr: 'warned', stdoutChars: 6, stderrChars: 6, written: {}, stopped: 'time' });
    // Worker runs share the frame: it answers from now on like this
    sandboxes[0].onMessage = (m, s) => {
      if (m.type === 'stop') s.send({ type: 'scriptResult', id: m.id, stdout: 'until the stop', stopped: 'user' });
    };
    const ctrl = new AbortController();
    const p = runScript(job, { signal: ctrl.signal });
    await vi.waitFor(() => expect(sandboxes[0].got.length).toBe(2));
    ctrl.abort();
    expect(await p).toMatchObject({ stdout: 'until the stop', stopped: 'user' });
    expect(sandboxes[0].got.at(-1)).toEqual({ type: 'stop', id: sandboxes[0].got[1].id });
    // The sandbox failed: told as an error, with what it printed
    sandboxes[0].onMessage = (m, s) => s.send({ type: 'scriptResult', id: m.id, stdout: 'x', error: 'Out of memory' });
    expect(await runScript(job)).toEqual({ code: 1, stdout: 'x', stderr: '', stdoutChars: 1, stderrChars: 0, written: {}, error: 'Out of memory' });
  });
});
