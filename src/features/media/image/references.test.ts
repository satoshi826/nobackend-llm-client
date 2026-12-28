// Image mode's reference images: what is attached, and the role and trouble a model gives them
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { addReferences, modeReferences, modeReferencesFor, removeReferences } from './references';
import { imageSavePath, plannedSavePath, toolReferenceIds } from './tool-run';
import { imageModelNote, makeImageTool } from './tool';
import { makeFolder, storeBytes } from '../../../lib/db/files';
import { conversations } from '../../../state/conversations';
import { provideSkillFolders } from '../../files/logic';
import type { Conversation, MessageRecord } from '../../../lib/db/schema';
import { mapImageModel } from './providers/venice';
import lists from './fixtures/model-lists.json';
import { TranslatedError } from '../../../lib/i18n';
import { containing, matching } from '../../../test-fakes';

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

/** A string containing s, or matching re, as an expectation's field (vitest types its matchers as any) */

describe('reference images a chat model names for generate_image', () => {
  const chat: Conversation = { id: 'c1', title: '', createdAt: 0, updatedAt: 0, currentLeafId: null, providerId: '', modelId: '', pinned: 0, tags: [] };
  /** The chat working in folder `dir` ('' none) */
  const workingIn = async (dir: string): Promise<Conversation> => (dir ? { ...chat, workDirId: await makeFolder(dir) } : chat);
  const image = (id: string, path: string, conversationId?: string) => {
    const [folder, name] = path.includes('/') ? [path.slice(0, path.lastIndexOf('/') + 1), path.slice(path.lastIndexOf('/') + 1)] : [undefined, path];
    return storeBytes({ id, mime: 'image/png', origin: { kind: conversationId ? 'made' : 'upload' }, name, folder, conversationId }, new Blob(['png'], { type: 'image/png' }), false);
  };
  it('are images this conversation may use, by path: in its working folder, attached, or made in it (/attachments/)', async () => {
    const conv = await workingIn('trip/');
    conversations.value = [conv];
    await image('in-dir', 'trip/map.png');
    await image('attached', 'photo.png');
    await image('made', 'made.png', 'c1');
    await image('other', 'other.png', 'c2');
    const history: MessageRecord[] = [
      { id: 'u', conversationId: 'c1', parentId: null, role: 'user', parts: [], createdAt: 1, status: 'done', attachments: [{ fileId: 'attached', name: 'photo.png', mime: 'image/png', bytes: 3 }] },
      { id: 'a', conversationId: 'c1', parentId: 'u', role: 'assistant', parts: [{ type: 'file', fileId: 'made', name: 'made.png', mimeType: 'image/png' }], createdAt: 2, status: 'done' }
    ];
    expect(await toolReferenceIds(conv, history, ['map.png', '/user/trip/map.png', '/attachments/photo.png', '/attachments/made.png'])).toEqual(['in-dir', 'in-dir', 'attached', 'made']);
    // An id is no path; another chat's image, or one never attached here, is not among them
    await expect(toolReferenceIds(conv, history, ['in-dir'])).rejects.toMatchObject({ english: containing('There is no file "in-dir" in the working folder') });
    await expect(toolReferenceIds(conv, history, ['/attachments/other.png'])).rejects.toMatchObject({ english: containing('There is no "/attachments/other.png"') });
    await expect(toolReferenceIds(conv, [], ['/attachments/photo.png'])).rejects.toMatchObject({ english: containing('no files outside its working folder') });
    // A path out of reach, as file tools refuse it
    await expect(toolReferenceIds(conv, history, ['/user/other/map.png'])).rejects.toMatchObject({ english: containing('only /user/trip/') });
    await expect(toolReferenceIds(conv, history, ['/skills/brand/logo.png'])).rejects.toMatchObject({ english: containing('There is no skill "brand"') });
    // A chat with no working folder (it may have been made since the tools were given): /attachments/ only
    conversations.value = [chat];
    await expect(toolReferenceIds(conv, history, ['map.png'])).rejects.toThrow(/作業フォルダがありません/);
    expect(await toolReferenceIds(chat, history, ['/attachments/photo.png'])).toEqual(['attached']);
  });
  it('are saved at a path in the working folder as file tools take it (one under /user/ makes the folder), never where a write asks', async () => {
    provideSkillFolders({ list: () => [{ name: 'brand', builtin: false, modelInvocable: true, updatedAt: 1 }], files: () => [], read: async () => undefined, write: async () => {}, remove: async () => {}, move: async () => {} });
    const at = async (dir: string, raw: string) => {
      conversations.value = [await workingIn(dir)];
      return imageSavePath(chat, [], raw);
    };
    expect(await at('game/', 'assets//hero')).toEqual({ path: 'assets/hero.png' });
    expect(await at('game/', '/user/game/assets/hero.webp')).toEqual({ path: 'assets/hero.webp' });
    expect(await at('', '/user/game/assets/hero.png')).toEqual({ path: 'assets/hero.png', makes: 'game/' });
    await expect(at('', 'assets/hero.png')).rejects.toThrow(/作業フォルダがありません/);
    await expect(at('game/', '/user/other/hero.png')).rejects.toThrow(TranslatedError);
    await expect(at('game/', '../hero.png')).rejects.toThrow(TranslatedError);
    // Its card can't show the change a skill's file would go through: saved in the working folder, then copied there
    for (const dir of ['game/', '']) await expect(at(dir, '/skills/brand/hero.png')).rejects.toMatchObject({ english: containing('save it at another path in the working folder, then `cp` it there') });
  });
  it('are said to go, before they are made, where they will be saved', async () => {
    const at = async (dir: string, asked?: string) => {
      conversations.value = [await workingIn(dir)];
      return plannedSavePath(chat, asked);
    };
    expect(await at('game/', 'assets/hero.png')).toBe('/user/game/assets/hero.png');
    expect(await at('game/')).toBe('/user/game/');
    expect(await at('', '/user/page/hero.png')).toBe('/user/page/hero.png');
    expect(await at('')).toBeUndefined();
    await expect(at('', 'assets/hero.png')).rejects.toThrow(/作業フォルダがありません/);
  });
  it('are refused for an image model that takes none or fewer, and cleaned', () => {
    const run = async () => ({ fileIds: [], sizes: {}, paths: [], inWorkDir: false, model: 'm', blurred: false });
    const textOnly = makeImageTool(run, () => ({ name: 'Flux', promptStyle: 'natural' }));
    // Refused with what the user can do; the note on the image model says it takes none
    expect(() => textOnly.prepare({ prompt: 'a cat', reference_images: ['/attachments/cat.png'] })).toThrow(
      expect.objectContaining({ english: matching(/^The model Flux takes no reference images\..*list_models \(kind image, capability image_references\)/) })
    );
    expect(imageModelNote({ name: 'Flux', promptStyle: 'natural' })).toContain('It takes no reference images.');
    const takes = makeImageTool(run, () => ({ name: 'Flux', promptStyle: 'natural', references: { max: 3, role: 'content' } }));
    expect(imageModelNote({ name: 'Flux', promptStyle: 'natural', references: { max: 3, role: 'content' } })).toContain('It takes up to 3 reference images to make the image from.');
    expect(() => takes.prepare({ prompt: 'a cat', reference_images: ['a', 'b', 'c', 'd'] })).toThrow(expect.objectContaining({ english: 'The model Flux takes at most 3 reference images. Call again with fewer reference_images.' }));
    expect(() => takes.prepare({ prompt: 'a cat', reference_images: ['a', 4] })).toThrow(expect.objectContaining({ english: 'Parameter "reference_images[1]" must be a string.' }));
    const input = takes.prepare({ prompt: 'a cat', reference_images: [' a ', 'a', '', 'b'] });
    expect(input).toMatchObject({ reference_images: ['a', 'b'] });
  });
});
