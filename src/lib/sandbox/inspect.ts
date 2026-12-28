// Trying a page (preview_page): shown in a hidden sandbox frame, its log, text, layout and picture read back. Apart
// from client.ts so that the first screen does not load it: its caller imports it when a page is first tried.
import {
  answerLibrary,
  answerRefetch,
  apiNames,
  arrivedShot,
  callAnswerer,
  cleanHosts,
  connect,
  INSPECT_VIEWS,
  loadShotLibrary,
  parseFromSandbox,
  pictureForFile,
  RUN_TIMEOUT_MS,
  SANDBOX_FLAGS,
  sandboxUrl,
  SCRIPT_MS,
  sleep,
  sleepOn,
  STUCK_MS,
  type InspectView,
  type FromSandbox,
  type LayoutBox,
  IMAGE_STATES,
  type PageImages,
  type PageInspection,
  type PageLayout,
  type PageLog,
  type SandboxPage,
  type SandboxReach
} from './client';
import { awakeClock, ownTicks, type Clock } from '../../../sandbox/clock';
import { isOneOf, isRecord, listOf, messageOf } from '../parse';

/** A page's answer to code run on it or to its picturing */
type Answer = Extract<FromSandbox, { type: 'evalResult' | 'shotResult' }>;

/** A tried page's picture is at most this long on its longer side (the views are within it) */
const SHOT_SIDE = 1024;

/** Key elements listed at most */
const LAYOUT_BOXES = 30;

/**
 * Run on a tried page: its key elements (headings, buttons, form fields, images, canvases, those with an id), in
 * document order, with their boxes. An image with no alt is told by the whole URL it loads, which the sandbox names
 * as its file (a data: URL is cut like any label)
 */
const LAYOUT_CODE = `const all = [...document.querySelectorAll('[id], h1, h2, h3, h4, h5, h6, button, input, select, textarea, img, canvas, video, svg')].filter((el) => !el.closest('svg') || el.tagName.toLowerCase() === 'svg');
const short = (s) => { s = String(s || '').replace(/\\s+/g, ' ').trim(); return s.length > 40 ? s.slice(0, 40) + '…' : s; };
const boxes = all.slice(0, ${LAYOUT_BOXES}).map((el) => {
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const tag = el.tagName.toLowerCase();
  const src = tag === 'img' && !el.getAttribute('alt') && !/^data:/.test(el.src) ? el.src : '';
  const label = tag === 'img' ? el.getAttribute('alt') || el.getAttribute('src') : tag === 'canvas' ? el.width + '×' + el.height + ' px drawing' : tag === 'input' || tag === 'select' || tag === 'textarea' ? el.getAttribute('placeholder') || el.value || el.type : el.innerText || el.getAttribute('aria-label');
  const hidden = !r.width || !r.height || cs.visibility !== 'visible' || Number(cs.opacity) === 0 ? 'hidden' : r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight ? 'outside' : undefined;
  return { name: tag + (el.id ? '#' + el.id : ''), label: src || short(label), x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height), hidden };
});
const root = document.scrollingElement || document.documentElement;
return { view: { width: innerWidth, height: innerHeight }, laidOut: document.documentElement.getClientRects().length > 0, page: { width: root.scrollWidth, height: root.scrollHeight }, boxes, more: Math.max(0, all.length - boxes.length) };`;

/** Run on a frame's page: the view it has, as [width, height] */
const VIEW_CODE = 'return [innerWidth, innerHeight];';
/** After so many ticks of this page with none of the sandbox's worker, the worker is taken to be gone */
const GONE_TICKS = 6;
/** A frame is sized at most this many times until its page's view is the one asked */
const FIT_TRIES = 10;
/** The view a page has is read this long apart; while it is the one before the frame was sized, at most so many times */
const FIT_WAIT_MS = 100;
const FIT_READS = 20;

/**
 * The size of a frame along one side that gives its page `want` px of view, from the sizes tried so far (each the
 * frame's size and the view it gave, the latest last): the latest when it gave `want`, else between the nearest tried
 * below and above, else in proportion to the latest
 */
function nextFrameSize(want: number, tried: readonly { size: number; seen: number }[]): number {
  const last = tried.at(-1);
  if (!last || last.seen === want) return last?.size ?? want;
  const below = tried.filter((t) => t.seen < want).sort((a, b) => b.seen - a.seen || b.size - a.size)[0];
  const above = tried.filter((t) => t.seen > want).sort((a, b) => a.seen - b.seen || a.size - b.size)[0];
  if (below && above) return below.size + ((want - below.seen) * (above.size - below.size)) / (above.seen - below.seen);
  return (last.size * want) / last.seen;
}

