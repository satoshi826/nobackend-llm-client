import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, type Skill } from './schema';
import * as repo from './repo';
import { listSkillFiles, listSkills, putSkill, readSkillFileData } from './skills';
import { markerOf, MIRROR_LIMIT, mirrorSummary, openedAnew, restoreMirror, storedCounts, writeMarker, writeMirror, readStored } from './mirror';

/** localStorage as a browser has it (Node has none) */
function fakeStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear()
  };
}

const ALL = ['settings', 'skills'] as const;
/** A setting's value as it is stored */
const asStored = (v: unknown) => v;
const skill = (id: string, name = id, body = 'Use reference/a.md.'): Skill => ({ id, name, description: 'Plans trips.', body, modelInvocable: true, createdAt: 1, updatedAt: 1 });
const file = (path: string, data: string | Uint8Array<ArrayBuffer>, mime = 'text/markdown') => ({ path, mime, data: new Blob([data], { type: mime }) });
/** Everything the copy keeps, as one text */
const stored = () => Object.values(Object.fromEntries([...Array(localStorage.length).keys()].map((i) => [i, localStorage.getItem(localStorage.key(i)!)]))).join('\n');
const emptyDatabase = () => Promise.all(db().tables.map((t) => t.clear()));

beforeEach(() => vi.stubGlobal('localStorage', fakeStorage()));
afterEach(async () => {
  await emptyDatabase();
  vi.unstubAllGlobals();
});

describe('the copy in localStorage', () => {
  it('keeps skills with their text files and settings, and brings them back into an emptied database', async () => {
    await putSkill(skill('s1', 'trip-planner'), [file('reference/a.md', '# Kyoto'), file('assets/logo.png', new Uint8Array([137, 80, 78, 71]), 'image/png')]);
    await repo.setSetting('settings', { language: 'ja', toolPermissions: { fetch_url: 'allow' } });
    await repo.setSetting('settings:web', { enabled: false });
    await repo.setSetting('ui:filer', { view: 'grid' });
    await repo.setSetting('appearance:backgroundImage', 'data:image/jpeg;base64,AAAA');
    await repo.setSetting('cache:videoModels:venice', { list: [] });
    await writeMirror(ALL);
    expect(mirrorSummary()).toMatchObject({ skills: 1, files: 1, left: 1, settings: 3 });
    expect(stored()).not.toContain('backgroundImage');
    expect(stored()).not.toContain('cache:');

    await emptyDatabase();
    const r = await restoreMirror();
    expect(r).toMatchObject({ skills: 1, settings: 3, partial: [{ name: 'trip-planner', files: 1 }], skipped: [] });
    expect((await listSkills()).map((s) => s.name)).toEqual(['trip-planner']);
    const files = await listSkillFiles('s1');
    expect(files.map((f) => f.path)).toEqual(['reference/a.md']);
    expect(await (await readSkillFileData(files[0]!.id))!.text()).toBe('# Kyoto');
    expect(await repo.getSetting('settings', asStored)).toEqual({ language: 'ja', toolPermissions: { fetch_url: 'allow' } });
    expect(await repo.getSetting('ui:filer', asStored)).toEqual({ view: 'grid' });
    expect(await repo.getSetting('appearance:backgroundImage', asStored)).toBeUndefined();
  });

  it('skips a skill whose name is taken by then', async () => {
    await putSkill(skill('s1', 'notes'));
    await writeMirror(ALL);
    await emptyDatabase();
    await putSkill(skill('s2', 'notes', 'Made again.'));
    expect((await restoreMirror()).skipped).toEqual(['notes']);
    expect((await listSkills()).map((s) => s.body)).toEqual(['Made again.']);
  });

  it('leaves out a row of the copy that is not a stored row', async () => {
    await putSkill(skill('s1', 'trip-planner'));
    await putSkill(skill('s2', 'notes'));
    await repo.setSetting('settings', { language: 'ja' });
    await writeMirror(ALL);
    const part = (name: string) => [...Array(localStorage.length).keys()].map((i) => localStorage.key(i)!).find((k) => k.endsWith(`:mirror:${name}`))!;
    localStorage.setItem(part('skills'), localStorage.getItem(part('skills'))!.replace('"name":"notes"', '"name":7'));
    localStorage.setItem(part('settings'), localStorage.getItem(part('settings'))!.replace('"key":"settings"', '"key":7'));
    await emptyDatabase();
    expect(await restoreMirror()).toMatchObject({ skills: 1, settings: 0 });
    expect((await listSkills()).map((s) => s.name)).toEqual(['trip-planner']);
  });

  it('stays under its limit, leaving out the largest skill files first', async () => {
    const big = (n: number) => 'x'.repeat(n);
    await putSkill(skill('s1', 'big'), [file('a.md', big(300_000)), file('b.md', big(400_000)), file('c.md', big(5_000))]);
    await putSkill(skill('s2', 'small'), [file('d.md', big(200_000))]);
    await writeMirror(ALL);
    const size = mirrorSummary()!.size;
    expect(size).toBeLessThanOrEqual(MIRROR_LIMIT);
    await emptyDatabase();
    const r = await restoreMirror();
    // b.md, the largest, is left out; the rest then fits
    expect(r.partial).toEqual([{ name: 'big', files: 1 }]);
    expect((await listSkillFiles('s1')).map((f) => f.path)).toEqual(['a.md', 'c.md']);
    expect((await listSkillFiles('s2')).map((f) => f.path)).toEqual(['d.md']);
  });

  it('marks how much is stored', async () => {
    await putSkill(skill('s1'));
    await repo.putConversation({ id: 'c1', title: 't', createdAt: 1, updatedAt: 1, currentLeafId: null, providerId: 'p', modelId: 'm', pinned: 0, tags: [] });
    await repo.putConversation({ id: 'c2', title: 't', createdAt: 1, updatedAt: 1, currentLeafId: null, providerId: 'p', modelId: 'm', pinned: 0, tags: [], temporary: true });
    await writeMarker();
    expect(markerOf(readStored('marker'))).toMatchObject({ conversations: 1, skills: 1, messages: 0, files: 0 });
    expect(await storedCounts()).toMatchObject({ conversations: 1 });
  });
});

describe('openedAnew', () => {
  it('tells a database that did not exist, without creating it', async () => {
    expect(await openedAnew('mirror-test-db')).toEqual({ anew: true });
    expect((await indexedDB.databases()).map((d) => d.name)).not.toContain('mirror-test-db');
    await db().open();
    expect(await openedAnew(db().name)).toEqual({ anew: false });
  });
});
