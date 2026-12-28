import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';
import { fieldsOf } from '../parse';
import { fake } from '../../test-fakes';
import type { PageApi, PageLog } from './client';

// The app's side of the sandbox, against stand-ins for the sandbox frame: the frame announces itself on the window, the
// app hands it a private port, and from then on only that port is listened to.
interface Sandbox {
  /** What the app sent over the port */
  got: Record<string, unknown>[];
  send(m: unknown): void;
  /** Called for each message the app sends */
  onMessage?: (m: Record<string, unknown>, s: Sandbox) => void;
  /** What the app connected it with: on the page of the allowed sites, those sites and their CSP */
  allow?: unknown;
  /** Where the time of day goes that a worker of it ticks at */
  ticks?: MessagePort;
  /** Whether it may ask for GETs to be fetched again through the app */
  refetch?: unknown;
}
let sandboxes: Sandbox[];
let ports: MessagePort[];
/** How a sandbox made from now on answers */
let respond: Sandbox['onMessage'];
/** After how long a sandbox made from now on says that the page it was given has started (never: null) */
let startsAfter: number | null;
/** The view a tried page's frame gives its page, by the frame's size (none: the sandbox does not tell, and the frame stays as it is) */
let viewIn: ((width: number, height: number) => [number, number]) | undefined;
const VIEW_CODE = 'return [innerWidth, innerHeight];';

/** The sandbox page taking the port the app connects it with */
function connectSandbox(message: unknown, _target?: string | WindowPostMessageOptions, transfer?: Transferable[]) {
  const m = fieldsOf(message);
  expect(m.type).toBe('connect');
  const port = transfer?.[0];
  assert(port instanceof MessagePort);
  ports.push(port);
  const s: Sandbox = { got: [], send: (x) => {
    port.postMessage(x);
  }, onMessage: respond, allow: m.allow, refetch: m.refetch };
  const starts = startsAfter;
  const f = frames.at(-1);
  port.onmessage = (e) => {
    const d = fieldsOf(e.data);
    if (d.type === 'eval' && d.code === VIEW_CODE) {
      // The frame's size, as inspectPage set it last: its style's width and height, else those of its cssText
      const side = (name: 'width' | 'height') => Number.parseFloat(f?.style[name] || (new RegExp(`${name}:([\\d.]+)px`).exec(f?.style.cssText ?? '')?.[1] ?? ''));
      s.send({ type: 'evalResult', id: d.id, result: viewIn && JSON.stringify(viewIn(side('width'), side('height'))) });
      return;
    }
    // (the app's own ticks are enough here, until a test sends some)
    if (d.type === 'ticks') {
      const [to] = e.ports;
      if (to) ports.push((s.ticks = to));
      return;
    }
    s.got.push(d);
    if (d.type === 'render' && starts !== null) setTimeout(() => s.send({ type: 'started' }), starts);
    s.onMessage?.(d, s);
  };
  sandboxes.push(s);
}