/** Images listed at most */
const IMAGES = 20;

/**
 * Run on a tried page: its images (img elements), in document order, each with the URL it loads (which the sandbox
 * names as its file; a data: URL is not given), whether it loaded, and its natural size
 */
const IMAGES_CODE = `const all = [...document.images];
return { images: all.slice(0, ${IMAGES}).map((el) => {
  const src = el.currentSrc || el.src;
  return { src: /^data:/i.test(src) ? 'a data: URL' : src, state: !src ? 'none' : !el.complete ? 'loading' : el.naturalWidth ? 'loaded' : 'failed', width: el.naturalWidth, height: el.naturalHeight };
}), more: Math.max(0, all.length - ${IMAGES}) };`;

/** Images as the page sent them, in their own shape only */
function cleanImages(raw: string | undefined): PageImages | undefined {
  let v: unknown;
  try {
    v = JSON.parse(raw ?? '');
  } catch {
    return undefined;
  }
  if (!isRecord(v) || !Array.isArray(v.images)) return undefined;
  const num = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : 0);
  const list = v.images.slice(0, IMAGES).flatMap((raw: unknown): PageImages['list'] => {
    if (!isRecord(raw) || typeof raw.src !== 'string' || !isOneOf(IMAGE_STATES, raw.state)) return [];
    return [{ src: raw.src.slice(0, 300), state: raw.state, ...(raw.state === 'loaded' ? { width: num(raw.width), height: num(raw.height) } : {}) }];
  });
  return { list, more: num(v.more) };
}

/**
 * Run on a tried page: the text it shows, or with a selector the text of the elements it matches (those inside
 * another one matched counted once), as { matched, text }, or { invalid } with why the selector is not one
 */
const textCode = (selector: string | undefined) =>
  selector === undefined
    ? 'return document.body ? document.body.innerText : "";'
    : `let all;
try { all = [...document.querySelectorAll(${JSON.stringify(selector)})]; } catch (e) { return { invalid: String(e && e.message) }; }
const outer = all.filter((el) => !all.some((p) => p !== el && p.contains(el)));
return { matched: all.length, text: outer.map((el) => (el.innerText ?? el.textContent ?? '')).join('\\n') };`;

/** The text a selector gave, as the page sent it ({ matched, text } or { invalid }), in its own shape only */
function cleanSelected(raw: string | undefined): Pick<PageInspection, 'text' | 'selected'> {
  let v: unknown;
  try {
    v = JSON.parse(raw ?? '');
  } catch {
    return { text: '', selected: { invalid: 'the page gave no answer that could be read' } };
  }
  if (isRecord(v) && typeof v.invalid === 'string') return { text: '', selected: { invalid: v.invalid.slice(0, 300) } };
  const matched = isRecord(v) && typeof v.matched === 'number' && Number.isFinite(v.matched) ? Math.round(v.matched) : 0;
  return { text: isRecord(v) && typeof v.text === 'string' ? v.text : '', selected: { matched } };
}

/** A layout as the page sent it, in its own shape only (the page may have changed anything it runs with) */
function cleanLayout(raw: string | undefined): PageLayout | undefined {
  let v: unknown;
  try {
    v = JSON.parse(raw ?? '');
  } catch {
    return undefined;
  }
  if (!isRecord(v)) return undefined;
  const num = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : 0);
  const str = (x: unknown, max = 60) => (typeof x === 'string' ? x.slice(0, max) : '');
  const boxes = (Array.isArray(v.boxes) ? v.boxes.slice(0, LAYOUT_BOXES) : []).map((raw: unknown): LayoutBox => {
    const b = isRecord(raw) ? raw : {};
    return {
      name: str(b.name),
      // An image's file: a whole path
      label: str(b.label, 300),
      x: num(b.x),
      y: num(b.y),
      width: num(b.width),
      height: num(b.height),
      ...(b.hidden === 'hidden' || b.hidden === 'outside' ? { hidden: b.hidden } : {})
    };
  });
  const size = (x: unknown) => (isRecord(x) ? { width: num(x.width), height: num(x.height) } : { width: 0, height: 0 });
  return { view: size(v.view), laidOut: v.laidOut === true, page: size(v.page), boxes, more: num(v.more) };
}

