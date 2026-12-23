// Bytes read stay what they were though their record is written again or removed, also where a Blob read from
// IndexedDB is its record's file and not its bytes, as in WebKit: here every row read holds a Blob that says so
import 'fake-indexeddb/auto';
import { assert, beforeAll, beforeEach, expect, it } from 'vitest';
import { db } from './schema';
import { resetCatalog } from './catalog';
import { createBytes, deleteFiles, getFile, readBytes, readStored, readVersion, setContent } from './files';
import { isRecord } from '../parse';
import { listSkillFiles, putSkill, readSkillFileData } from './skills';

/** How often each row was written or removed, by its id */
const writes = new Map<string, number>();

/** A Blob read from a row: its bytes are there until the row is written again */
class RowBlob extends Blob {
  private readonly id: string;
  private readonly as: number;
  constructor(id: string, data: Blob) {
    super([data], { type: data.type });
    this.id = id;
    this.as = writes.get(id) ?? 0;
  }
  override async arrayBuffer() {
    if (writes.get(this.id) !== this.as) throw new DOMException('The object can not be found here.', 'NotFoundError');
    return super.arrayBuffer();
  }
  override text = async () => new TextDecoder().decode(await this.arrayBuffer());
}

const reading = (row: unknown) => (isRecord(row) && typeof row.id === 'string' && row.data instanceof Blob ? { ...row, data: new RowBlob(row.id, row.data) } : row);
const wrote = (id: unknown) => {
  writes.set(String(id), (writes.get(String(id)) ?? 0) + 1);
};

beforeAll(() => {
  for (const t of [db().fileData, db().versionData, db().skillFiles]) {
    t.hook('reading', reading);
    t.hook('creating', wrote);
    t.hook('updating', (_, id) => wrote(id));
    t.hook('deleting', wrote);
  }
});
beforeEach(async () => {
  await Promise.all(db().tables.map((t) => t.clear()));
  resetCatalog();
});

const scene = (text: string) => new Blob([text], { type: 'application/octet-stream' });

it("keeps a file's bytes as they were read when the file changes, and when it is deleted", async () => {
  await createBytes({ id: 'b', path: 'all/scene.bin', mime: 'application/octet-stream', origin: { kind: 'made' }, by: 'user' }, scene('one'));
  const [bytes, stored, version] = [await readBytes('b'), await readStored('b'), await readVersion('b', (await getFile('b'))!.current.at)];
  await setContent('b', scene('two'), 'application/octet-stream', 'user', true);
  assert(bytes && stored instanceof Blob && version instanceof Blob);
  expect(await Promise.all([bytes.text(), stored.text(), version.text()])).toEqual(['one', 'one', 'one']);
  const now = await readBytes('b');
  await deleteFiles(['b']);
  await db().fileData.clear();
  expect(await now?.text()).toBe('two');
});

it("keeps a skill file's bytes as they were read when the file is moved", async () => {
  const skill = { id: 's', name: 'forms', description: '', body: '', modelInvocable: true, createdAt: 1, updatedAt: 1 };
  await putSkill(skill, [{ path: 'a.bin', mime: 'application/octet-stream', data: scene('one') }]);
  const [f] = await listSkillFiles('s');
  assert(f);
  const read = await readSkillFileData(f.id);
  await putSkill(skill, [{ id: f.id, path: 'b.bin' }]);
  expect(await read?.text()).toBe('one');
});