function frame() {
  const f = {
    removed: false,
    src: '',
    style: fake<CSSStyleDeclaration>({}),
    setAttribute() {},
    remove: () => void (f.removed = true),
    contentWindow: fake<Window>({ postMessage: connectSandbox })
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
  viewIn = undefined;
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
    const stop = renderInFrame(fake<HTMLIFrameElement>(f), '<p>hi</p>', () => {});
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
    const stop = renderInFrame(fake<HTMLIFrameElement>(f), '', () => {}, { page: { path: 'index.html', files: {}, api } });
    announce(f);
    await vi.waitFor(() => expect(sandboxes[0]?.got[0]).toMatchObject({ type: 'render', path: 'index.html', api: ['files.list', 'files.read', 'files.write'] }));

    const s = sandboxes[0]!;
    s.send({ type: 'call', id: 1, name: 'files.read', args: { path: 'a.txt' } });
    s.send({ type: 'call', id: 2, name: 'files.read', args: { path: 5 } });
    s.send({ type: 'call', id: 3, name: 'chat', args: { prompt: 'hi' } });
    s.send({ type: 'call', id: 4, name: 'files.read', args: { path: 'boom.txt' } });
    s.send({ type: 'call', id: '5', name: 'files.list' });
    await vi.waitFor(() => expect(s.got.filter((m) => m.type === 'callResult')).toHaveLength(4));
    await flush();
    const results = Object.fromEntries(s.got.filter((m) => m.type === 'callResult').map(({ id, ...r }) => [String(id), r] as const));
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
    const stop = renderInFrame(fake<HTMLIFrameElement>(f), '', () => {}, { page: { path: 'index.html', files: {} } });
    announce(f);
    await vi.waitFor(() => expect(sandboxes[0]?.got).toHaveLength(1));
    sandboxes[0]!.send({ type: 'call', id: 1, name: 'files.list' });
    await flush();
    expect(sandboxes[0]!.got.filter((m) => m.type === 'callResult')).toEqual([]);
    stop();
  });

  it('passes on console lines and saved storage only in their own shape', async () => {
    const { renderInFrame, STORAGE_LIMIT } = await load();
    const logs: PageLog[][] = [];
    const save = vi.fn();
    const f = frame();
    const stop = renderInFrame(fake<HTMLIFrameElement>(f), '', () => {}, { page: { path: 'index.html', files: {}, storage: { items: () => ({ theme: 'dark' }), save } }, onLog: (l) => logs.push(l) });
    announce(f);
    await vi.waitFor(() => expect(sandboxes[0]?.got[0]).toMatchObject({ storage: { theme: 'dark' } }));
    const s = sandboxes[0]!;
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
    const stop = renderInFrame(fake<HTMLIFrameElement>(f), '', stuck);
    announce(f);
    await vi.waitFor(() => expect(sandboxes).toHaveLength(1));
    // Answering each check keeps it shown
    sandboxes[0]!.onMessage = (m, s) => m.type === 'ping' && s.send({ type: 'pong', n: m.n });
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(1000);
      await flush();
    }
    expect(stuck).not.toHaveBeenCalled();
    // An endless loop: no more answers
    sandboxes[0]!.onMessage = undefined;
    await vi.advanceTimersByTimeAsync(7000);
    expect(stuck).toHaveBeenCalledOnce();
    stop();

    const never = vi.fn();
    renderInFrame(fake<HTMLIFrameElement>(frame()), '', never);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(never).toHaveBeenCalledOnce();
    // Not while the browser had the app suspended for a minute
    const asleep = vi.fn();
    const g = frame();
    const stopIt = renderInFrame(fake<HTMLIFrameElement>(g), '', asleep);
    vi.setSystemTime(Date.now() + 60_000);
    await vi.advanceTimersByTimeAsync(1000);
    announce(g);
    await vi.waitFor(() => expect(sandboxes).toHaveLength(2));
    sandboxes[1]!.onMessage = (m, s) => m.type === 'ping' && s.send({ type: 'pong', n: m.n });
    await vi.advanceTimersByTimeAsync(1000);
    vi.setSystemTime(Date.now() + 60_000);
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(1000);
      await flush();
    }
    expect(asleep).not.toHaveBeenCalled();
    stopIt();
    // Closed before it loads: nothing more happens
    const closed = vi.fn();
    renderInFrame(fake<HTMLIFrameElement>(frame()), '', closed)();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(closed).not.toHaveBeenCalled();
  });
});

