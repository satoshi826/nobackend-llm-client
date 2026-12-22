/* oxlint-disable typescript/consistent-type-assertions, typescript/no-base-to-string -- the browser's classes are widened to node-canvas's here, and called with what a script gives */
// The npm package `canvas` (node-canvas) as the shell's node gives it to a script: its interface over the
// browser's OffscreenCanvas, which draws in the worker the script runs in. Bundled with png.ts and jpeg.ts into one
// module (scripts/carried.ts), which node.js loads when a script first requires or imports `canvas`. What node-canvas
// has and this does not (PDF, SVG and streams) throws, naming what to use instead; what the browser would leave
// undone without a word (a font it does not have, a filter it does not read, a canvas too large) is said or throws.
import fs from 'node:fs';
import { Buffer } from 'node:buffer';
import { missingFonts } from './font-check';
import { filterFor } from './canvas-filter';
import { BAND, encodeJpeg } from './jpeg';
import { pngWriter } from './png';

/**
 * Most pixels a side, and in all: beyond the first browsers give a canvas that stays blank. A canvas of the second
 * holds 144 MB, and saving it needs little more than its file beside that: what a phone's browser stands
 */
const MAX_SIDE = 16384;
const MAX_PIXELS = 36e6;
/** From this many on, a canvas is tried before it is given: a phone's limit is lower than a computer's */
const TRY_PIXELS = 16 * 1024 * 1024;

/** What node.js puts there for the modules of a run: the promises its end waits for */
declare const process: { stderr: { write(s: string): void }; cwd(): string };
const bridge = (globalThis as unknown as Record<symbol, { track<T>(p: Promise<T>): Promise<T> }>)[Symbol.for('nodeScript')];
const track = <T>(p: Promise<T>): Promise<T> => (bridge ? bridge.track(p) : p);

const said = new Set<string>();
/** Told once a run on stderr */
function warn(text: string) {
  if (said.has(text)) return;
  said.add(text);
  process.stderr.write(`canvas: ${text}\n`);
}
const not = (what: string, instead: string) => new Error(`canvas: ${what} is not here: ${instead}`);

function checkSize(width: number, height: number) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 0 || height < 0) throw new RangeError(`canvas: ${width}×${height} is not a size`);
  if (width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS)
    throw new RangeError(`canvas: ${width}×${height} px is too large here: at most ${MAX_SIDE} px a side and ${MAX_PIXELS / 1e6} megapixels (6000×6000). Draw it smaller, or in parts.`);
}

// ---- pictures read ----
type Source = string | URL | ArrayBuffer | ArrayBufferView;

/** What a file that is not a picture the browser reads is, from its first bytes, for the error */
function kindOf(b: Uint8Array): string {
  const head = new TextDecoder('latin1').decode(b.subarray(0, 512));
  if (/^\s*(?:\u00ef\u00bb\u00bf)?\s*<(?:\?xml|!--|!DOCTYPE svg|svg)/i.test(head)) return 'svg';
  if (/^.{4}ftyp(heic|heix|mif1|hevc)/s.test(head)) return 'HEIC';
  if (/^(II\*\0|MM\0\*)/.test(head)) return 'TIFF';
  if (head.startsWith('%PDF')) return 'PDF';
  return '';
}

async function bytesOf(source: Source): Promise<{ data: Uint8Array; name: string }> {
  if (source instanceof ArrayBuffer) return { data: new Uint8Array(source), name: 'the image given' };
  if (ArrayBuffer.isView(source)) return { data: new Uint8Array(source.buffer, source.byteOffset, source.byteLength), name: 'the image given' };
  if (typeof source !== 'string' && !(source instanceof URL)) throw new TypeError('canvas: loadImage takes a path, a URL or a Buffer');
  const s = String(source);
  const data = /^data:[^,]*?(;base64)?,(.*)$/is.exec(s);
  if (data) return { data: data[1] ? Buffer.from(data[2] ?? '', 'base64') : new TextEncoder().encode(decodeURIComponent(data[2] ?? '')), name: 'the data: URL' };
  if (/^https?:/i.test(s)) {
    const r = await fetch(s);
    if (!r.ok) throw new Error(`canvas: ${s}: ${r.status}`);
    return { data: new Uint8Array(await r.arrayBuffer()), name: s };
  }
  // Missing: fs's own error (ENOENT), as Node's
  return { data: fs.readFileSync(s.startsWith('file:') ? new URL(s) : s), name: s };
}

/** A picture, decoded: what drawImage, createPattern and WebGL textures take */
type Loaded = ImageBitmap & { naturalWidth: number; naturalHeight: number; complete: true };

