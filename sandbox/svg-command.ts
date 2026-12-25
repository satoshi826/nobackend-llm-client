// rsvg-convert as librsvg's command does it, in the shell's worker: it reads the SVG and the pictures it names by a
// relative path through the shell's filesystem, has the sandbox page draw it part by part (svg-page.ts), and writes the
// PNG from the parts, so that a large one is never in memory whole but as its file.
import { errno, resolvePath, strerror } from '../src/lib/shell/args';
import type { CommandContext } from '../src/lib/shell/types';
import { pngWriter } from './png';
import { USAGE } from './rsvg-command';
import type { FromPage, SvgJob, ToPage } from './svg-page';

const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml' };
const LONG: Record<string, string> = { '--width': '-w', '--height': '-h', '--zoom': '-z', '--x-zoom': '-x', '--y-zoom': '-y', '--output': '-o', '--format': '-f', '--background-color': '-b', '--keep-aspect-ratio': '-a' };

type Args = Omit<SvgJob, 'svg' | 'files'> & { file?: string; out?: string };

export function argsOf(argv: string[]): Args | string {
  const a: Args = { zoomX: 1, zoomY: 1, keep: false };
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i] ?? '';
    let value: string | undefined;
    const eq = /^(--[\w-]+)=(.*)$/s.exec(arg);
    const joined = /^(-[whzxyofb])(.+)$/s.exec(arg);
    if (eq) [, arg = '', value] = eq;
    else if (joined) [, arg = '', value] = joined;
    arg = LONG[arg] ?? arg;
    if (arg === '-a') {
      a.keep = true;
      continue;
    }
    if (/^-[whzxyofb]$/.test(arg)) {
      value ??= argv[++i];
      if (value === undefined) return `${arg} needs a value`;
      if (arg === '-o') a.out = value;
      else if (arg === '-b') a.background = value;
      else if (arg === '-f') {
        if (value !== 'png') return `-f ${value} is not here: only png`;
      } else {
        const n = Number(value.replace(/px$/, ''));
        if (!(n > 0 && Number.isFinite(n))) return `${arg} takes a number above 0, in px`;
        if (arg === '-w') a.width = n;
        else if (arg === '-h') a.height = n;
        if (arg === '-z' || arg === '-x') a.zoomX = n;
        if (arg === '-z' || arg === '-y') a.zoomY = n;
      }
    } else if (arg.startsWith('-') && arg !== '-') return `the option ${arg} is not here`;
    else if (a.file !== undefined) return 'one SVG at a time';
    else a.file = arg;
  }
  return a;
}