describe('trying a page in the sandbox', () => {
  it('starts it with the page\'s localStorage, names its files under its root, and reads back its text', async () => {
    const { inspectPage } = await load();
    respond = (m, s) => m.type === 'eval' && s.send({ type: 'evalResult', id: m.id, result: 'shown text' });
    const page = { path: 'index.html', files: {}, root: '/user/game/', storage: { items: () => ({ best: '9' }), save() {} } };
    const kept = await inspectPage('<p>hi</p>', page, { waitMs: 0 });
    expect(kept.text).toBe('shown text');
    expect(sandboxes[0]!.got[0]).toMatchObject({ type: 'render', root: '/user/game/', storage: { best: '9' } });
    expect(frames.every((f) => f.removed)).toBe(true);
  });
  it('sizes its frame until the page has the view asked, before the page starts, where the browser gives it another', async () => {
    const { inspectPage } = await load();
    // As Chromium gives a phone's out-of-process frame its view: the frame's size in whole px, over the pixel ratio
    const seen: [number, number][] = [];
    viewIn = (w, h) => {
      const v: [number, number] = [Math.round(Math.round(w) / 2.625), Math.round(Math.round(h) / 2.625)];
      seen.push(v);
      return v;
    };
    respond = (m, s) => m.type === 'eval' && s.send({ type: 'evalResult', id: m.id, result: 'text' });
    await inspectPage('<p>hi</p>', undefined, { waitMs: 0, view: 'phone' });
    expect(seen[0]).toEqual([143, 309]);
    expect(seen.at(-1)).toEqual([375, 812]);
    expect(seen.length).toBeLessThanOrEqual(5);
    // A frame with no view yet is waited for, not sized again
    seen.length = 0;
    let calls = 0;
    viewIn = (w, h) => (++calls < 3 ? [0, 0] : [w, h]);
    await inspectPage('<p>hi</p>', undefined, { waitMs: 0 });
    expect(calls).toBe(3);
    expect(frames.at(-1)?.style.width).toBeFalsy();
  });
  it('sizes its frame again only once the page has the view of the size before, however late the browser gives it', async () => {
    const { inspectPage } = await load();
    // The view of a size reaches the page three readings after the frame got it
    const sizes: [number, number][] = [];
    let now: [number, number] = [0, 0];
    viewIn = (w, h) => {
      sizes.push([w, h]);
      const [lw, lh] = sizes.at(-4) ?? sizes[0]!;
      return (now = [Math.round(Math.round(lw) / 2.625), Math.round(Math.round(lh) / 2.625)]);
    };
    respond = (m, s) => m.type === 'eval' && s.send({ type: 'evalResult', id: m.id, result: 'text' });
    await inspectPage('<p>hi</p>', undefined, { waitMs: 0, view: 'phone' });
    expect(now).toEqual([375, 812]);
    // The size it was left at gives that view, not one the page has yet to get
    expect(sizes.at(-1)!.map((side) => Math.round(Math.round(side) / 2.625))).toEqual([375, 812]);
  });
  it('reads which images loaded, in their own shape only', async () => {
    const { inspectPage } = await load();
    const images = { images: [{ src: 'img/a.png', state: 'loaded', width: 640.4, height: 480 }, { src: 'img/b.png', state: 'failed', width: 0, height: 0 }, { src: 'x', state: 'odd' }], more: 1 };
    const codes: string[] = [];
    respond = (m, s) => m.type === 'eval' && (codes.push(String(m.code)), s.send({ type: 'evalResult', id: m.id, result: String(m.code).includes('document.images') ? JSON.stringify(images) : 'text' }));
    expect((await inspectPage('<p>hi</p>', undefined, { waitMs: 0, images: true })).images).toEqual({
      list: [{ src: 'img/a.png', state: 'loaded', width: 640, height: 480 }, { src: 'img/b.png', state: 'failed' }],
      more: 1
    });
    expect(() => new Function(codes.find((c) => c.includes('document.images'))!)).not.toThrow();
    expect((await inspectPage('<p>hi</p>', undefined, { waitMs: 0 })).images).toBeUndefined();
  });
  it('reads the text of the elements a selector matches, or why it is not a selector', async () => {
    const { inspectPage } = await load();
    const answers = [JSON.stringify({ matched: 3, text: 'a\nb' }), JSON.stringify({ invalid: 'not a selector' })];
    const codes: string[] = [];
    respond = (m, s) => m.type === 'eval' && (codes.push(String(m.code)), s.send({ type: 'evalResult', id: m.id, result: answers.shift() }));
    expect(await inspectPage('<p>hi</p>', undefined, { waitMs: 0, selector: 'li' })).toMatchObject({ text: 'a\nb', selected: { matched: 3 } });
    expect(codes[0]).toContain('document.querySelectorAll("li")');
    // It runs as the body of a function on the page
    expect(() => new Function(codes[0]!)).not.toThrow();
    expect(await inspectPage('<p>hi</p>', undefined, { waitMs: 0, selector: 'li[' })).toMatchObject({ text: '', selected: { invalid: 'not a selector' } });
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
    assert(busy.closed?.stuck === 'wait');
    expect(busy.closed.at).toBeLessThan(2000);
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
    // Once the sandbox is given the page (its frame sized first)
    const given = async (n: number) => {
      while (!sandboxes[n]?.got.length) await flush();
    };
    await given(0);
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
    await given(1);
    let closed = false;
    void busy.then(() => (closed = true));
    await vi.advanceTimersByTimeAsync(3000 + STUCK_MS);
    expect(closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await busy).toMatchObject({ closed: { stuck: 'wait', at: 0 } });
  });

  it('ends with a page whose process ended, as one that ran out of memory: its worker ticks no more either', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const { inspectPage, STUCK_MS } = await load();
    respond = (m, s) => m.type === 'ping' && s.send({ type: 'pong', n: m.n });
    const passed = async (ms: number, ticking: boolean) => {
      for (let at = 0; at < ms; at += 500) {
        if (ticking) sandboxes[0]?.ticks?.postMessage(Date.now());
        await flush();
        await vi.advanceTimersByTimeAsync(500);
        await flush();
      }
    };
    let r: unknown;
    void inspectPage('<p>hi</p>', undefined, { waitMs: 30_000 }).then((x) => (r = x));
    while (!sandboxes[0]?.got.length) await flush();
    await passed(3000, true);
    if (sandboxes[0]) sandboxes[0].onMessage = undefined;
    await passed(STUCK_MS + 6000, false);
    expect(r).toMatchObject({ closed: { stuck: 'wait' } });
  });

  it('leaves the time the browser had the app suspended out of its limits, and ends what hangs after it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const { inspectPage, SCRIPT_MS, STUCK_MS } = await load();
    let finish = () => {};
    respond = (m, s) => {
      if (m.type === 'ping') s.send({ type: 'pong', n: m.n });
      if (m.type !== 'eval') return;
      if (m.code === 'await drawn()') finish = () => s.send({ type: 'evalResult', id: m.id, result: 'drawn' });
      else s.send({ type: 'evalResult', id: m.id, result: 'shown text' });
    };
    const passed = async (ms: number) => {
      for (let at = 0; at < ms; at += 500) {
        await vi.advanceTimersByTimeAsync(500);
        await flush();
      }
    };
    const drawing = inspectPage('<p>hi</p>', undefined, { waitMs: 0, script: 'await drawn()' });
    while (!sandboxes[0]?.got.some((m) => m.type === 'eval')) await passed(500);
    await passed(SCRIPT_MS / 2);
    vi.setSystemTime(Date.now() + 60_000);
    await passed(SCRIPT_MS / 4);
    finish();
    await passed(1000);
    expect(await drawing).toMatchObject({ scriptResult: 'drawn', text: 'shown text' });
    // Never done: ended by its limit; no longer answering: by that
    for (const answering of [true, false]) {
      const hung = inspectPage('<p>hi</p>', undefined, { waitMs: 0, script: 'await drawn()' });
      const n = answering ? 1 : 2;
      while (!sandboxes[n]?.got.some((m) => m.type === 'eval')) await passed(500);
      if (!answering) sandboxes[n].onMessage = undefined;
      vi.setSystemTime(Date.now() + 60_000);
      await passed(answering ? SCRIPT_MS + 1500 : STUCK_MS + 2500);
      expect(await hung).toMatchObject(answering ? { scriptTimedOut: true } : { closed: { stuck: 'script' } });
    }
    // With scriptAlone a busy page has all of the script's time
    const busy = inspectPage('<p>hi</p>', undefined, { waitMs: 0, script: 'await drawn()', scriptMs: 4 * STUCK_MS, scriptAlone: true });
    while (!sandboxes[3]?.got.some((m) => m.type === 'eval')) await passed(500);
    const answers = sandboxes[3].onMessage;
    sandboxes[3].onMessage = undefined;
    await passed(3 * STUCK_MS);
    sandboxes[3].onMessage = answers;
    finish();
    await passed(500);
    expect(await busy).toMatchObject({ scriptResult: 'drawn' });
  });

  it('says the page did not start when its sandbox never announces itself, or never starts it, within the time limit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const { inspectPage, RUN_TIMEOUT_MS } = await load();
    startsAfter = null;
    const unstarted = inspectPage('<p>hi</p>', undefined, { waitMs: 0 });
    await vi.advanceTimersByTimeAsync(RUN_TIMEOUT_MS);
    expect(await unstarted).toMatchObject({ closed: { notStarted: true }, text: '' });
    expect(sandboxes[0]!.got.map((m) => m.type)).toEqual(['render']);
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
    expect(frames[0]!.style.cssText).toContain('width:375px;height:812px');
    expect(sandboxes[0]!.got[0]).toMatchObject({ type: 'render', keepDrawings: true });
    const shot = sandboxes[0]!.got.find((m) => m.type === 'shot');
    expect(shot?.code).toContain('domToCanvas');
    assert(r.screenshot && 'error' in r.screenshot);
    expect(typeof r.screenshot.error).toBe('string');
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
    expect(sandboxes[2]!.got.some((m) => m.type === 'shot')).toBe(false);
    expect(sandboxes[2]!.got[0]?.keepDrawings).toBeUndefined();
    expect(frames[2]!.style.cssText).toContain('width:1024px;height:768px');
  });
});

