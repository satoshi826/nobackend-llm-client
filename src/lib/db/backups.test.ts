// Every backup version the app has written stays readable: backups/v<N>.json (or .zip, from v7 when it holds images,
// videos or, from v8, skills' files, from v9 any file that is not text; from v10 with folders that hold nothing; from
// v11 with a chat's options) holds one of each, made by that version's export, and each is imported into an empty app
// here
import 'fake-indexeddb/auto';
import { readdirSync, readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import * as repo from './repo';
import { listFiles, listFolders, readBytes, readText } from './files';
import { folderPath, resetCatalog } from './catalog';
import { listSkillFiles, readSkillFileData } from './skills';
import { EXPORT_VERSION, importBackup, registerMessageCleaner } from './export';
import { db } from './schema';
import { cleanMediaFields } from '../../features/media/backup';

const dir = new URL('./backups/', import.meta.url);
/** File name by version */
const backups = new Map(readdirSync(dir).flatMap((f) => {
  const v = /^v(\d+)\.(json|zip)$/.exec(f)?.[1];
  return v ? [[Number(v), f] as const] : [];
}));
const versions = [...backups.keys()];

// The image and video fields of messages come back through the media feature's cleaner
registerMessageCleaner(cleanMediaFields);

describe('backups of every released version', () => {
  beforeEach(async () => {
    await Promise.all(db().tables.map((t) => t.clear()));
    resetCatalog();
  });

  it('has a backup of the version the app writes now', () => {
    expect(versions).toContain(EXPORT_VERSION);
  });

  it.each(versions)('reads a version %i backup whole', async (v) => {
    const r = await importBackup(new Blob([readFileSync(new URL(backups.get(v)!, dir))]));
    // From v7 videos come back too (the v7 backup has one), from v8 a skill's files, from v9 any file (a PDF, a zip, an
    // image with the one before its last change)
    expect(r).toMatchObject({ conversations: 1, messages: 7, skills: 1, skipped: 0, tables: { files: v >= 9 ? 6 : v >= 7 ? 3 : 2, ...(v >= 8 ? { skillFiles: 2 } : {}), ...(v >= 10 ? { folders: 4 } : {}) } });
    const conv = await repo.getConversation('conv-1');
    expect(conv).toMatchObject({ title: 'Trip plan', pinned: 1, tags: ['travel'], currentLeafId: 'm-7' });
    // From v11 the chat's options come back with it
    if (v >= 11) expect(conv?.options).toEqual({ off: ['web'], maxTokens: 4000, reasoningEffort: 'high', resendReasoning: false });
    else expect(conv).not.toHaveProperty('options');
    // The working folder, named by its path in the backup, by its id here
    expect(folderPath(conv?.workDirId)).toBe('trip/');
    // From v10 folders come back as they were, those that hold nothing too; before, those the files lie in
    expect((await listFolders()).map((f) => f.path).sort()).toEqual(v >= 10 ? ['drafts/', 'trip/', 'trip/days/', 'trip/days/kyoto/'] : ['trip/']);
    const byId = new Map((await repo.listMessages('conv-1')).map((m) => [m.id, m]));
    expect(byId.get('m-1')).toMatchObject({ skills: [{ name: 'planner' }], attachments: [{ fileId: 'file-1', name: 'trip/notes.md' }] });
    expect(byId.get('m-2')?.parts.map((p) => p.type)).toEqual(['reasoning', 'server-tool', 'text', 'source']);
    expect(byId.get('m-2')?.parts[3]).toMatchObject({ url: 'https://example.com/kyoto', title: 'Kyoto in two days' });
    expect(byId.get('m-2')?.meta).toMatchObject({ providerId: 'venice', usage: { inputTokens: 120, outputTokens: 48 }, costUsd: 0.0012 });
    expect(byId.get('m-3')?.compaction).toMatchObject({ coversUntilId: 'm-2', count: 2 });
    expect(byId.get('m-4')?.imageRequest).toMatchObject({ op: 'generate', prompt: 'A temple at dusk', seed: 42 });
    // From v9 an image request keeps the images it was made from
    if (v >= 9) expect(byId.get('m-4')?.imageRequest?.references).toEqual([{ fileId: 'map-1', role: 'content' }]);
    expect(byId.get('m-5')?.parts[0]).toMatchObject({ type: 'file', fileId: 'img-1', mimeType: 'image/png' });
    expect(byId.get('m-7')?.video).toMatchObject({ params: { model: 'wan', duration: 5 }, costUsd: 0.25 });
    expect(await db().skills.get('s-1')).toMatchObject({ name: 'planner', createdBy: 'model' });
    const files = await listFiles();
    const [file] = files.filter((f) => f.kind === 'text');
    expect(file.path).toBe('trip/notes.md');
    expect(await readText(file.id)).toBe('# Notes\nTemples');
    expect(files.filter((f) => f.kind === 'image' || f.kind === 'video').map((im) => im.path).sort()).toEqual([...(v >= 7 ? ['trip/leaves.mp4'] : []), ...(v >= 9 ? ['trip/map.png'] : []), 'trip/temple.png']);
    expect((await readBytes('img-1'))?.size).toBeGreaterThan(0);
    if (v >= 7) expect(await readBytes('vid-1')).toMatchObject({ size: 8, type: 'video/mp4' });
    if (v >= 9) {
      expect(files.find((f) => f.id === 'pdf-1')).toMatchObject({ path: 'trip/guide.pdf', kind: 'pdf', origin: { kind: 'web', url: 'https://example.com/guide.pdf' } });
      expect(await (await readBytes('pdf-1'))!.slice(0, 5).text()).toBe('%PDF-');
      expect(files.find((f) => f.id === 'zip-1')).toMatchObject({ path: 'trip/photos.zip', kind: 'other', mime: 'application/zip' });
      expect(await readBytes('zip-1')).toMatchObject({ type: 'application/zip' });
      const map = files.find((f) => f.id === 'map-1')!;
      expect(map.previous).toMatchObject({ by: 'model' });
      expect([...new Uint8Array(await (await readBytes('map-1'))!.arrayBuffer())].at(-1)).toBe(2);
      expect([...new Uint8Array(await (await readBytes('map-1', 'previous'))!.arrayBuffer())].at(-1)).toBe(1);
    }
    const skillFiles = await listSkillFiles('s-1');
    expect(skillFiles.map((f) => [f.path, f.mime])).toEqual(v >= 8 ? [['reference/places.md', 'text/markdown'], ['scripts/route.js', 'text/javascript']] : []);
    if (v >= 8) {
      expect(await (await readSkillFileData(skillFiles[0].id))!.text()).toBe('# Places\nKyoto, Nara');
      expect(await db().skills.get('s-1')).toMatchObject({ frontmatter: 'license: MIT' });
    }
  });
});