/** A tried page's picture as the sandbox sent it, drawn again at most SHOT_SIDE long as WebP (PNG where the browser writes no WebP) */
async function shotImage(raw: unknown): Promise<Blob> {
  const shot = arrivedShot(raw);
  try {
    const scale = Math.min(1, SHOT_SIDE / Math.max(shot.width, shot.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(shot.width * scale)), Math.max(1, Math.round(shot.height * scale)));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('the browser cannot draw the picture');
    ctx.drawImage(shot, 0, 0, canvas.width, canvas.height);
    return await canvas.convertToBlob({ type: 'image/webp', quality: 0.8 });
  } finally {
    shot.close();
  }
}

/**
 * Show a page in a hidden sandbox frame whose view is `view` (the frame sized until it is), on the sandbox page of
 * `reach` (none by default; its localStorage starting as page.storage gives it; with page.api, the page's calls of it
 * answered until the inspection ends), wait `waitMs` from its start (the sandbox says when its document is written: its
 * own scripts and files have all of that time), run `script` on it if given (for at most scriptMs: SCRIPT_MS without it), and read back its
 * log, the text it shows (with selector, that of the elements it matches), with layout where its key elements are, with
 * images which of its images loaded, and with screenshot a picture of its view. With scriptAlone, what the script
 * returned is all that is read where it returned something: nothing waits for the page to show what the script changed
 * or to send its last logs, and scriptMs alone limits it (one picture may keep a slow device's page busy for longer than
 * STUCK_MS). Any other page that does not answer for STUCK_MS is closed then, whatever it was doing. The frame
 * is removed afterwards (once its picture for its file is taken, when page.picture asks for one)
 */
