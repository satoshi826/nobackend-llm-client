// Files a model is shown as themselves (lib/chat/request.ts MediaPart): an image to a model that sees, a PDF as a
// document to a provider that reads PDFs, else as images of its pages to a model that sees, else as its text. What is
// sent is made once per file version and kept while the app is open.
import type { MediaPart } from '../../lib/providers/types';
import { registerMediaResolver, type MediaCaps } from '../../lib/chat/request';
import { blobToBase64 } from '../../lib/base64';
import { getFile, readBytes } from '../../lib/db/files';
import { formatBytes } from '../../lib/i18n';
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
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    return await canvas.convertToBlob({ type: 'image/webp', quality: 0.85 });
  } finally {
    bmp.close();
  }
}

type Resolved = { media: MediaPart[]; text?: string };
const made = new Map<string, Promise<Resolved>>();

/** What goes in place of a file a model cannot take */
const unseen = (m: MediaPart, why: string): Resolved => ({ media: [], text: m.text ?? why });

async function resolve(m: MediaPart & { fileId: string }, caps: MediaCaps): Promise<Resolved> {
  const f = await getFile(m.fileId);
  const data = f && (await readBytes(f.id));
  if (!f || !data) return { media: [], text: `[${m.name} is no longer stored, so it was not sent.]` };
  const size = `${f.mime}, ${formatBytes(f.bytes)}`;
  if (f.kind === 'image') {
    if (!caps.vision) return unseen(m, `[${m.name} (${size}) is an image, and this model cannot see images, so it was not sent.]`);
    const out = await sendable(data);
    // Its id after it: tools reach it by that (generate_image's reference_images, move_file)
    return { media: [{ ...m, mimeType: out.type, data: await blobToBase64(out) }], text: `[${m.name} (id: ${f.id})]` };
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
  const key = `${m.fileId}:${(await getFile(m.fileId))?.updatedAt}:${m.pages ?? ''}:${caps.vision}:${caps.pdf}`;
  let r = made.get(key);
  if (!r) {
    r = resolve(m, caps);
    made.set(key, r);
    // A failure is not kept; the file's own text (or a note) goes in its place
    r.catch(() => made.delete(key));
  }
  return r.catch((e: Error) => ({ media: [], text: m.text ?? `[${m.name} could not be sent: ${e.message}]` }));
});
