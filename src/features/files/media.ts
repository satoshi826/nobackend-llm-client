// Files a model is shown as themselves (lib/chat/request.ts MediaPart): an image to a model that sees, a PDF as a
// document to a provider that reads PDFs, else as images of its pages to a model that sees, else as its text. What is
// sent is made once per file version (the one attached or read) and kept while the app is open, up to KEPT_CHARS (the
// least recently sent goes first).
import type { MediaPart } from '../../lib/providers/types';
import { registerMediaResolver, type MediaCaps } from '../../lib/chat/request';
import { blobToBase64 } from '../../lib/base64';
import { getFile, readVersion } from '../../lib/db/files';
import type { FileEntry } from '../../lib/db/catalog';
import { formatBytes } from '../../lib/i18n';
import { messageOf } from '../../lib/parse';
import { pdfPageImages } from './extract';
import { MAX_PDF_PAGES } from './tools';

/** Longest side of an image sent to a model: what models take without scaling it down themselves */
export const MAX_IMAGE_SIDE = 1568;
/** Image types every provider takes as they are */
const SENT_AS_IS = /^image\/(png|jpeg|webp|gif)$/;
/** An image this small (and of such a type) goes as it is */
const SMALL_BYTES = 1024 * 1024;

/** An image as sent: as it is when small enough, else scaled down to MAX_IMAGE_SIDE as WebP */
async function sendable(blob: Blob): Promise<Blob> {
  const bmp = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bmp.width, bmp.height));
    if (scale === 1 && blob.size <= SMALL_BYTES && SENT_AS_IS.test(blob.type)) return blob;
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * scale)), Math.max(1, Math.round(bmp.height * scale)));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No 2D context');
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    return await canvas.convertToBlob({ type: 'image/webp', quality: 0.85 });
  } finally {
    bmp.close();
  }
}

type Resolved = { media: MediaPart[]; text?: string };

/**
 * What is kept of what was sent, at most, in characters of its base64: the images and PDFs of a long conversation
 * (some hundred images), not every one sent since the app was opened, which a phone would run out of memory for
 */
const KEPT_CHARS = 32 * 1024 * 1024;

/**
 * What is sent for a file to a model, by its key (file version and model): made the first time and kept, up to
 * `limit` characters of base64 in all, the least recently sent going first
 */
export function keptUpTo(limit: number) {
  /** What was sent, the least recently sent first; chars: its base64's, once it is made */
  const made = new Map<string, { r: Promise<Resolved>; chars: number }>();
  let kept = 0;
  return (key: string, make: () => Promise<Resolved>): Promise<Resolved> => {
    const had = made.get(key);
    if (had) {
      made.delete(key);
      made.set(key, had);
      return had.r;
    }
    const e = { r: make(), chars: 0 };
    made.set(key, e);
    e.r.then(
      (x) => {
        if (made.get(key) !== e) return;
        e.chars = x.media.reduce((n, p) => n + (p.data?.length ?? 0), 0);
        kept += e.chars;
        for (const [k, old] of made) {
          if (kept <= limit || k === key) break;
          made.delete(k);
          kept -= old.chars;
        }
      },
      // A failure is not kept; the file's own text (or a note) goes in its place
      () => made.get(key) === e && made.delete(key)
    );
    return e.r;
  };
}
const sent = keptUpTo(KEPT_CHARS);

/** What goes in place of a file a model cannot take */
const unseen = (m: MediaPart, why: string): Resolved => ({ media: [], text: m.text ?? why });

/** The version of a file a part asks for (MediaPart.version; the current one when it names none) as bytes; undefined when it is not kept */
async function versionOf(f: FileEntry, version: number | undefined): Promise<Blob | undefined> {
  const c = await readVersion(f.id, version || f.current.at);
  return typeof c === 'string' ? new Blob([c], { type: f.mime }) : c;
}

async function resolve(m: MediaPart & { fileId: string }, caps: MediaCaps): Promise<Resolved> {
  // Asked again at every later request, so what became of the file since is told as later than the message it stands in
  const f = await getFile(m.fileId);
  if (!f) return { media: [], text: `[${m.name} was deleted after this, so it is no longer sent here.]` };
  const data = await versionOf(f, m.version);
  if (!data) return { media: [], text: `[${m.name} was changed after this, and the version from then is no longer kept, so it is no longer sent here.]` };
  const size = `${f.mime}, ${formatBytes(f.bytes)}`;
  if (f.kind === 'image') {
    if (!caps.vision) return unseen(m, `[${m.name} (${size}) is an image, and this model cannot see images, so it was not sent.]`);
    const out = await sendable(data);
    // Its path after it: tools reach it by that (generate_image's reference_images, bash)
    return { media: [{ ...m, mimeType: out.type, data: await blobToBase64(out) }], text: `[${m.name}]` };
  }
  if (f.kind === 'pdf') {
    if (caps.pdf) return { media: [{ ...m, mimeType: f.mime, data: await blobToBase64(data) }] };
    if (!caps.vision) return unseen(m, `[${m.name} (${size}) is a PDF; this model takes neither PDFs nor images.]`);
    const pages = await pdfPageImages(data, m.pages, MAX_PDF_PAGES, MAX_IMAGE_SIDE);
    const media = await Promise.all(pages.images.map(async (img, i) => ({ type: 'media' as const, fileId: m.fileId, name: `${m.name}, page ${pages.shown[i]}`, mimeType: img.type, data: await blobToBase64(img) })));
    const more = pages.shown.length < pages.total ? ` Other pages can be shown with read_file and pages (at most ${MAX_PDF_PAGES} at a time).` : '';
    return { media, text: `[${m.name}: pages ${pages.shown.join(', ')} of ${pages.total}, as images.${more}]` };
  }
  return unseen(m, `[${m.name} (${size}) is not text, so it was not sent.]`);
}

registerMediaResolver(async (m, caps) => {
  const key = `${m.fileId}:${m.version ?? (await getFile(m.fileId))?.current.at}:${m.pages ?? ''}:${caps.vision}:${caps.pdf}`;
  return sent(key, () => resolve(m, caps)).catch((e: unknown) => ({ media: [], text: m.text ?? `[${m.name} could not be sent: ${messageOf(e)}]` }));
});
