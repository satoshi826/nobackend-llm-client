import 'fake-indexeddb/auto';
import { afterEach, assert, describe, expect, it } from 'vitest';
import { db } from './schema';
import { readContent, writeContents } from './contents';

const blobOf = async (id: string, mime = '') => {
  const content = await readContent(id, 'current', mime);
  assert(content instanceof Blob);
  return content;
};

afterEach(async () => {
  await db().fileData.clear();
});

describe('file contents in storage', () => {
  it('keeps bytes in the one row of the content, reads them back typed, and a text as it is', async () => {
    await writeContents('f', { current: new Blob(['bytes of f']) });
    expect(await db().fileData.count()).toBe(1);
    expect(await (await blobOf('f')).text()).toBe('bytes of f');
    expect((await blobOf('f', 'video/webm')).type).toBe('video/webm');
    // Written again: the content before is gone
    await writeContents('f', { current: new Blob(['x']) });
    expect(await (await blobOf('f')).text()).toBe('x');
    await writeContents('t', { current: 'text' });
    expect(await readContent('t', 'current', 'text/plain')).toBe('text');
    expect(await db().fileData.count()).toBe(2);
  });
});
