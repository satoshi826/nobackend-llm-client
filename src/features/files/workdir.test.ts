import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { createFile, getFile, listFiles, newFile, readBytes, readText, storeBytes, type NewBytes } from '../../lib/db/files';
import { resetCatalog } from '../../lib/db/catalog';
import { folderNameFor } from '../../lib/paths';
import { moveIntoWorkDirs, renumberTakenPaths } from '../../lib/db/paths';
import { db, type Conversation, type MessageRecord } from '../../lib/db/schema';
import { putConversation } from '../../lib/db/repo';
import { conversations } from '../../state/conversations';
import { contributedTools } from '../../state/tool-registry';
import { checkArguments } from '../../lib/tools/check';
import type { ModelInfo } from '../../lib/providers/types';
import { moveItems, planRemoval, refreshFiles, saveInWorkDir, siteOf, siteSignature, workDirOf, writeAsPage } from './state';
import { pageApi } from './state/page-api';
import { setText } from '../../lib/db/files';
import { fetchRequest } from '../../state/fetch-page';
import type { Fetched } from '../../lib/fetcher/protocol';
import type { FetchMiss } from '../../lib/fetcher/miss';

/** Waits until check() gives something (a request the fetch page would show) */
async function until<T>(check: () => T): Promise<NonNullable<T>> {
  for (let i = 0; i < 200; i++) {
    const v = check();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('timed out');
}

const ctx = { signal: new AbortController().signal, toolCallId: 't', transport: {} as never, authFor: () => undefined };
const model = { capabilities: { tools: true } } as ModelInfo;
const conv = (id: string, extra: Partial<Conversation> = {}): Conversation =>
  ({ id, title: id, createdAt: new Date(2026, 10, 27).getTime(), updatedAt: 1, currentLeafId: null, providerId: 'p', modelId: 'm', systemPrompt: '', webSearch: 'off', pinned: 0, tags: [], ...extra }) as Conversation;

function toolsFor(c: Conversation, history: MessageRecord[] = []) {
  const live = conversations.value.find((x) => x.id === c.id) ?? c;
  const tools = contributedTools({ conv: live, history, model, messageId: '' }).filter((t) => /_files?$/.test(t.name));
  const run = async (name: string, raw: unknown) => {
    const t = tools.find((x) => x.name === name);
    if (!t) throw new Error(`no ${name}`);
    return t.execute(t.prepare(checkArguments(t, raw)), ctx);
  };
  return { names: tools.map((t) => t.name), run };
}

/** Save a new file with its text */
const make = (o: Parameters<typeof newFile>[0]) => createFile(newFile(o), o.text);
/** Save an image (made in a chat unless said) and give its path */
const putImage = async (meta: Omit<NewBytes, 'origin'> & Partial<Pick<NewBytes, 'origin'>>, blob: Blob) => (await storeBytes({ origin: { kind: 'made' }, ...meta }, blob, false)).path;
const listImages = async () => (await listFiles()).filter((f) => f.kind === 'image');

beforeEach(async () => {
  await Promise.all(db().tables.map((t) => t.clear()));
  resetCatalog();
  conversations.value = [];
});

describe('working folder', () => {
  it('is made by fetch_file only once a fetched file is saved: a fetch that fails or is declined leaves none', async () => {
    const c = conv('cf');
    await putConversation(c);
    conversations.value = [c];
    const answer = async (r: Fetched | FetchMiss) => {
      await until(() => fetchRequest.value);
      fetchRequest.value!.done(r);
    };
    const failed = toolsFor(c).run('fetch_file', { url: 'https://files.example/missing.zip' });
    await answer({ miss: 'failed', failure: { kind: 'status', host: 'files.example', status: 404 } });
    await expect(failed).rejects.toThrow(/404/);
    const declined = toolsFor(c).run('fetch_file', { url: 'https://files.example/a.txt' });
    await answer({ miss: 'declined' });
    await expect(declined).rejects.toThrow();
    expect(workDirOf('cf')).toBe('');
    expect(await listFiles()).toEqual([]);
    const saved = toolsFor(c).run('fetch_file', { url: 'https://files.example/a.txt' });
    await answer({ name: 'a.txt', mime: 'text/plain', data: new TextEncoder().encode('hi').buffer as ArrayBuffer, url: 'https://files.example/a.txt', via: 'direct' });
    expect((await saved).content).toContain('Saved "a.txt"');
    expect(workDirOf('cf')).not.toBe('');
  });

  it('is not made by a first save that fails (storage full): a fetched file or a written one', async () => {
    const c = conv('cq');
    await putConversation(c);
    conversations.value = [c];
    const full = () => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    };
    db().files.hook('creating', full);
    try {
      const fetched = toolsFor(c).run('fetch_file', { url: 'https://files.example/a.txt' });
      await until(() => fetchRequest.value);
      fetchRequest.value!.done({ name: 'a.txt', mime: 'text/plain', data: new TextEncoder().encode('hi').buffer as ArrayBuffer, url: 'https://files.example/a.txt', via: 'direct' });
      await expect(fetched).rejects.toThrow(/quota/);
      await expect(toolsFor(c).run('write_file', { name: 'a.md', content: 'x', folder: 'notes' })).rejects.toThrow(/quota/);
    } finally {
      db().files.hook('creating').unsubscribe(full);
    }
    expect(workDirOf('cq')).toBe('');
    expect(await listFiles()).toEqual([]);
  });

  it('is made by the first file, named by the model, and holds every later one', async () => {
    const c = conv('c1');
    await putConversation(c);
    conversations.value = [c];
    const first = toolsFor(c);
    expect(first.names).toEqual(['write_file', 'fetch_file']);
    await first.run('write_file', { name: 'index.html', content: '<p>hi</p>', folder: 'Todo App' });
    expect(workDirOf('c1')).toBe('Todo App/');
    const next = toolsFor(c);
    expect(next.names).toContain('read_file');
    // Paths are relative to the folder; a leading "/" means the folder too. A model that keeps naming the folder is
    // not refused: the name is ignored
    await next.run('write_file', { name: '/js/app.js', content: 'x', folder: 'Todo App' });
    expect((await listFiles()).map((f) => f.path).sort()).toEqual(['Todo App/index.html', 'Todo App/js/app.js']);
    expect((await next.run('read_file', { file_id: 'JS/APP.js' })).content).toContain('x');
    // The same path again is the same file
    const again = await next.run('write_file', { name: 'index.html', content: '<p>2</p>' });
    expect(again.content).toMatch(/^Replaced/);
    // The same text again saves nothing: the text from before the last change stays for undoing it
    expect((await next.run('write_file', { name: 'index.html', content: '<p>2</p>' })).content).toMatch(/^"index.html" \(id: [\w-]+, 8 bytes\) has this text already: nothing changed\.$/);
    expect((await next.run('read_file', { file_id: 'index.html', previous: true })).content).toContain('<p>hi</p>');
  });

  it('gets a number when another conversation has a folder of that name, and must be named by the model', async () => {
    const a = conv('a');
    const b = conv('b');
    const d = conv('d');
    conversations.value = [a, b, d];
    await toolsFor(a).run('write_file', { name: 'x.md', content: '1', folder: 'notes' });
    await toolsFor(b).run('write_file', { name: 'x.md', content: '2', folder: 'Notes' });
    expect([workDirOf('a'), workDirOf('b')]).toEqual(['notes/', 'Notes (2)/']);
    await expect(toolsFor(d).run('write_file', { name: 'x.md', content: '3' })).rejects.toThrow(/folder/);
    expect(workDirOf('d')).toBe('');
    // When no one chose a name (a fetched file came first): after the file, and the date only for nothing better
    expect(folderNameFor('Market Report.pdf', 0)).toBe('Market Report/');
    expect(folderNameFor('..', new Date(2026, 10, 27).getTime())).toBe('2026-11-27/');
  });

  it('reaches only its own folder; a file attached from outside is read but not changed', async () => {
    const c = conv('c', { workDir: 'mine/' });
    conversations.value = [c];
    await make({ id: 'out', path: 'theirs/secret.md', origin: { kind: 'made' }, text: 'secret', by: 'model', conversationId: 'other' });
    await make({ id: 'in', path: 'mine/a.md', origin: { kind: 'made' }, text: 'a', by: 'model', conversationId: 'c' });
    const plain = toolsFor(c);
    await expect(plain.run('read_file', { file_id: 'out' })).rejects.toThrow(/ありません|No file "out"/);
    await expect(plain.run('read_file', { file_id: '../theirs/secret.md' })).rejects.toThrow();
    // A file written to a path outside lands inside: there is no way to name another folder
    await plain.run('write_file', { name: '../theirs/secret.md', content: 'overwrite?' });
    expect(await readText('out')).toBe('secret');
    expect((await listFiles()).some((f) => f.path === 'mine/theirs/secret.md')).toBe(true);
    const history = [{ attachments: [{ fileId: 'out' }], parts: [] } as unknown as MessageRecord];
    const attached = toolsFor(c, history);
    expect((await attached.run('read_file', { file_id: 'out' })).content).toContain('secret');
    await expect(attached.run('edit_file', { file_id: 'out', old_string: 'secret', new_string: 'changed' })).rejects.toThrow(/読むことしか|only be read/);
  });

  it('moves an image of its folder by path or id, only to a free path, and no image outside it', async () => {
    const c = conv('c', { workDir: 'game/' });
    conversations.value = [c];
    const png = () => new Blob(['x'], { type: 'image/png' });
    await putImage({ id: 'hero', mime: 'image/png', conversationId: 'c', folder: 'game/', name: 'hero.png' }, png());
    await putImage({ id: 'out', mime: 'image/png', conversationId: 'other', name: 'cat.png' }, png());
    await make({ id: 'p', path: 'game/index.html', origin: { kind: 'made' }, text: '<img src="hero.png">', by: 'model', conversationId: 'c' });
    const tools = toolsFor(c);
    const pathOf = async (id: string) => (await listImages()).find((im) => im.id === id)!.path;
    // The text tools tell a file that is not text from a missing one
    expect((await tools.run('read_file', { file_id: 'hero.png' })).media).toMatchObject([{ fileId: 'hero', mimeType: 'image/png' }]);
    await expect(tools.run('edit_file', { file_id: 'hero.png', old_string: 'x', new_string: 'y' })).rejects.toThrow(/image\/png/);
    await expect(tools.run('write_file', { name: 'hero.png', content: 'x' })).rejects.toThrow(/image\/png/);
    await expect(tools.run('read_file', { file_id: 'hero.md' })).rejects.toThrow(/No file "hero.md"|ありません/);
    await tools.run('move_file', { file_id: 'HERO.png', to: 'assets/hero.png' });
    expect(await pathOf('hero')).toBe('game/assets/hero.png');
    await expect(tools.run('move_file', { file_id: 'hero', to: 'index.html' })).rejects.toThrow(/拡張子|extension/);
    await expect(tools.run('move_file', { file_id: 'hero', to: 'index.png' })).resolves.toBeTruthy();
    await putImage({ id: 'other', mime: 'image/png', conversationId: 'c', folder: 'game/', name: 'b.png' }, png());
    await expect(tools.run('move_file', { file_id: 'other', to: 'index.png' })).rejects.toThrow(/使っています|is used/);
    // Not one outside the folder, by id or by a path that leaves it
    await expect(tools.run('move_file', { file_id: 'out', to: 'cat.png' })).rejects.toThrow(/移動できません|can't be moved/);
    await expect(tools.run('move_file', { file_id: '../cat.png', to: 'cat.png' })).rejects.toThrow(/移動できません|can't be moved/);
    expect(await pathOf('out')).toBe('cat.png');
  });

  it('brings in an image made in the conversation by its id, making the folder; never another conversation’s', async () => {
    const c = conv('c');
    const o = conv('o', { workDir: 'theirs/' });
    conversations.value = [c, o];
    const png = () => new Blob(['x'], { type: 'image/png' });
    const at = await putImage({ id: 'made', mime: 'image/png', conversationId: 'c' }, png());
    await putImage({ id: 'foreign', mime: 'image/png', conversationId: 'o' }, png());
    // Made here, but the user put it in another chat's folder: theirs now
    await putImage({ id: 'given', mime: 'image/png', conversationId: 'c', folder: 'theirs/', name: 'g.png' }, png());
    // Offered without a folder only once the chat made images with a tool
    expect(toolsFor(c).names).toEqual(['write_file', 'fetch_file']);
    const made = [{ parts: [{ type: 'tool', name: 'generate_image', uiDetails: { fileIds: ['made'] } }] } as unknown as MessageRecord];
    const tools = toolsFor(c, made);
    expect(tools.names).toEqual(['write_file', 'move_file', 'fetch_file']);
    await expect(tools.run('move_file', { file_id: 'foreign', to: 'cat.png', folder: 'cat-page' })).rejects.toThrow(/移動できません|can't be moved/);
    await expect(tools.run('move_file', { file_id: 'given', to: 'cat.png', folder: 'cat-page' })).rejects.toThrow(/移動できません|can't be moved/);
    // By its path in the Files tab it is not found: only by id
    await expect(tools.run('move_file', { file_id: at, to: 'cat.png', folder: 'cat-page' })).rejects.toThrow(/移動できません|can't be moved/);
    expect(workDirOf('c')).toBe('');
    const r = await tools.run('move_file', { file_id: 'made', to: 'assets/cat.png', folder: 'cat-page' });
    expect(r.content).toContain('into the working folder as "assets/cat.png"');
    expect(workDirOf('c')).toBe('cat-page/');
    const paths = Object.fromEntries((await listImages()).map((im) => [im.id, im.path]));
    expect(paths).toEqual({ made: 'cat-page/assets/cat.png', foreign: expect.not.stringMatching(/^cat-page/), given: 'theirs/g.png' });
    // Now in the folder: list_files shows it
    expect((await toolsFor(c).run('list_files', {})).content).toContain('assets/cat.png (image/png, 1 bytes)');
  });
});

describe('moving older data', () => {
  it('keeps a conversation’s own top folder as its working folder, moves loose files into one named after them, and numbers shared paths', async () => {
    const site = conv('site');
    const loose = conv('loose');
    await putConversation(site);
    await putConversation(loose);
    await make({ id: 'p', path: 'site/index.html', origin: { kind: 'made' }, text: '<link href="style.css">', by: 'model', conversationId: 'site' });
    await make({ id: 's', path: 'site/style.css', origin: { kind: 'made' }, text: 'p{}', by: 'model', conversationId: 'site' });
    await make({ id: 'c', path: 'counter.html', origin: { kind: 'made' }, text: '<p>', by: 'model', conversationId: 'loose' });
    await make({ id: 'j', path: 'js/app.js', origin: { kind: 'made' }, text: '1', by: 'model', conversationId: 'loose' });
    // An image attached in the chat stays where the user put it
    await putImage({ id: 'img', mime: 'image/png', conversationId: 'loose', origin: { kind: 'upload' }, name: 'cat.png' }, new Blob(['x'], { type: 'image/png' }));
    await make({ id: 'n1', path: 'Notes.md', origin: { kind: 'upload' }, text: '1', by: 'upload' });
    await make({ id: 'n2', path: 'notes.md', origin: { kind: 'upload' }, text: '2', by: 'upload' });
    const moved = await moveIntoWorkDirs([site, loose]);
    expect(moved.map((x) => x.workDir)).toEqual(['site/', 'counter/']);
    expect((await db().conversations.get('site'))!.workDir).toBe('site/');
    expect((await getFile('p'))!.path).toBe('site/index.html');
    // Moved together, so references between them still hold
    expect((await getFile('c'))!.path).toBe('counter/counter.html');
    expect((await getFile('j'))!.path).toBe('counter/js/app.js');
    expect((await listImages()).find((im) => im.id === 'img')!.path).toBe('cat.png');
    // Done once: a conversation with a folder is left alone
    expect(await moveIntoWorkDirs(moved)).toEqual([]);
    expect(await renumberTakenPaths()).toBe(1);
    const notes = (await listFiles()).map((f) => f.path).filter((n) => /notes/i.test(n));
    expect(notes).toHaveLength(2);
    expect(notes.filter((n) => n.endsWith(' (2).md'))).toHaveLength(1);
  });

  it('moves a conversation whose top folder holds other files too', async () => {
    const c = conv('mixed');
    await putConversation(c);
    await make({ id: 'a', path: 'shared/a.md', origin: { kind: 'made' }, text: 'a', by: 'model', conversationId: 'mixed' });
    await make({ id: 'b', path: 'shared/b.md', origin: { kind: 'upload' }, text: 'b', by: 'upload' });
    const [m] = await moveIntoWorkDirs([c]);
    expect(m.workDir).toBe('a/');
    expect((await getFile('a'))!.path).toBe('a/shared/a.md');
    expect((await getFile('b'))!.path).toBe('shared/b.md');
  });
});

describe('sites', () => {
  it('is the nearest folder above a page with an index.html, else the page’s own folder; none at the top', () => {
    const paths = ['p/todo/index.html', 'p/todo/pages/about.html', 'p/notes/memo.html', 'index.html', 'counter.html', 'P/TODO/js/x.html'];
    expect(siteOf('p/todo/index.html', paths)).toBe('p/todo/');
    expect(siteOf('p/todo/pages/about.html', paths)).toBe('p/todo/');
    expect(siteOf('P/TODO/js/x.html', paths)).toBe('P/TODO/');
    expect(siteOf('p/notes/memo.html', paths)).toBe('p/notes/');
    // The top is never a site, even with an index.html there
    expect(siteOf('counter.html', paths)).toBe('');
  });
});

describe('saving what other tools made', () => {
  it('saves a text or bytes; bytes replace bytes of the same type (the ones before kept), and nothing replaces another kind', async () => {
    const c = conv('c');
    await putConversation(c);
    conversations.value = [c];
    const png = (b: number) => new Blob([new Uint8Array([137, 80, 78, 71, b])], { type: 'image/png' });
    expect(await saveInWorkDir(c, [{ path: 'out.txt', text: 'hi' }, { path: 'badge.png', data: png(1), mime: 'image/png' }], 'made')).toEqual([
      { path: 'out.txt', replaced: false },
      { path: 'badge.png', replaced: false }
    ]);
    expect(await saveInWorkDir(c, [{ path: 'badge.png', data: png(2), mime: 'image/png' }])).toEqual([{ path: 'badge.png', replaced: true }]);
    const badge = (await listFiles()).find((f) => f.path === 'made/badge.png')!;
    expect(badge).toMatchObject({ kind: 'image', bytes: 5, previous: { by: 'model' } });
    expect([...new Uint8Array(await (await readBytes(badge.id, 'previous'))!.arrayBuffer())].at(-1)).toBe(1);
    const refused = await saveInWorkDir(c, [{ path: 'badge.png', text: 'x' }, { path: 'out.txt', data: png(3), mime: 'image/png' }, { path: 'badge.png', data: png(4), mime: 'image/webp' }]);
    expect(refused.map((r) => 'error' in r)).toEqual([true, true, true]);
    expect(await readText((await listFiles()).find((f) => f.path === 'made/out.txt')!.id)).toBe('hi');
  });
});

describe('moving into folders', () => {
  it('moves files and images with their names, still as made, and numbers a taken one', async () => {
    const at = await putImage({ id: 'made', mime: 'image/png', conversationId: 'c' }, new Blob(['x'], { type: 'image/png' }));
    await make({ id: 'f', path: 'pics/notes.md', origin: { kind: 'made' }, text: 'x', by: 'model' });
    await moveItems(['made', 'f'], 'pics/');
    const im = (await listImages()).find((i) => i.id === 'made')!;
    expect([im.path, im.origin]).toEqual([`pics/${at}`, { kind: 'made' }]);
    // Already there: stays as it is
    expect((await getFile('f'))!.path).toBe('pics/notes.md');
    await make({ id: 'g', path: 'other/notes.md', origin: { kind: 'made' }, text: 'y', by: 'model' });
    await moveItems(['g'], 'pics/');
    expect((await getFile('g'))!.path).toBe('pics/notes (2).md');
  });
  it('plans a delete: a folder goes with everything inside it, chosen items once', async () => {
    await make({ id: 'a', path: 'pics/a.md', origin: { kind: 'made' }, text: 'x', by: 'model' });
    await make({ id: 'b', path: 'pics/deep/b.md', origin: { kind: 'made' }, text: 'x', by: 'model' });
    await make({ id: 'c', path: 'other/c.md', origin: { kind: 'made' }, text: 'x', by: 'model' });
    await putImage({ id: 'i', mime: 'image/png', folder: 'pics/' }, new Blob(['x'], { type: 'image/png' }));
    await refreshFiles();
    const r = planRemoval(['pics/'], ['a', 'c']);
    expect(r.ids.sort()).toEqual(['a', 'b', 'c', 'i']);
  });
});

describe('pages\' own files (experimental page api)', () => {
  it('reads, writes and lists only its site, and never reloads the page for its own writes', async () => {
    await make({ id: 'p', path: 'site/index.html', origin: { kind: 'made' }, text: '<p>hi</p>', by: 'user' });
    await make({ id: 'o', path: 'other/secret.txt', origin: { kind: 'made' }, text: 'no', by: 'user' });
    await refreshFiles();
    const page = (await getFile('p'))!;
    const api = pageApi(page, 'site/', (path, text) => writeAsPage(path, text, page)).files!;
    const before = siteSignature(page);

    await api.write('/data/a.json', '{"a":1}');
    await refreshFiles();
    expect(await api.read('data/a.json')).toBe('{"a":1}');
    expect(await api.list()).toEqual(['data/a.json', 'index.html']);
    // A file the page made, and a change it made, leave the page as it is
    await api.write('data/a.json', '{"a":2}');
    await refreshFiles();
    expect(siteSignature(page)).toBe(before);

    // Someone else's change shows it again
    const made = (await listFiles()).find((f) => f.path === 'site/data/a.json')!;
    await setText(made.id, '{"a":3}', 'user', true, Date.now() + 1000);
    await refreshFiles();
    expect(siteSignature(page)).not.toBe(before);

    for (const bad of ['../other/secret.txt', 'a/../../other/secret.txt', 'a//b', '', 'localStorage.json']) await expect(api.write(bad, 'x')).rejects.toThrow();
    await expect(api.read('../other/secret.txt')).rejects.toThrow();
    expect(await api.read('nothing.txt')).toBeNull();
  });
});
