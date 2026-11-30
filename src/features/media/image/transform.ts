// What chat models see for image answers: a short note instead of the image data (for the model only: English, like
// the tool descriptions)
import type { MessageRecord } from '../../../lib/db/schema';
import type { Part } from '../../../lib/providers/types';
import { modelPathOf } from '../../files';

/** history: the conversation, whose files the images are, named by the paths file tools reach them by */
export function imageNote(m: MessageRecord, parts: Part[], history: readonly MessageRecord[]): Part[] {
  if (m.role !== 'assistant') return parts;
  if (!m.image) {
    // Images a chat model put in its reply: a note after the text (video answers have their own note)
    const n = m.parts.filter((p) => p.type === 'file' && p.mimeType.startsWith('image/')).length;
    return n ? [...parts, { type: 'text', text: `\n[Included ${n === 1 ? 'an image' : `${n} images`} in this reply]` }] : parts;
  }
  if (m.status !== 'done') return [];
  const paths = m.parts.flatMap((p) => (p.type === 'file' ? [modelPathOf(m.conversationId, history, p.fileId) ?? p.name] : []));
  const n = paths.length;
  const p = m.image.params;
  const prompt = p.prompt.slice(0, 200);
  if (n === 0 && p.op === 'generate') return [{ type: 'text', text: `[The generated image was deleted: ${prompt}]` }];
  const done =
    p.op === 'generate' ? `Generated ${n === 1 ? 'an image' : `${n} images`}` : p.op === 'upscale' ? 'Upscaled the image' : 'Removed the image background';
  // Their paths: tools reach the images by them (generate_image's reference_images, move_file)
  return [{ type: 'text', text: `[${done} (${paths.join(', ')}): ${prompt}]` }];
}
