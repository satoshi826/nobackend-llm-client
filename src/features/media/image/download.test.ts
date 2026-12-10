import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import type { FileEntry } from '../../../lib/db/catalog';
import { db, type MessageRecord } from '../../../lib/db/schema';
import type { ImageResult } from '../records';
import * as repo from '../../../lib/db/repo';
import { withImageParameters } from './download';
import { imageSettings } from './settings';
import { fake } from '../../../test-fakes';

// A 3×2 PNG with no text chunks
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACAQMAAACnuvRZAAAAA1BMVEUzZpk7I4HSAAAADElEQVQI12NgYGAAAAAEAAEnNCcKAAAAAElFTkSuQmCC', 'base64');

const file = (o: Partial<FileEntry> = {}) => fake<FileEntry>({ id: 'f1', kind: 'image', path: 'a.png', mime: 'image/png', conversationId: 'c1', messageId: 'm1', ...o });

async function answer(image: Partial<ImageResult['params']>, result: Partial<ImageResult> = {}) {
  const m: MessageRecord = {
    id: 'm1',
    conversationId: 'c1',
    parentId: null,
    role: 'assistant',
    parts: [{ type: 'file', fileId: 'f1', name: 'a.png', mimeType: 'image/png', width: 3, height: 2 }],
    createdAt: 1,
    status: 'done',
    image: { params: { op: 'generate', providerId: 'venice', model: 'flux-dev', prompt: 'a lighthouse', variants: 1, safeMode: true, format: 'png', ...image }, ...result }
  };
  await repo.putMessage(m);
}

/** The text of the PNG's "parameters" chunk (tEXt or iTXt), if any */
async function parameters(blob: Blob): Promise<string | undefined> {
  const b = new Uint8Array(await blob.arrayBuffer());
  const v = new DataView(b.buffer);
  for (let at = 8; at < b.length; at += 12 + v.getUint32(at)) {
    const type = String.fromCharCode(...b.subarray(at + 4, at + 8));
    const data = b.subarray(at + 8, at + 8 + v.getUint32(at));
    if (type === 'tEXt') return new TextDecoder('latin1').decode(data).replace(/^parameters\0/, '');
    if (type === 'iTXt') return new TextDecoder().decode(data.subarray(15));
  }
  return undefined;
}

const png = () => new Blob([PNG], { type: 'image/png' });

afterEach(async () => {
  await db().messages.clear();
  await imageSettings.save({ downloadParameters: true });
});

describe('downloaded images', () => {
  it('carry the prompt as sent (with its quality tags), the negative prompt, the seed used, the size, model and provider', async () => {
    await answer({ qualityTags: { text: 'masterpiece', at: 'start' }, negativePrompt: 'blurry' }, { seed: 42 });
    const out = await withImageParameters(file(), png());
    expect(out.type).toBe('image/png');
    expect(await parameters(out)).toBe('masterpiece, a lighthouse\nNegative prompt: blurry\nSeed: 42, Size: 3x2, Model: flux-dev, Provider: Venice');
  });
  it('carry the steps and CFG scale the request set', async () => {
    await answer({ extra: { steps: 30, guidance: 4.5, quality: 'high' } }, { seed: 42 });
    expect(await parameters(await withImageParameters(file(), png()))).toBe('a lighthouse\nSteps: 30, CFG scale: 4.5, Seed: 42, Size: 3x2, Model: flux-dev, Provider: Venice');
  });
  it('made by generate_image carry what its card kept: the prompt as sent, the negative prompt, steps and CFG scale, size, model and provider (no seed)', async () => {
    const request = { provider: 'Venice', prompt: 'masterpiece, a lighthouse', negativePrompt: 'blurry', extra: { steps: 30, guidance: 4.5 } };
    await repo.putMessage({
      id: 'm1',
      conversationId: 'c1',
      parentId: null,
      role: 'assistant',
      parts: [
        { type: 'tool', toolCallId: 't0', name: 'generate_image', argsText: '{}', state: 'output-available', uiDetails: { fileIds: ['other'], model: 'Other', request: { provider: 'Venice', prompt: 'not this one' } } },
        { type: 'tool', toolCallId: 't1', name: 'generate_image', argsText: '{}', state: 'output-available', uiDetails: { fileIds: ['f1'], sizes: { f1: { width: 3, height: 2 } }, model: 'Flux Dev', request } }
      ],
      createdAt: 1,
      status: 'done'
    });
    expect(await parameters(await withImageParameters(file(), png()))).toBe('masterpiece, a lighthouse\nNegative prompt: blurry\nSteps: 30, CFG scale: 4.5, Size: 3x2, Model: Flux Dev, Provider: Venice');
  });
  it('are left as they are with the setting off', async () => {
    await answer({});
    await imageSettings.save({ downloadParameters: false });
    const blob = png();
    expect(await withImageParameters(file(), blob)).toBe(blob);
  });
  it('are left as they are when not made by an image answer with a prompt (upscaled, brought in)', async () => {
    await answer({ op: 'upscale', prompt: '' });
    const blob = png();
    expect(await withImageParameters(file(), blob)).toBe(blob);
    expect(await withImageParameters(file({ messageId: undefined, conversationId: undefined }), blob)).toBe(blob);
    expect(await withImageParameters(file({ messageId: 'other' }), blob)).toBe(blob);
  });
});