/** A job as the shell sends one, its answer as it came */
const job = (c: Awaited<ReturnType<typeof load>>, o: Parameters<typeof c.sandboxJob>[1] = {}) => c.sandboxJob({ type: 'job' }, o, (d) => d);

describe('running code in the sandbox', () => {
  it('parses scripts on the page in a frame of its own, removed afterwards, and gives back what it found in its own shape only', async () => {
    const { parseOnPage } = await load();
    let sent: unknown;
    respond = (m, s) => {
      sent = m;
      s.send({ type: 'result', id: 'someone-else', parsed: [null] });
      s.send({ type: 'result', id: m.id, parsed: [{ message: 'Unexpected token', line: 2, col: 3, extra: 1 }, { line: 'x' }] });
    };
    const scripts = [
      { code: 'a +', kind: 'script' },
      { code: 'b', kind: 'module' }
    ] as const;
    expect(await parseOnPage([...scripts])).toEqual([{ message: 'Unexpected token', line: 2, col: 3 }, null]);
    expect(sent).toMatchObject({ type: 'parse', scripts });
    expect(frames[0]!.removed).toBe(true);
    // Not one for each script: nothing found
    respond = (m, s) => s.send({ type: 'result', id: m.id, parsed: [null] });
    expect(await parseOnPage([...scripts])).toBeUndefined();
  });

  it('runs a job on the sandbox page of what it reaches, in one shared frame for each, and of the allowed sites one for the latest list', async () => {
    const c = await load();
    respond = (m, s) => s.send({ type: 'result', id: m.id });
    await job(c);
    await job(c, { reach: 'web' });
    await job(c, { reach: ['esm.sh'] });
    await job(c, { reach: 'web' });
    await job(c, { reach: ['esm.sh'] });
    expect(frames.map((f) => f.src)).toEqual(['/sandbox/', '/sandbox/web/', '/sandbox/allowlist/']);
    // The page of the allowed sites is told them, and their CSP, as it connects; the others are told nothing
    expect(sandboxes.map((s) => fieldsOf(s.allow).hosts)).toEqual([undefined, undefined, ['esm.sh']]);
    expect(fieldsOf(sandboxes[2]!.allow).csp).toContain('connect-src wss://esm.sh https://esm.sh;');
    // Another list: a frame of its own, the last one's removed
    await job(c, { reach: ['esm.sh', 'unpkg.com', '*'] });
    expect(frames[2]!.removed).toBe(true);
    expect(fieldsOf(sandboxes[3]!.allow).hosts).toEqual(['esm.sh', 'unpkg.com']);
  });

  it('gives the sites not allowed that a shown page asked for, as hosts only', async () => {
    const { renderInFrame } = await load();
    const hosts: string[] = [];
    const f = frame();
    const stop = renderInFrame(fake<HTMLIFrameElement>(f), '', () => {}, { reach: [], onBlocked: (h) => hosts.push(h) });
    announce(f);
    await vi.waitFor(() => expect(sandboxes).toHaveLength(1));
    for (const host of ['cdn.example.com', 'not a host', 7]) sandboxes[0]!.send({ type: 'blocked', host });
    await vi.waitFor(() => expect(hosts).toEqual(['cdn.example.com']));
    stop();
  });

  it('hands over only to the page that announced itself first: code that sends its frame to another sandbox page gets nothing', async () => {
    const c = await load();
    respond = (m, s) => m.type === 'job' && s.send({ type: 'result', id: m.id });
    await job(c);
    // The shared frame, now on a page that reaches more, announces itself again
    announce(frames[0]!);
    await flush();
    expect(sandboxes).toHaveLength(1);

    const f = frame();
    const stop = c.renderInFrame(fake<HTMLIFrameElement>(f), '<p>hi</p>', () => {});
    announce(f);
    await vi.waitFor(() => expect(sandboxes).toHaveLength(2));
    announce(f);
    await flush();
    expect(sandboxes).toHaveLength(2);
    stop();
  });

  it('ends a job past its time limit when the sandbox no longer answers, and gives the next job a fresh one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const c = await load();
    const p = job(c);
    await vi.advanceTimersByTimeAsync(c.RUN_TIMEOUT_MS + 3000);
    expect((await p).error).toMatch(/^Stopped: the app's sandbox, which runs this, no longer answered/);
    expect(frames[0]!.removed).toBe(true);

    void job(c);
    await vi.waitFor(() => expect(frames).toHaveLength(2));
  });

  it('leaves the end of a job to a sandbox that answers, which tells of time that does not count', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const c = await load();
    respond = (m, s) => m.type === 'ping' && s.send({ type: 'pong', n: m.n });
    let more = 0;
    const p = job(c, { later: (ms) => (more += ms) });
    await vi.waitFor(() => expect(sandboxes[0]?.got[0]?.type).toBe('job'));
    const s = sandboxes[0]!;
    const { id } = s.got[0]!;
    for (const m of [{ job: id, ms: 24_000 }, { job: 'another', ms: 5 }, { job: id, ms: -5 }, { job: id }]) s.send({ type: 'later', ...m });
    for (let i = 0; i < 30; i++) {
      await vi.advanceTimersByTimeAsync(1000);
      await flush();
    }
    expect(more).toBe(24_000);
    s.send({ type: 'result', id, logs: ['late'] });
    expect(await p).toMatchObject({ logs: ['late'] });
  });

  it('stops a job when asked, as the sandbox answers the stop', async () => {
    const c = await load();
    respond = (m, s) => m.type === 'stop' && s.send({ type: 'result', id: m.id, stdout: 'so far', stopped: 'user' });
    const ctrl = new AbortController();
    const p = job(c, { signal: ctrl.signal });
    await vi.waitFor(() => expect(sandboxes[0]?.got[0]?.type).toBe('job'));
    ctrl.abort();
    expect(await p).toMatchObject({ stdout: 'so far', stopped: 'user' });
    expect(sandboxes[0]!.got[1]).toEqual({ type: 'stop', id: sandboxes[0]!.got[0]?.id });
    // The shared frame stays for the next job
    expect(frames[0]!.removed).toBe(false);
  });

  it('takes a stop the sandbox does not answer as stopped, after a moment', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const c = await load();
    const ctrl = new AbortController();
    const p = job(c, { signal: ctrl.signal });
    await vi.waitFor(() => expect(sandboxes[0]?.got[0]?.type).toBe('job'));
    ctrl.abort();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toEqual({ stopped: 'user' });
  });

  it('stops code on the page by removing its frame, and a job stopped before it starts is never sent', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const c = await load();
    const p = c.parseOnPage([{ code: '', kind: 'script' }]);
    await vi.advanceTimersByTimeAsync(c.RUN_TIMEOUT_MS);
    expect(await p).toBeUndefined();
    expect(frames[0]!.removed).toBe(true);
    const ctrl = new AbortController();
    ctrl.abort();
    expect(await job(c, { dom: true, signal: ctrl.signal })).toEqual({ stopped: 'user' });
    expect(sandboxes.slice(1).every((s) => s.got.length === 0)).toBe(true);
  });

  it('says when the sandbox page does not load, can be stopped while it waits for it, and tries a fresh one next', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const c = await load();
    const load1 = document.body.append;
    // Frames that never announce themselves, as with a page that an extension blocks
    document.body.append = () => {};
    const p = job(c);
    const ctrl = new AbortController();
    const stopped = job(c, { signal: ctrl.signal });
    const parsed = c.parseOnPage([{ code: '', kind: 'script' }]);
    ctrl.abort();
    expect(await stopped).toEqual({ stopped: 'user' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await p).error).toMatch(/sandbox page did not load within 10 s/);
    expect(await parsed).toBeUndefined();
    expect(frames.map((f) => f.removed)).toEqual([true, true]);

    document.body.append = load1;
    respond = (m, s) => s.send({ type: 'result', id: m.id, ok: true });
    expect(await job(c)).toMatchObject({ ok: true });
    expect(frames).toHaveLength(3);
  });
});

