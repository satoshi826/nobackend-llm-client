// Text a model reads from a file's bytes: a PDF's through pdf.js (loaded only when needed), a text file's as it is.
// PDFs are kept as they are; their text is taken out when a model reads one or it is attached.
import { formatNumber } from '../../lib/i18n';
import { t } from './messages';
import { MAX_FILE_BYTES } from '../../lib/db/files';

const TEXT_EXT = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'xml', 'html', 'htm', 'yaml', 'yml', 'toml', 'ini', 'log',
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'hpp', 'cs', 'php',
  'sh', 'ps1', 'bat', 'sql', 'css', 'scss', 'vue', 'svelte', 'tex', 'srt', 'vtt'
]);


/** Largest text kept from one upload */
export const MAX_UPLOAD_CHARS = 2_000_000;

export class UnsupportedFileError extends Error {}

const ext = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';

export function isPdf(f: { name: string; type: string }) {
  return f.type === 'application/pdf' || ext(f.name) === 'pdf';
}

export function isTextLike(f: { name: string; type: string }) {
  return f.type.startsWith('text/') || /^application\/(json|xml|x-yaml|javascript|x-sh)/.test(f.type) || TEXT_EXT.has(ext(f.name));
}

export interface Extracted {
  text: string;
  truncated: boolean;
}

/** The text in a PDF, page by page; throws when it has none (a PDF of scans) */
export async function pdfText(data: Blob): Promise<string> {
  const text = await pdfToText(await data.arrayBuffer());
  if (!text.trim()) throw new UnsupportedFileError(t('extract.pdfEmpty'));
  return text;
}

/** A file fetched from the web as text, for reading it (a PDF's text, or a text file's) */
export async function extractText(file: File): Promise<Extracted> {
  if (file.size > MAX_FILE_BYTES) throw new UnsupportedFileError(t('extract.tooBig', { max: formatNumber(MAX_FILE_BYTES / 1024 / 1024) }));
  let text: string;
  if (isPdf(file)) text = await pdfText(file);
  else if (isTextLike(file)) {
    text = await file.text();
  } else {
    throw new UnsupportedFileError(t('extract.unsupported', { name: file.name }));
  }
  const truncated = text.length > MAX_UPLOAD_CHARS;
  return { text: truncated ? text.slice(0, MAX_UPLOAD_CHARS) : text, truncated };
}

// ---- PDF ----
let workerPort: Worker | null = null;
/** The worker's URL as Trusted Types lets it through, made once: a page may create a policy of one name only once */
let workerScriptUrl: string | undefined;
/**
 * What of Trusted Types this module calls, which lib.dom does not declare: where the browser has none, the name is not
 * defined at all (so it is read after typeof). The URL it makes is a TrustedScriptURL, which Worker takes where its
 * type says string
 */
declare const trustedTypes: { createPolicy(name: string, rules: { createScriptURL(u: string): string }): { createScriptURL(u: string): string } } | undefined;

/** pdf.js worker created through a Trusted Types policy that allows only the bundled worker URL */
function pdfWorker(url: string): Worker {
  if (workerPort) return workerPort;
  const tt = typeof trustedTypes === 'undefined' ? undefined : trustedTypes;
  const scriptUrl = (workerScriptUrl ??= tt
    ? tt
        .createPolicy('app-pdf', {
          createScriptURL: (u: string) => {
            if (u !== url) throw new TypeError(t('extract.workerUrl'));
            return u;
          }
        })
        .createScriptURL(url)
    : url);
  const w = new Worker(scriptUrl, { type: 'module' });
  // A worker that fails to load is dropped so the next attempt starts a fresh one
  w.addEventListener('error', () => {
    if (workerPort === w) workerPort = null;
  });
  workerPort = w;
  return w;
}

/** pdf.js can hang when its worker cannot start; give up after a while instead of waiting forever */
function inTime<T>(work: Promise<T>): Promise<T> {
  let timer = 0;
  const timeout = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => {
      workerPort?.terminate();
      workerPort = null;
      reject(new UnsupportedFileError(t('extract.pdfTimeout')));
    }, 60_000);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export type PdfDoc = Awaited<ReturnType<(typeof import('pdfjs-dist'))['getDocument']>['promise']>;

