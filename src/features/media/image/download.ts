// A downloaded image made here carries how it was made (lib/media/metadata.ts), unless the user turned that off in
// Settings → 画像. Only the copy changes; the stored image stays as it is.
import type { FileEntry } from '../../../lib/db/catalog';
import type { MessageRecord } from '../../../lib/db/schema';
import * as repo from '../../../lib/db/repo';
import { parametersText, withParameters, type ImageParameters } from '../../../lib/media/metadata';
import { messages } from '../../../state/conversations';
import { sentPrompt } from './presets';
import { imageProviderOf } from './providers/types';
import { imageSettings } from './settings';
import { GENERATE_IMAGE, type ImageToolDetails } from './tool';

/** How an image answer made the image (upscales and removed backgrounds have no prompt to tell) */
function fromAnswer(m: MessageRecord, fileId: string): ImageParameters | undefined {
  const r = m.image;
  if (!r?.params.prompt) return undefined;
  const p = r.params;
  const part = m.parts.find((x) => x.type === 'file' && x.fileId === fileId);
  return {
    prompt: sentPrompt(p),
    negativePrompt: p.negativePrompt,
    steps: p.extra?.steps,
    guidance: p.extra?.guidance,
    seed: r.seed ?? p.seed,
    width: part?.type === 'file' ? part.width : undefined,
    height: part?.type === 'file' ? part.height : undefined,
    model: p.model,
    provider: imageProviderOf(p.providerId)?.label ?? p.providerId
  };
}

/** How a generate_image call made the image, as its card keeps it (no seed: the card does not keep one) */
function fromTool(m: MessageRecord, fileId: string): ImageParameters | undefined {
  for (const part of m.parts) {
    if (part.type !== 'tool' || part.name !== GENERATE_IMAGE) continue;
    const d = (part.uiDetails ?? {}) as ImageToolDetails;
    if (!d.fileIds?.includes(fileId) || !d.request?.prompt) continue;
    const { prompt, negativePrompt, extra, provider } = d.request;
    return { prompt, negativePrompt, steps: extra?.steps, guidance: extra?.guidance, ...d.sizes?.[fileId], model: d.model ?? '', provider };
  }
  return undefined;
}

/** The copy of an image an image answer or generate_image made, with its prompt and settings written in (any other file: as it is) */
export async function withImageParameters(f: FileEntry, blob: Blob): Promise<Blob> {
  if (f.kind !== 'image' || !f.messageId || !imageSettings.value.value.downloadParameters) return blob;
  const m = messages.value.find((x) => x.id === f.messageId) ?? (await repo.getMessage(f.messageId));
  const made = m && (fromAnswer(m, f.id) ?? fromTool(m, f.id));
  if (!made) return blob;
  const out = withParameters(new Uint8Array(await blob.arrayBuffer()), parametersText(made));
  return out ? new Blob([out], { type: blob.type }) : blob;
}
