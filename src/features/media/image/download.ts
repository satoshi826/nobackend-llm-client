// A downloaded image made here carries how it was made (lib/media/metadata.ts), unless the user turned that off in
// Settings → 画像. Only the copy changes; the stored image stays as it is.
import type { FileEntry } from '../../../lib/db/catalog';
import * as repo from '../../../lib/db/repo';
import { parametersText, withParameters } from '../../../lib/media/metadata';
import { messages } from '../../../state/conversations';
import { sentPrompt } from './presets';
import { imageProviderOf } from './providers/types';
import { imageSettings } from './state';

/** The copy of an image an image answer made, with its prompt and settings written in (any other file: as it is) */
export async function withImageParameters(f: FileEntry, blob: Blob): Promise<Blob> {
  if (f.kind !== 'image' || !f.messageId || !imageSettings.value.value.downloadParameters) return blob;
  const m = messages.value.find((x) => x.id === f.messageId) ?? (await repo.getMessage(f.messageId));
  const r = m?.image;
  // Upscales and removed backgrounds have no prompt to tell
  if (!m || !r?.params.prompt) return blob;
  const p = r.params;
  const part = m.parts.find((x) => x.type === 'file' && x.fileId === f.id);
  const text = parametersText({
    prompt: sentPrompt(p),
    negativePrompt: p.negativePrompt,
    seed: r.seed ?? p.seed,
    width: part?.type === 'file' ? part.width : undefined,
    height: part?.type === 'file' ? part.height : undefined,
    model: p.model,
    provider: imageProviderOf(p.providerId)?.label ?? p.providerId
  });
  const out = withParameters(new Uint8Array(await blob.arrayBuffer()), text);
  return out ? new Blob([out], { type: blob.type }) : blob;
}
