// Image mode's reference images: what is attached, and the role and trouble a model gives them
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { addReferences, modeReferences, modeReferencesFor, removeReferences } from './state';
import { mapImageModel } from './providers/venice';
import lists from './fixtures/model-lists.json';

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
