import 'fake-indexeddb/auto';
import { beforeEach, expect, it, vi } from 'vitest';
import * as fdb from '../../../lib/db/files';
import { catalogFile } from '../../../lib/db/catalog';
import { TranslatedError } from '../../../lib/i18n';
import type { BlendModel } from '../../../lib/sandbox/blend-view.on-use';
import { placed, shownBlend } from './blend.on-use';

// The reading itself is the sandbox's: here what it is given, and what is kept of what it gives
const made = vi.hoisted((): { names: string[]; answer?: BlendModel | undefined; calls: (string | undefined)[][] } => ({ names: ['../tex/wood.png'], calls: [] }));
vi.mock('../../../lib/sandbox/blend-view.on-use', async (original) => ({
  ...(await original<typeof import('../../../lib/sandbox/blend-view.on-use')>()),
  blendModel: async (_file: Blob, beside: (path: string) => Promise<Blob | undefined>): Promise<BlendModel> => {
    made.calls.push(await Promise.all(made.names.map(async (n) => (await beside(n))?.text())));
    return made.answer ?? { glb: new Blob(['glTF']), lost: [] };
  }
}));

const store = (id: string, folder: string, name: string, text: string) => fdb.storeBytes({ id, mime: 'application/octet-stream', origin: { kind: 'made' }, folder, name }, new Blob([text]), false);
beforeEach(() => {
  made.answer = undefined;
  made.calls = [];
});

it('is made once for a version of the file and of what lies beside it, and again when either changes', async () => {
  const f = await store('b1', 'house/scene/', 'a.blend', 'BLENDER');
  const wood = await store('w1', 'house/tex/', 'wood.png', 'oak');
  await Promise.all([shownBlend(f), shownBlend(f)]);
  await shownBlend(f);
  expect(made.calls).toEqual([['oak']]);
  await fdb.setContent(wood.id, new Blob(['ash']), 'application/octet-stream', 'user');
  await shownBlend(f);
  expect(made.calls).toEqual([['oak'], ['ash']]);
  await fdb.setContent(f.id, new Blob(['BLENDER 2']), 'application/octet-stream', 'user');
  await shownBlend(catalogFile(f.id) ?? f);
  expect(made.calls).toHaveLength(3);
});

it('reads nothing outside the folder it is kept to', async () => {
  const f = await store('b2', 'work/', 'a.blend', 'BLENDER');
  await store('w2', 'tex/', 'wood.png', 'secret');
  await shownBlend(f, 'work/');
  expect(made.calls).toEqual([[undefined]]);
  expect([placed('a/b/', '../../c.png'), placed('a/', '../../c.png'), placed('', './c//d.png')]).toEqual(['c.png', undefined, 'c/d.png']);
});

it('says why there is none: to the user what to do, to a model what is wrong', async () => {
  const f = await store('b3', '', 'old.blend', 'BLENDER');
  made.answer = { why: 'old', version: '4.5' };
  const e = await shownBlend(f).catch((x: unknown) => x);
  if (!(e instanceof TranslatedError)) throw e;
  expect(e.message).toContain('4.5');
  expect(e.english).toMatch(/^Blender 4\.5 saved this \.blend/);
});