describe('fetching again through the app what a site refused the sandbox', () => {
  const bytes = () => new TextEncoder().encode('[1, 2]').buffer;

  it('is offered to the sandbox only in a build that set it', async () => {
    const { renderInFrame, refetchThrough } = await load();
    const without = frame();
    const stop = renderInFrame(fake<HTMLIFrameElement>(without), '', () => {}, { reach: 'web' });
    announce(without);
    await vi.waitFor(() => expect(sandboxes).toHaveLength(1));
    expect(sandboxes[0]!.refetch).toBeUndefined();
    sandboxes[0]!.send({ type: 'refetch', id: 1, url: 'https://a.example/x.json' });
    await vi.waitFor(() => expect(sandboxes[0]!.got.find((m) => m.type === 'refetched')).toEqual({ type: 'refetched', id: 1, error: 'The app does not fetch it again.' }));
    stop();

    refetchThrough(async () => ({ url: 'https://a.example/x.json', mime: 'application/json', data: bytes() }));
    const f = frame();
    const stop2 = renderInFrame(fake<HTMLIFrameElement>(f), '', () => {}, { reach: 'web' });
    announce(f);
    await vi.waitFor(() => expect(sandboxes).toHaveLength(2));
    expect(sandboxes[1]!.refetch).toBe(true);
    stop2();
  });

  it('fetches only an https address the sandbox reaches, and takes only a request in its shape', async () => {
    const { renderInFrame, refetchThrough } = await load();
    const asked: string[] = [];
    refetchThrough(async (url) => {
      asked.push(url);
      if (url.endsWith('/declined')) return { error: 'The fetch was declined.' };
      return { url: `${url}?final`, mime: 'application/json', data: bytes() };
    });
    const f = frame();
    const stop = renderInFrame(fake<HTMLIFrameElement>(f), '', () => {}, { reach: ['a.example'] });
    announce(f);
    await vi.waitFor(() => expect(sandboxes).toHaveLength(1));
    const s = sandboxes[0]!;
    s.send({ type: 'refetch', id: 1, url: 'https://a.example/data.json' });
    s.send({ type: 'refetch', id: 2, url: 'https://b.example/data.json' });
    s.send({ type: 'refetch', id: 3, url: 'http://a.example/data.json' });
    s.send({ type: 'refetch', id: 4, url: 'https://a.example/declined' });
    s.send({ type: 'refetch', id: '6', url: 'https://a.example/data.json' });
    s.send({ type: 'refetch', id: 7, url: 5 });
    await vi.waitFor(() => expect(s.got.filter((m) => m.type === 'refetched')).toHaveLength(4));
    const answers = Object.fromEntries(s.got.filter((m) => m.type === 'refetched').map(({ id, type: _type, ...r }) => [String(id), r] as const));
    expect(answers[1]).toMatchObject({ url: 'https://a.example/data.json?final', mime: 'application/json' });
    const data = answers[1]?.data;
    assert(data instanceof ArrayBuffer);
    expect(new TextDecoder().decode(data)).toBe('[1, 2]');
    const refused = { error: 'The app does not fetch it again.' };
    expect(answers[2]).toEqual(refused);
    expect(answers[3]).toEqual(refused);
    expect(answers[4]).toEqual({ error: 'The fetch was declined.' });
    expect(answers[7]).toBeUndefined();
    expect(asked).toEqual(['https://a.example/data.json', 'https://a.example/declined']);
    stop();
  });

  it('ends the request with the run', async () => {
    const c = await load();
    const { refetchThrough } = c;
    let ended: AbortSignal | undefined;
    refetchThrough((url, signal) => {
      ended = signal;
      return Promise.resolve({ url, mime: 'application/json', data: bytes() });
    });
    respond = (m, s) => {
      if (m.type === 'job') {
        s.onMessage = (a) => a.type === 'refetched' && s.send({ type: 'result', id: m.id, logs: ['got it'] });
        s.send({ type: 'refetch', id: 1, job: m.id, url: 'https://a.example/data.json' });
      }
    };
    expect(await job(c, { reach: 'web' })).toMatchObject({ logs: ['got it'] });
    expect(ended?.aborted).toBe(true);
  });
});

it('waits no longer once stopped, before the wait or in it, though its clock stands', async () => {
  const { sleepOn } = await load();
  const standing = { now: () => 0, after: () => () => {}, hold: () => {}, release: () => {}, stop: () => {} };
  const stop = new AbortController();
  const ended: string[] = [];
  void sleepOn(standing, 1000, stop.signal).then(() => ended.push('in it'));
  stop.abort();
  void sleepOn(standing, 1000, stop.signal).then(() => ended.push('before it'));
  await flush();
  expect(ended).toEqual(['in it', 'before it']);
});