export async function inspectPage(
  html: string,
  page: SandboxPage | undefined,
  {
    waitMs,
    script,
    scriptMs = SCRIPT_MS,
    scriptAlone,
    layout,
    screenshot,
    view = 'desktop',
    selector,
    images,
    reach = 'none',
    signal,
    conversationId
  }: { waitMs: number; script?: string; scriptMs?: number; scriptAlone?: boolean; layout?: boolean; screenshot?: boolean; view?: InspectView; selector?: string; images?: boolean; reach?: SandboxReach; signal?: AbortSignal; conversationId?: string }
): Promise<PageInspection> {
  const size = INSPECT_VIEWS[view];
  const library = screenshot ? loadShotLibrary() : undefined;
  const f = document.createElement('iframe');
  f.setAttribute('sandbox', SANDBOX_FLAGS);
  f.setAttribute('aria-hidden', 'true');
  f.tabIndex = -1;
  f.inert = true;
  // Laid out at the view's size and drawn, but unseen and beneath the app: what the page shows depends on its size, and
  // a frame the browser does not draw (outside the window, visibility:hidden) gets no animation frames, so its
  // requestAnimationFrame loops would never run
  f.style.cssText = `position:fixed;left:0;top:0;width:${size.width}px;height:${size.height}px;border:0;opacity:0;pointer-events:none;z-index:-2147483648`;
  const giveUp = new AbortController();
  const ports = connect(f, reach, giveUp.signal);
  f.src = sandboxUrl(reach);
  document.body.append(f);
  // Its waits do not count while it waits for a request to be fetched again, which ends with the inspection. It
  // ticks by this page's own timers, and once the sandbox is there by a worker of its, which goes on at the same pace
  // when this page is hidden and the tried one is stuck
  const ticks = new MessageChannel();
  const clock = awakeClock((tick) => {
    // From the worker's first on alone: where a busy page keeps this one waiting too, a tick of ours would come before
    // those that wait. Ours count again once several find none of the worker's between them: its process has ended
    let alone = GONE_TICKS;
    const stop = ownTicks((t) => (alone < GONE_TICKS ? alone++ : tick(t)));
    ticks.port1.onmessage = (e) => typeof e.data === 'number' && ((alone = 0), tick(e.data));
    return () => (stop(), ticks.port1.close());
  });
  const done = new AbortController();
  const logs: PageLog[] = [];
  const blocked = new Set<string>();
  const answers = new Map<string, (d: Answer) => void>();
  let watch: ReturnType<typeof setInterval> | undefined;
  const blockedOf = () => (blocked.size ? { blocked: [...blocked] } : {});
  const forFile = page?.picture?.();
  // Its picture for its file, once it started: the frame stays for it after the inspection, unless the page was closed
  let picturing: Promise<void> | undefined;
  let read = false;
  try {
    // The sandbox has RUN_TIMEOUT_MS to load and to set the page up; the page's own time (waitMs, STUCK_MS) counts from
    // its start, so a slow device does not take the setup out of it
    const late = sleepOn(clock, RUN_TIMEOUT_MS, signal).then(() => null);
    const notStarted = (): PageInspection => ({ logs, text: '', closed: { notStarted: true }, ...blockedOf() });
    const port = await Promise.race([ports, late]);
    if (!port) {
      giveUp.abort();
      return notStarted();
    }
    port.postMessage({ type: 'ticks' }, [ticks.port2]);
    // What it was doing when it last answered, and when: a page silent for STUCK_MS since then is stuck
    type Stage = 'wait' | 'script' | 'reading';
    let stage: Stage = 'wait';
    let heard: { stage: Stage; at: number } = { stage, at: clock.now() };
    let started: (at: number) => void = () => {};
    const start = new Promise<number>((resolve) => (started = resolve));
    const calls = page?.api && callAnswerer(port, page.api, done.signal);
    port.onmessage = (e) => {
      heard = { stage, at: clock.now() };
      const d = parseFromSandbox(e.data);
      if (!d || (calls && calls(d))) return;
      if (d.type === 'started') {
        started(heard.at);
        if (forFile) picturing = pictureForFile(port, forFile, done.signal);
      } else if (d.type === 'blocked') cleanHosts([d.host]).forEach((h) => blocked.add(h));
      else if (d.type === 'refetch') void answerRefetch(port, reach, d, done.signal, conversationId, clock);
      else if (d.type === 'library') answerLibrary(port, d.id, d.path);
      else if (d.type === 'log') logs.push(...d.entries);
      else if (d.type === 'evalResult' || d.type === 'shotResult') answers.get(d.id)?.(d);
    };
    /** Send the frame's page a job: its answer */
    const answerTo = (job: { type: string; code: string }) =>
      new Promise<Answer>((resolve) => {
        const id = crypto.randomUUID();
        answers.set(id, resolve);
        port.postMessage({ ...job, id });
      });
    await fitView(f, size, async () => {
      const d = await Promise.race([answerTo({ type: 'eval', code: VIEW_CODE }), sleepOn(clock, 1000, signal).then(() => null)]);
      return d?.type === 'evalResult' ? viewOf(d.result) : undefined;
    }, clock, signal);
    port.postMessage({
      type: 'render',
      html,
      ...(page ? { path: page.path, files: page.files, root: page.root, storage: page.storage?.items(), api: page.api && apiNames(page.api) } : {}),
      ...(screenshot || forFile ? { keepDrawings: true } : {}),
      tried: true
    });
    const opened = await Promise.race([start, late]);
    if (opened === null) return notStarted();
    heard = { stage, at: opened };
    let pinged = 0;
    const stuck = new Promise<'stuck'>((resolve) => {
      if (scriptAlone) return;
      watch = setInterval(() => {
        // With a ping it did not answer: in a hidden tab this comes as little as once a minute
        if (pinged > heard.at && clock.now() - heard.at > STUCK_MS) return resolve('stuck');
        pinged = clock.now();
        port.postMessage({ type: 'ping', n: 0 });
      }, 1000);
    });
    // A check sent as each stage begins tells whether the page was still answering then
    const enter = (next: Stage) => {
      stage = next;
      port.postMessage({ type: 'ping', n: 0 });
    };
    const closed = (): PageInspection => ({ logs, text: '', closed: { stuck: heard.stage, at: heard.at - opened }, ...blockedOf() });
    /** Send the page a job and wait for its answer: null when there is none within `ms`, 'stuck' when the page stops answering first */
    const ask = (job: { type: string; code: string }, ms: number) =>
      Promise.race([answerTo(job), sleepOn(clock, ms, signal).then(() => null), stuck]);
    /** Run code on the page: what it returned or threw, as text */
    const evalIn = (code: string, ms: number) =>
      ask({ type: 'eval', code }, ms).then((d) => (d && d !== 'stuck' ? { result: d.type === 'evalResult' ? d.result : undefined, bytes: d.type === 'evalResult' ? d.bytes : undefined, error: d.error } : d));
    if ((await Promise.race([sleepOn(clock, waitMs, signal), stuck])) === 'stuck') return closed();
    enter('script');
    const ran = script ? await evalIn(script, scriptMs) : undefined;
    if (ran === 'stuck') return closed();
    const bytes = ran?.bytes ? { scriptBytes: ran.bytes } : {};
    if (scriptAlone && ran?.result !== undefined && !ran.error) {
      read = true;
      return { logs, text: '', scriptResult: ran.result, ...bytes, ...blockedOf() };
    }
    enter('reading');
    // Changes the script made, and logs it caused, have a moment to show
    if (script) await sleep(300);
    // Reading answers at once on a page that is not busy: one that does not answer is stuck
    const shown = await evalIn(textCode(selector), STUCK_MS);
    if (!shown || shown === 'stuck') return { ...closed(), scriptResult: ran?.result, ...bytes, scriptError: ran?.error };
    const boxes = layout ? await evalIn(LAYOUT_CODE, 2000) : undefined;
    const imgs = images ? await evalIn(IMAGES_CODE, 2000) : undefined;
    const picture = library ? await takeShot(library, ask) : undefined;
    // The last logs go out at most 0.2 s after they happen
    await sleep(250);
    read = true;
    return {
      logs,
      ...(selector === undefined ? { text: shown.result ?? '' } : cleanSelected(shown.result)),
      scriptResult: ran?.result,
      ...bytes,
      scriptError: ran?.error,
      ...(ran === null ? { scriptTimedOut: true } : {}),
      ...(boxes && boxes !== 'stuck' ? { layout: cleanLayout(boxes.result) } : {}),
      ...(imgs && imgs !== 'stuck' ? { images: cleanImages(imgs.result) } : {}),
      ...(picture ? { screenshot: picture } : {}),
      ...blockedOf()
    };
  } finally {
    clearInterval(watch);
    clock.stop();
    const end = () => (done.abort(), f.remove());
    if (read && picturing) void picturing.then(end);
    else end();
  }
}