/** Open a PDF with pdf.js (in its worker, under the worker's CSP), use it, and let it go */
async function withPdf<T>(data: ArrayBuffer, work: (doc: PdfDoc) => Promise<T>): Promise<T> {
  const [pdfjs, { default: workerUrl }] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
  const port = pdfWorker(new URL(workerUrl, location.href).href);
  const failed = new Promise<never>((_, reject) =>
    port.addEventListener('error', () => reject(new UnsupportedFileError(t('extract.pdfWorker'))), { once: true })
  );
  const task = pdfjs.getDocument({
    // One pdf.js worker on the port for every document, given here so that no document owns it: one that pdf.js made
    // for a document goes down with that document, and while it closes no other opens on it (read_file reads a PDF's
    // text, and the request right after draws its pages)
    worker: pdfjs.PDFWorker.create({ port }),
    data: new Uint8Array(data),
    cMapUrl: `${import.meta.env.BASE_URL}pdfjs/cmaps/`,
    cMapPacked: true,
    disableFontFace: true,
    useSystemFonts: false,
    // The worker's CSP (csp.config.ts workerCsp) lets it fetch and compile nothing: the page fetches the character
    // maps, and code in a PDF (PostScript functions) is interpreted, never compiled to WebAssembly
    useWorkerFetch: false,
    useWasm: false
  });
  failed.catch(() => {});
  try {
    return await work(await Promise.race([task.promise, failed]));
  } finally {
    void task.destroy();
  }
}

function pdfToText(data: ArrayBuffer): Promise<string> {
  return inTime(
    withPdf(data, async (doc) => {
      const pages: string[] = [];
      let any = false;
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const tc = await page.getTextContent();
        let line = '';
        const lines: string[] = [];
        for (const item of tc.items) {
          // Marked content (no text) is skipped
          if (!('str' in item)) continue;
          line += item.str;
          if (item.hasEOL) {
            lines.push(line);
            line = '';
          }
        }
        if (line) lines.push(line);
        const body = lines.join('\n').trim();
        if (body) any = true;
        pages.push(`${t('extract.page', { n: i })}\n${body}`);
        page.cleanup();
      }
      return any ? pages.join('\n\n') : '';
    })
  );
}

/** Draw one page of an open PDF on a canvas, its longer side at most `maxSide` CSS pixels (times the device's ratio) */
export async function drawPdfPage(doc: PdfDoc, n: number, canvas: HTMLCanvasElement, maxSide: number, ratio = 1) {
  const page = await doc.getPage(n);
  const base = page.getViewport({ scale: 1 });
  const scale = (maxSide / Math.max(base.width, base.height)) * ratio;
  const viewport = page.getViewport({ scale });
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const canvasContext = canvas.getContext('2d');
  if (!canvasContext) throw new Error('No 2D context');
  await page.render({ canvas, canvasContext, viewport }).promise;
  page.cleanup();
}

/** A page's size in PDF points (width, height), to keep its place before it is drawn */
export async function pdfPageSize(doc: PdfDoc, n: number): Promise<{ width: number; height: number }> {
  const v = (await doc.getPage(n)).getViewport({ scale: 1 });
  return { width: v.width, height: v.height };
}

/** Pages of a PDF ('1-5', '3', '2,4-6') within its count, at most `max` of them; the first five when none are given */
export function pickPages(spec: string | undefined, total: number, max: number): number[] {
  const out: number[] = [];
  for (const part of (spec || '1-5').split(',')) {
    const m = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(part);
    if (!m) continue;
    const from = Number(m[1]);
    const to = Math.min(total, Number(m[2] ?? m[1]));
    for (let p = Math.max(1, from); p <= to && out.length < max; p++) if (!out.includes(p)) out.push(p);
  }
  return out;
}

/** Pages of a PDF as images (WebP, else PNG), their longer side at most `maxSide` pixels, and how many pages it has */
export function pdfPageImages(data: Blob, pages: string | undefined, max: number, maxSide: number): Promise<{ total: number; shown: number[]; images: Blob[] }> {
  return data.arrayBuffer().then((bytes) =>
    inTime(
      withPdf(bytes, async (doc) => {
        const shown = pickPages(pages, doc.numPages, max);
        const images: Blob[] = [];
        const canvas = document.createElement('canvas');
        for (const n of shown) {
          await drawPdfPage(doc, n, canvas, maxSide);
          images.push(await new Promise<Blob>((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error('No image of the page'))), 'image/webp', 0.85)));
        }
        return { total: doc.numPages, shown, images };
      })
    )
  );
}

/** An open PDF for a page that shows it: its pages are drawn while it is open; close lets it go */
export async function openPdf(data: Blob): Promise<{ doc: PdfDoc; close(): void }> {
  const bytes = await data.arrayBuffer();
  return new Promise((ok, fail) => {
    let release: () => void = () => {};
    const done = new Promise<void>((r) => (release = r));
    withPdf(bytes, (doc) => {
      ok({ doc, close: release });
      return done;
    }).catch(fail);
  });
}