async function decoded(source: Source): Promise<Loaded> {
  const { data, name } = await bytesOf(source);
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([data.slice().buffer]));
  } catch {
    const kind = kindOf(data);
    if (kind === 'svg') throw new Error(`canvas: ${name} is an SVG, which cannot be read here: make a PNG of it first, with rsvg-convert -o out.png ${/^(the|https?:)/.test(name) ? 'in.svg' : name} in bash, and load that.`);
    throw new Error(`canvas: ${name} is ${kind ? `a ${kind} file` : 'no picture this browser reads'}: it reads PNG, JPEG, WebP, GIF, BMP and AVIF.`);
  }
  return Object.assign(bitmap, { naturalWidth: bitmap.width, naturalHeight: bitmap.height, complete: true as const });
}
export const loadImage = (source: Source): Promise<Loaded> => track(decoded(source));

/** new Image(): src starts the reading, onload tells its end. node-canvas reads a Buffer at once; a browser cannot */
export class Image {
  onload: (() => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  bitmap?: Loaded;
  #src: Source = '';
  get src() {
    return this.#src;
  }
  set src(v: Source) {
    this.#src = v;
    delete this.bitmap;
    void loadImage(v).then(
      (b) => {
        this.bitmap = b;
        this.onload?.();
      },
      (e: unknown) => {
        if (!this.onerror) throw e;
        this.onerror(e);
      }
    );
  }
  get complete() {
    return !!this.bitmap;
  }
  get width() {
    return this.bitmap?.width ?? 0;
  }
  get height() {
    return this.bitmap?.height ?? 0;
  }
  get naturalWidth() {
    return this.width;
  }
  get naturalHeight() {
    return this.height;
  }
}
/** What the browser draws for what a script gives: an Image's picture, once it is read */
function drawable(v: unknown): unknown {
  if (!(v instanceof Image)) return v;
  if (!v.bitmap) throw new Error('canvas: this Image is not read yet: a browser reads one only asynchronously. Use const img = await loadImage(path or Buffer), or draw in its onload.');
  return v.bitmap;
}

// ---- the 2D context: the browser's own, with what it would leave undone in silence told ----
const proto = OffscreenCanvasRenderingContext2D.prototype;
const accessor = (name: string) => Object.getOwnPropertyDescriptor(proto, name);
let scratch: OffscreenCanvasRenderingContext2D | null = null;
const measure = (families: string, text: string) => {
  scratch ??= new OffscreenCanvas(1, 1).getContext('2d');
  if (!scratch) return 0;
  scratch.font = `40px ${families}`;
  return scratch.measureText(text).width;
};

/** Answers what to call when the canvas is given a new size, which resets its context */
function guard(ctx: OffscreenCanvasRenderingContext2D): () => void {
  const own = (name: string, get: () => unknown, set: (v: unknown) => void) => Object.defineProperty(ctx, name, { configurable: true, enumerable: true, get, set });
  const font = accessor('font');
  own(
    'font',
    () => font?.get?.call(ctx),
    (v) => {
      const before: unknown = font?.get?.call(ctx);
      const sentinel = '1px monospace';
      font?.set?.call(ctx, sentinel);
      font?.set?.call(ctx, v);
      if (font?.get?.call(ctx) === sentinel && v !== sentinel) {
        font?.set?.call(ctx, before);
        return warn(`the font ${JSON.stringify(v)} is not one CSS reads ("bold 48px Arial"): ${JSON.stringify(before)} stays`);
      }
      const families = /\d(?:px|pt|em|rem|%|pc|in|cm|mm)(?:\s*\/\s*\S+)?\s+(.+)$/i.exec(String(v))?.[1];
      const missing = families && missingFonts(families, measure);
      if (missing) warn(`no font ${missing.map((f) => JSON.stringify(f)).join(' or ')} here: the browser's default font is drawn. Name one there is, or sans-serif, serif or monospace, which draw Japanese and Chinese too; or registerFont a font file.`);
    }
  );
  const filter = accessor('filter');
  const native: ReturnType<typeof filterFor> = {
    get: () => String(filter?.get?.call(ctx)),
    set(v: string) {
      filter?.set?.call(ctx, 'none');
      filter?.set?.call(ctx, v);
      return /^\s*(none)?\s*$/i.test(v) || filter?.get?.call(ctx) !== 'none';
    },
    forget: () => {}
  };
  const drawImage = ctx.drawImage.bind(ctx) as (...a: unknown[]) => void;
  const createPattern = ctx.createPattern.bind(ctx) as (...a: unknown[]) => CanvasPattern | null;
  Object.assign(ctx, {
    drawImage: (v: unknown, ...a: unknown[]) => drawImage(drawable(v), ...a),
    createPattern: (v: unknown, repeat: unknown) => createPattern(drawable(v), repeat ?? 'repeat'),
    addPage() {
      throw not('addPage (a PDF of pages)', 'draw each page on a canvas of its own and save PNGs.');
    }
  });
  // Safari has no filter: its stand-in wraps the drawing calls as they are by now
  const f = filter ? native : filterFor(ctx);
  own('filter', f.get, (v) => {
    const text = String(v);
    if (/url\(/i.test(text)) throw not('a filter from an SVG (url(…))', 'use blur(), brightness(), contrast(), grayscale(), hue-rotate(), invert(), opacity(), saturate(), sepia() or drop-shadow().');
    if (!f.set(text)) throw new Error(`canvas: the filter ${JSON.stringify(text)} is not one CSS reads ("blur(4px) saturate(1.2)")`);
  });
  return f.forget;
}

/** The arguments of an encoding: node-canvas's config object, or the browser's quality number */
const configOf = (v: unknown): Record<string, unknown> => (typeof v === 'number' ? { quality: v } : typeof v === 'object' && v ? { ...v } : {});
type Callback = (err: Error | null, data?: unknown) => void;

export class Canvas extends OffscreenCanvas {
  /** three.js's setSize sets the size on a page's canvas here; it says nothing of the picture */
  style: Record<string, string> = {};
  #kind: 'none' | '2d' | 'webgl' = 'none';
  #resized = () => {};

  constructor(width: number, height: number, type?: string) {
    checkSize(width, height);
    if (type === 'svg') throw not('an SVG canvas', "write the SVG's text yourself, with fs.writeFileSync.");
    if (type === 'pdf') throw not('a PDF canvas', 'draw a PNG, or make the PDF with python3.');
    super(width, height);
    if (width * height > TRY_PIXELS) {
      const tried = new OffscreenCanvas(width, height);
      const g = tried.getContext('2d', { willReadFrequently: true });
      g?.fillRect(width - 1, height - 1, 1, 1);
      const drawn = g?.getImageData(width - 1, height - 1, 1, 1).data[3] === 255;
      // Its memory is given back at once, before this one takes as much
      tried.width = 0;
      if (!drawn) throw new RangeError(`canvas: ${width}×${height} px is more than this browser can draw: draw it smaller, or in parts.`);
    }
  }
  override get width() {
    return super.width;
  }
  override set width(v: number) {
    checkSize(v, super.height);
    super.width = v;
    this.#resized();
  }
  override get height() {
    return super.height;
  }
  override set height(v: number) {
    checkSize(super.width, v);
    super.height = v;
    this.#resized();
  }
  // Its pixels are read back by toBuffer, so they are kept where that is quick; a WebGL drawing is kept until then
  override getContext(kind: string, options?: Record<string, unknown>): never {
    const get = super.getContext.bind(this) as (k: string, o: unknown) => unknown;
    if (kind === '2d') {
      const ctx = get('2d', { willReadFrequently: true, ...options }) as OffscreenCanvasRenderingContext2D | null;
      if (!ctx) throw new Error(`canvas: no 2D context: ${this.#kind === 'webgl' ? 'this canvas is already a WebGL one' : 'the browser gave none'}`);
      if (this.#kind === 'none') this.#resized = guard(ctx);
      this.#kind = '2d';
      return ctx as never;
    }
    if (kind === 'webgl2' || kind === 'webgl') {
      const gl = get(kind, { ...options, preserveDrawingBuffer: true });
      if (!gl) throw new Error(`canvas: no ${kind} context: ${this.#kind === '2d' ? 'this canvas is already a 2D one' : 'this browser or device has no WebGL in a worker'}`);
      this.#kind = 'webgl';
      return gl as never;
    }
    throw not(`the context ${JSON.stringify(kind)}`, "use '2d' or 'webgl2'.");
  }

  /** Reads its pixels by rows, whichever context drew them */
  #rows(): (y: number, rows: number) => Uint8ClampedArray {
    const { width, height } = this;
    let g = this.#kind === '2d' ? (super.getContext('2d') as OffscreenCanvasRenderingContext2D) : null;
    if (!g) {
      g = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
      if (!g) throw new Error('canvas: the browser gave no 2D context');
      g.drawImage(this, 0, 0);
    }
    const from = g;
    return (y, rows) => from.getImageData(0, y, width, rows).data;
  }
  #encode(type: string, config: unknown): Uint8Array {
    const { width, height } = this;
    if (!width || !height) throw new Error(`canvas: a canvas of ${width}×${height} px has no picture`);
    const c = configOf(config);
    if (type === 'image/png') {
      if (c.palette !== undefined) throw not('a PNG with a palette', 'leave the palette out.');
      const read = this.#rows();
      const png = pngWriter(width, height, typeof c.compressionLevel === 'number' ? c.compressionLevel : 6);
      for (let y = 0; y < height; y += BAND) png.add(read(y, Math.min(BAND, height - y)));
      return png.end();
    }
    if (type === 'image/jpeg') {
      if (c.progressive) throw not('a progressive JPEG', 'leave progressive out.');
      return encodeJpeg(this.#rows(), width, height, typeof c.quality === 'number' ? Math.max(0, Math.min(1, c.quality)) : 0.75, c.chromaSubsampling !== false);
    }
    if (type === 'image/webp') throw not('WebP from toBuffer', "write 'image/png' or 'image/jpeg'.");
    if (type === 'raw') throw not("toBuffer('raw')", 'use ctx.getImageData(0, 0, width, height).data, which is RGBA.');
    throw new TypeError(`canvas: toBuffer writes 'image/png' and 'image/jpeg', not ${JSON.stringify(type)}`);
  }
  toBuffer(...a: unknown[]): Buffer | undefined {
    if (typeof a[0] !== 'function') {
      const b = this.#encode(String(a[0] ?? 'image/png'), a[1]);
      return Buffer.from(b.buffer, b.byteOffset, b.length);
    }
    const [done, type, config] = a as [Callback, unknown, unknown];
    void track(Promise.resolve().then(() => this.toBuffer(type ?? 'image/png', config))).then(
      (b) => done(null, b),
      (e: unknown) => done(e instanceof Error ? e : new Error(String(e)))
    );
    return undefined;
  }
  toDataURL(...a: unknown[]): string {
    if (a.some((x) => typeof x === 'function')) throw not('toDataURL with a callback', 'it answers at once: const url = canvas.toDataURL().');
    const type = String(a[0] ?? 'image/png');
    const b = this.#encode(type, a[1]);
    return `data:${type};base64,${Buffer.from(b.buffer, b.byteOffset, b.length).toString('base64')}`;
  }
  // The browser's own, which gives a PNG for a type it does not write
  override async convertToBlob(options?: ImageEncodeOptions): Promise<Blob> {
    const b = await track(super.convertToBlob(options));
    if (options?.type && b.type !== options.type) throw not(`${options.type} from this browser`, "use 'image/png' or 'image/jpeg'.");
    // The run waits for its bytes, as it does for a response's (node.js's fetch)
    const [buffer, text] = [b.arrayBuffer.bind(b), b.text.bind(b)];
    Object.defineProperties(b, { arrayBuffer: { value: () => track(buffer()) }, text: { value: () => track(text()) } });
    return b;
  }
  createPNGStream(): never {
    throw not('createPNGStream', "use fs.writeFileSync('out.png', canvas.toBuffer('image/png')).");
  }
  createJPEGStream(): never {
    throw not('createJPEGStream', "use fs.writeFileSync('out.jpg', canvas.toBuffer('image/jpeg', { quality: 0.9 })).");
  }
  createPDFStream(): never {
    throw not('createPDFStream', 'draw a PNG, or make the PDF with python3.');
  }
}

export const createCanvas = (width: number, height: number, type?: string) => new Canvas(width, height, type);
export function createImageData(a: number | Uint8ClampedArray, b: number, c?: number): globalThis.ImageData {
  return typeof a === 'number' ? new globalThis.ImageData(a, b) : new globalThis.ImageData(new Uint8ClampedArray(a), b, c);
}

// ---- fonts: the browser's (the device's), and font files given ----
const fonts = () => (globalThis as unknown as { fonts: { add(f: FontFace): void; delete(f: FontFace): void } }).fonts;
const registered: FontFace[] = [];
export function registerFont(path: string, face: { family: string; weight?: string | number; style?: string }) {
  if (!face?.family) throw new TypeError("canvas: registerFont(path, { family: 'Name' }) takes the name to use in ctx.font");
  const data = fs.readFileSync(path);
  const f = new FontFace(face.family, data.slice().buffer, { weight: String(face.weight ?? 'normal'), style: face.style ?? 'normal' });
  if (f.status !== 'loaded') {
    void f.loaded.catch(() => {});
    throw new Error(`canvas: ${path} is no font file this browser reads: give a .ttf, .otf, .woff or .woff2.`);
  }
  fonts().add(f);
  registered.push(f);
}
export function deregisterAllFonts() {
  for (const f of registered.splice(0)) fonts().delete(f);
}

const { ImageData, DOMMatrix, DOMPoint } = globalThis;
const CanvasRenderingContext2D = OffscreenCanvasRenderingContext2D;
export { ImageData, DOMMatrix, DOMPoint, CanvasRenderingContext2D };
export default { createCanvas, loadImage, registerFont, deregisterAllFonts, createImageData, Canvas, Image, ImageData, DOMMatrix, DOMPoint, CanvasRenderingContext2D };