/** A view's size as the frame's page gave it ([width, height]); undefined when it is not one */
function viewOf(raw: string | undefined): { width: number; height: number } | undefined {
  let v: unknown;
  try {
    v = JSON.parse(raw ?? '');
  } catch {
    return undefined;
  }
  const [width, height] = listOf(v);
  return typeof width === 'number' && typeof height === 'number' && Number.isFinite(width) && Number.isFinite(height) ? { width, height } : undefined;
}

/**
 * Size the frame `f` until the view its page has (seen(): undefined when it cannot tell) is `want`, before the page
 * starts: the browser gives an out-of-process frame its view, which is not always the frame's size (Chromium emulating
 * a phone gives it that size over the pixel ratio), and a frame may have none yet. A new size reaches the page a while
 * later, longer on a busy device: the frame is sized again only by the view that size gave. Gives up after FIT_TRIES,
 * leaving the frame as it is then
 */
async function fitView(f: HTMLIFrameElement, want: { width: number; height: number }, seen: () => Promise<{ width: number; height: number } | undefined>, clock: Clock, signal?: AbortSignal) {
  const tried: Record<'width' | 'height', { size: number; seen: number }[]> = { width: [], height: [] };
  let at = { ...want };
  let before: { width: number; height: number } | undefined;
  for (let i = 0; i < FIT_TRIES && !signal?.aborted; i++) {
    let v = await seen();
    for (let reads = 1; v && before && v.width === before.width && v.height === before.height && reads < FIT_READS && !signal?.aborted; reads++) {
      await sleepOn(clock, FIT_WAIT_MS, signal);
      v = await seen();
    }
    if (!v || (v.width === want.width && v.height === want.height)) return;
    // No view yet: the frame is not sized again, only waited for
    if (v.width && v.height) {
      tried.width.push({ size: at.width, seen: v.width });
      tried.height.push({ size: at.height, seen: v.height });
      at = { width: nextFrameSize(want.width, tried.width), height: nextFrameSize(want.height, tried.height) };
      f.style.width = `${at.width}px`;
      f.style.height = `${at.height}px`;
      before = v;
    }
    await sleepOn(clock, FIT_WAIT_MS, signal);
  }
}

/**
 * Picture a tried page with the library (its source on the way): the picture, or why there is none, as one clause the
 * tool's sentence ends with (an error's text, from the sandbox or the browser, on one line and without its final period)
 */
async function takeShot(
  library: Promise<string>,
  ask: (job: { type: string; code: string }, ms: number) => Promise<Answer | null | 'stuck'>
): Promise<{ image: Blob } | { error: string }> {
  const why = (text: string) => ({ error: text.replace(/\s+/g, ' ').trim().slice(0, 300).replace(/[\s.]+$/, '') || 'no reason was given' });
  try {
    const d = await ask({ type: 'shot', code: await library }, 10_000);
    if (d === 'stuck') return why(`the page stopped answering for ${STUCK_MS / 1000} s while it was pictured`);
    if (!d) return why('the page did not finish its picture within 10 s');
    if (d.error !== undefined) return why(d.error);
    return { image: await shotImage(d.type === 'shotResult' ? d.image : undefined) };
  } catch (e) {
    return why(messageOf(e) || String(e));
  }
}
