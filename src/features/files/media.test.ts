import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { resolveMedia } from '../../lib/chat/request';
import { createFile, newFile } from '../../lib/db/files';
import { keptUpTo } from './media';

/** What is sent for a file: one image of `chars` characters of base64 */
const image = (chars: number) => vi.fn(async () => ({ media: [{ type: 'media' as const, fileId: 'f', name: 'f.png', mimeType: 'image/png', data: 'x'.repeat(chars) }] }));

describe('what is sent for files, kept while the app is open', () => {
  it('is made once per key, and kept up to its characters in all, the least recently sent going first', async () => {
    const sent = keptUpTo(13);
    const a = image(6);
    const b = image(6);
    const c = image(6);
    await sent('a', a);
    await sent('b', b);
    // a again: kept, and now the most recently sent, so c's room is made by dropping b
    await sent('a', a);
    await sent('c', c);
    await sent('a', a);
    expect(a).toHaveBeenCalledTimes(1);
    await sent('b', b);
    expect(b).toHaveBeenCalledTimes(2);
  });

  it('keeps one too large for the limit until the next, and no failure', async () => {
    const sent = keptUpTo(4);
    const big = image(10);
    await sent('big', big);
    await sent('big', big);
    expect(big).toHaveBeenCalledTimes(1);
    await sent('small', image(1));
    await sent('big', big);
    expect(big).toHaveBeenCalledTimes(2);
    const failing = vi.fn(async () => Promise.reject(new Error('no')));
    await expect(sent('x', failing)).rejects.toThrow('no');
    await expect(sent('x', failing)).rejects.toThrow('no');
    expect(failing).toHaveBeenCalledTimes(2);
  });
});

describe('a file shown earlier that can no longer be sent', () => {
  const said = async (fileId: string) => {
    const [m] = await resolveMedia([{ id: 'm', role: 'user', parts: [{ type: 'media', fileId, name: 'back.png', mimeType: 'image/png', version: 1 }] }], { vision: true, pdf: true });
    return m?.parts;
  };

  it('is said to have been deleted, or changed, after the message it stands in: not that it was never stored', async () => {
    expect(await said('gone')).toEqual([{ type: 'text', text: '[back.png was deleted after this, so it is no longer sent here.]' }]);
    const f = await createFile(newFile({ id: 'changed', path: 'back.txt', origin: { kind: 'upload' }, text: 'x', by: 'user', conversationId: 'c' }), 'x');
    expect(await said(f.id)).toEqual([{ type: 'text', text: '[back.png was changed after this, and the version from then is no longer kept, so it is no longer sent here.]' }]);
  });
});
