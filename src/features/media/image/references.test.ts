// Image mode's reference images: what is attached, and the role and trouble a model gives them
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { addReferences, imageSavePath, modeReferences, modeReferencesFor, removeReferences, toolReferenceIds } from './state';
import { makeImageTool } from './tool';
import { storeBytes } from '../../../lib/db/files';
import { conversations } from '../../../state/conversations';
import type { Conversation, MessageRecord } from '../../../lib/db/schema';
import { mapImageModel } from './providers/venice';
import lists from './fixtures/model-lists.json';
import { TranslatedError } from '../../../lib/i18n';

const edit = mapImageModel(lists.veniceInpaint[3])!;
const style = mapImageModel(lists.veniceImage[0])!;
const plain = mapImageModel({ id: 'flux', type: 'image', model_spec: {} })!;
const ids = () => modeReferences.value.map((r) => r.fileId);

describe("image mode's reference images", () => {
  beforeEach(() => (modeReferences.value = []));
  it('are added once each, in order, at most 16, and taken off by id', () => {
    addReferences([{ fileId: 'a' }, { fileId: 'b' }, { fileId: 'a' }]);
    addReferences([{ fileId: 'b' }, { fileId: 'c' }]);
    expect(ids()).toEqual(['a', 'b', 'c']);
    addReferences(Array.from({ length: 20 }, (_, i) => ({ fileId: `x${i}` })));
    expect(ids()).toHaveLength(16);
    removeReferences(['a', 'x0']);
    expect(ids().slice(0, 3)).toEqual(['b', 'c', 'x1']);
  });
  it('take the role the model uses them in, and say why a model cannot use them', () => {
    addReferences([{ fileId: 'a' }, { fileId: 'b' }]);
    expect(modeReferencesFor(style).references).toEqual([
      { fileId: 'a', role: 'style' },
      { fileId: 'b', role: 'style' }
    ]);
    expect(modeReferencesFor(style).trouble).toBeUndefined();
    expect(modeReferencesFor(edit).trouble?.message).toBe('このモデルは参照画像を 1 枚まで使えます。');
    expect(modeReferencesFor(plain).trouble?.message).toBe('このモデルは参照画像を使えません。');
    removeReferences(['a', 'b']);
    expect(modeReferencesFor(edit).trouble?.message).toBe('このモデルには参照画像が要ります。');
    expect(modeReferencesFor(plain)).toEqual({ references: [], trouble: undefined });
  });
});

describe('reference images a chat model names for generate_image', () => {
  const conv = { id: 'c1', title: '', createdAt: 0, updatedAt: 0, currentLeafId: null, providerId: '', modelId: '', workDir: 'trip/' } as Conversation;
  const image = (id: string, path: string, conversationId?: string) => {
    const [folder, name] = path.includes('/') ? [path.slice(0, path.lastIndexOf('/') + 1), path.slice(path.lastIndexOf('/') + 1)] : [undefined, path];
    return storeBytes({ id, mime: 'image/png', origin: { kind: conversationId ? 'made' : 'upload' }, name, folder, conversationId }, new Blob(['png'], { type: 'image/png' }), false);
  };
  it('are images this conversation may use: in its working folder (by path or id), attached, or made in it', async () => {
    conversations.value = [conv];
    await image('in-dir', 'trip/map.png');
    await image('attached', 'photo.png');
    await image('made', 'made.png', 'c1');
    await image('other', 'other.png', 'c2');
    const history = [{ id: 'u', conversationId: 'c1', role: 'user', parts: [], createdAt: 1, attachments: [{ fileId: 'attached', name: 'photo.png', mime: 'image/png', bytes: 3 }] }] as unknown as MessageRecord[];
    expect(await toolReferenceIds(conv, history, ['map.png', '/user/trip/map.png', 'in-dir', 'attached', 'made'])).toEqual(['in-dir', 'in-dir', 'in-dir', 'attached', 'made']);
    // Another chat's image, or one never attached here: refused by the name given
    await expect(toolReferenceIds(conv, history, ['other'])).rejects.toThrow('参照画像「other」');
    await expect(toolReferenceIds(conv, [], ['attached'])).rejects.toThrow('参照画像「attached」');
    // A path out of reach, as file tools refuse it; a skill's image, with the way to send it
    await expect(toolReferenceIds(conv, history, ['/user/other/map.png'])).rejects.toMatchObject({ english: expect.stringContaining('only /user/trip/') });
    await expect(toolReferenceIds(conv, history, ['/skills/brand/logo.png'])).rejects.toMatchObject({ english: expect.stringContaining('move_file and copy: true') });
    // A chat with no working folder (it may have been made since the tools were given): by id only
    conversations.value = [{ ...conv, workDir: undefined }];
    await expect(toolReferenceIds(conv, history, ['map.png'])).rejects.toThrow('参照画像「map.png」');
    expect(await toolReferenceIds({ ...conv, workDir: undefined }, history, ['attached'])).toEqual(['attached']);
  });
  it('are saved at a path in the working folder as file tools take it, or nowhere in particular before there is one', () => {
    expect(imageSavePath('assets//hero', 'game/')).toBe('assets/hero.png');
    expect(imageSavePath('/user/game/assets/hero.webp', 'game/')).toBe('assets/hero.webp');
    expect(imageSavePath('/user/game/assets/hero.png', '')).toBeUndefined();
    expect(() => imageSavePath('/user/other/hero.png', 'game/')).toThrow(TranslatedError);
    expect(() => imageSavePath('../hero.png', 'game/')).toThrow(TranslatedError);
    // Not in a skill, folder or none: saved in the working folder, then copied there
    for (const dir of ['game/', '']) expect(() => imageSavePath('/skills/brand/hero.png', dir)).toThrow(expect.objectContaining({ english: expect.stringContaining('copy it into the skill') }));
  });
  it('are offered only for an image model that takes them, and cleaned', () => {
    const run = async () => ({ fileIds: [], sizes: {}, paths: [], inWorkDir: false, model: 'm', blurred: false });
    const params = (tool: ReturnType<typeof makeImageTool>) => (tool.parameters as { properties: Record<string, { maxItems?: number }> }).properties;
    expect(params(makeImageTool(run, { promptStyle: 'natural' }))).not.toHaveProperty('reference_images');
    expect(params(makeImageTool(run, { promptStyle: 'natural', references: { max: 3, role: 'content' } })).reference_images.maxItems).toBe(3);
    const input = makeImageTool(run).prepare!({ prompt: 'a cat', reference_images: [' a ', 'a', '', 4, 'b'] });
    expect(input).toMatchObject({ reference_images: ['a', 'b'] });
  });
});