/** The relative files an SVG's pictures name */
const picturesOf = (svg: string) => [...new Set(Array.from(svg.matchAll(/\b(?:href|src)\s*=\s*(["'])([^"'#][^"']*)\1/g), (m) => m[2] ?? ''))].filter((u) => !/^[a-z][\w+.-]*:|^\/\//i.test(u) && TYPES[(/\.(\w+)$/.exec(u)?.[1] ?? '').toLowerCase()]);

function dataUrl(bytes: Uint8Array, type: string) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${type};base64,${btoa(s)}`;
}

const reason = (e: unknown) => errno(e) ? strerror(e) : (e instanceof Error ? e.message : String(e));

/** All of stdin, as much as a command may hold */
async function stdinOf(ctx: CommandContext): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for (let c = await ctx.stdin.read(); c; c = await ctx.stdin.read()) {
    size += c.length;
    if (size > ctx.maxBuffer) throw new Error('it is too large');
    parts.push(c);
  }
  return new Uint8Array(await new Blob(parts.map((p) => p.slice().buffer)).arrayBuffer());
}

/** How long a part may take to draw, about: the app, on the page's thread, waits meanwhile */
const PART_MS = 30;
/** What the rows of one may add to a time each part takes, at most */
const ROWS_MS = 250;

/**
 * How many rows to ask for next, from what two parts took: a time every part takes (its filters and shapes are gone
 * through each time) and one for each row. Where the first is long, the rows of a part take as long again (up to
 * ROWS_MS), so that the whole takes about twice what it would in one
 */
export function rowsNext(a: { rows: number; ms: number }, b: { rows: number; ms: number }): number {
  const each = Math.max(0.0005, (b.ms - a.ms) / (b.rows - a.rows || 1));
  const fixed = Math.max(0, Math.min(b.ms, b.ms - each * b.rows));
  return Math.max(1, Math.min(b.rows * 2, Math.floor(Math.max(PART_MS - fixed, Math.min(fixed, ROWS_MS)) / each)));
}

/** Draws the job through the page behind `port`, and gives the PNG with its size and what was noted */
async function drawn(port: MessagePort, job: SvgJob, signal: AbortSignal) {
  const ask = (m: ToPage) =>
    new Promise<FromPage>((resolve) => {
      port.onmessage = (e: MessageEvent<FromPage>) => resolve(e.data);
      port.postMessage(m);
    });
  const opened = await ask({ open: job });
  if ('error' in opened) throw new Error(opened.error);
  if (!('width' in opened)) throw new Error('the sandbox sent an unexpected result');
  const { width, height, notes } = opened;
  const png = pngWriter(width, height);
  let before = { rows: 0, ms: 0 };
  let rows = 1;
  for (let y = 0; y < height; ) {
    signal.throwIfAborted();
    const n = Math.min(rows, height - y);
    const part = await ask({ y, rows: n });
    if ('error' in part) throw new Error(part.error);
    if (!('pixels' in part)) throw new Error('the sandbox sent an unexpected result');
    png.add(new Uint8ClampedArray(part.pixels));
    y += n;
    const now = { rows: n, ms: part.ms };
    // The first also lays the SVG out: it tells nothing of the next
    rows = y === n ? 4 : before.rows === n ? n : before.rows ? rowsNext(before, now) : 16;
    if (y > n) before = now;
  }
  return { png: png.end(), width, height, notes };
}

/** sees: as render's. port: to the sandbox page's half (svg-page.ts) */
export async function rsvgConvert(ctx: CommandContext, port: MessagePort, sees: boolean): Promise<number> {
  const fail = async (why: string) => {
    await ctx.stderr.write(`rsvg-convert: ${why}\n`);
    return 1;
  };
  const a = argsOf(ctx.argv.slice(1));
  if (typeof a === 'string') return fail(`${a}\nusage: ${USAGE}`);
  const { file, out, ...job } = a;
  const stdin = file === undefined || file === '-';
  const path = stdin ? undefined : resolvePath(ctx.cwd, file);
  let bytes: Uint8Array;
  try {
    bytes = path ? await ctx.fs.read(path) : await stdinOf(ctx);
  } catch (e) {
    return fail(`${file ?? 'stdin'}: ${reason(e)}`);
  }
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return fail(`${file ?? 'stdin'}: a compressed SVG (.svgz) is not read here`);
  const svg = new TextDecoder().decode(bytes);
  if (!svg.trim()) return fail(`${file ?? 'stdin'}: it is empty`);
  const dir = path ? path.slice(0, path.lastIndexOf('/') + 1) : ctx.cwd;
  const files: Record<string, string> = {};
  for (const url of picturesOf(svg)) {
    let name = url.replace(/&amp;/g, '&');
    try {
      name = decodeURIComponent(name);
    } catch {
      // Not encoded: the name as it is
    }
    try {
      files[url.replace(/&amp;/g, '&')] = dataUrl(await ctx.fs.read(resolvePath(dir, name)), TYPES[(/\.(\w+)$/.exec(name)?.[1] ?? '').toLowerCase()] ?? '');
    } catch (e) {
      return fail(`${file ?? 'stdin'} names ${url}: ${reason(e)}`);
    }
  }
  let result: Awaited<ReturnType<typeof drawn>>;
  try {
    result = await drawn(port, { ...job, svg, files }, ctx.signal);
  } catch (e) {
    return fail(`${file ?? 'stdin'}: ${reason(e)}`);
  }
  for (const n of result.notes) await ctx.stderr.write(`rsvg-convert: ${n}\n`);
  const { png } = result;
  if (out === undefined) {
    await ctx.stdout.write(png);
    return 0;
  }
  const to = resolvePath(ctx.cwd, out);
  try {
    await ctx.fs.write(to, png);
  } catch (e) {
    return fail(`${out}: ${reason(e)}`);
  }
  // librsvg says nothing; a model that sees images is told how to look, as render tells it
  await ctx.stdout.write(`wrote ${to} (${result.width}×${result.height} px)${sees ? ': read_file shows it to you' : ''}\n`);
  return 0;
}
