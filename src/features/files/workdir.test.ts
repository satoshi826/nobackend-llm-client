import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFile, getFile, listFiles, makeFolder, newFile, readBytes, readText, storeBytes, type NewBytes } from '../../lib/db/files';
import { atPath, resetCatalog } from '../../lib/db/catalog';
import { db, type Conversation, type MessageRecord } from '../../lib/db/schema';
import { putConversation } from '../../lib/db/repo';
import { conversations } from '../../state/conversations';
import { contributedTools } from '../../state/tool-registry';
import { buildRequestMessages, registerMessageTransform } from '../../lib/chat/request';
import { attachmentsTransform } from './transform';
import type { ModelInfo, Transport } from '../../lib/providers/types';
import { containing, fake } from '../../test-fakes';
import { moveItems, pageOf, planRemoval, renameFolder, refreshFiles, saveInWorkDir, siteOf, siteSignature, workDirOf, writeAsPage } from './state';
import { saveSettings } from '../../state/settings';
import { pageApi } from './state/page-api';
import { setText } from '../../lib/db/files';
import { fetchRequest } from '../../state/fetch-page';
import { toast } from '../../state/ui';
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

const ctx = { signal: new AbortController().signal, toolCallId: 't', transport: fake<Transport>({}), authFor: () => undefined };
const model = fake<ModelInfo>({ capabilities: { tools: true } });
/** A string containing s, as an expectation's field (vitest types its matchers as any) */
const conv = (id: string, extra: Partial<Conversation> = {}): Conversation =>
  ({ id, title: id, createdAt: new Date(2026, 10, 27).getTime(), updatedAt: 1, currentLeafId: null, providerId: 'p', modelId: 'm', pinned: 0, tags: [], ...extra });
/** A conversation working in folder `dir` (made now) */
const working = async (id: string, dir: string) => conv(id, { workDirId: await makeFolder(dir) });

function toolsFor(c: Conversation, history: MessageRecord[] = []) {
  const live = conversations.value.find((x) => x.id === c.id) ?? c;
  const tools = contributedTools({ conv: live, history, model, messageId: '' }).filter((t) => /_files?$/.test(t.name));
  const run = async (name: string, raw: unknown) => {
    const t = tools.find((x) => x.name === name);
    if (!t) throw new Error(`no ${name}`);
    return t.execute(t.prepare(raw), ctx);
  };
  return { names: tools.map((t) => t.name), run };
}

/** Save a new file with its text */
const make = (o: Parameters<typeof newFile>[0]) => createFile(newFile(o), o.text);
/** Save an image (made in a chat unless said) and give its path */
const putImage = async (meta: Omit<NewBytes, 'origin'> & Partial<Pick<NewBytes, 'origin'>>, blob: Blob) => (await storeBytes({ origin: { kind: 'made' }, ...meta }, blob, false)).path;
const listImages = async () => (await listFiles()).filter((f) => f.kind === 'image');

registerMessageTransform(attachmentsTransform);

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
    // Never named after the file: without a path it is refused before the fetch page asks, with the next step
    await expect(toolsFor(c).run('fetch_file', { url: 'https://files.example/three.module.js' })).rejects.toThrow('/user/<フォルダ名>/three.module.js');
    expect(fetchRequest.value).toBeFalsy();
    const failed = toolsFor(c).run('fetch_file', { url: 'https://files.example/missing.zip', path: '/user/a/missing.zip' });
    await answer({ miss: 'failed', failure: { kind: 'status', host: 'files.example', status: 404 } });
    await expect(failed).rejects.toThrow(/404/);
    const declined = toolsFor(c).run('fetch_file', { url: 'https://files.example/a.txt', path: '/user/a/a.txt' });
    await answer({ miss: 'declined' });
    await expect(declined).rejects.toThrow();
    expect(workDirOf('cf')).toBe('');
    expect(await listFiles()).toEqual([]);
    const saved = toolsFor(c).run('fetch_file', { url: 'https://files.example/a.txt', path: '/user/a/a.txt' });
    await answer({ name: 'a.txt', mime: 'text/plain', data: new TextEncoder().encode('hi').buffer, url: 'https://files.example/a.txt', via: 'direct' });
    expect((await saved).content).toMatch(/^Saved "\/user\/a\/a.txt"/);
    expect(workDirOf('cf')).not.toBe('');
  });

  it('is made by fetch_file at the path the model gives, the result naming the tools that came with it; a path taken gets a number', async () => {
    const c = conv('cp');
    await putConversation(c);
    conversations.value = [c];
    const fetchAt = async (path: string) => {
      const saved = toolsFor(c).run('fetch_file', { url: 'https://files.example/data.csv', path });
      await until(() => fetchRequest.value);
      fetchRequest.value!.done({ name: 'data.csv', mime: 'text/csv', data: new TextEncoder().encode('a,b\n1,2\n').buffer, url: 'https://files.example/data.csv', via: 'direct' });
      return (await saved).content;
    };
    const first = await fetchAt('/user/prices/list.csv');
    expect(first).toMatch(/^Saved "\/user\/prices\/list.csv" from https:\/\/files.example\/data.csv \(text\/csv, 8 bytes\)\. Read it with read_file\.\nThis made the working folder \/user\/prices\/; from your next step on you also have read_file, edit_file and preview_page\.$/);
    expect(workDirOf('cp')).toBe('prices/');
    expect(await fetchAt('list.csv')).toMatch(/^Saved "\/user\/prices\/list \(2\).csv" from [^\n]*$/);
  });

  it('keeps a script fetched with the type application/javascript (as a CDN sends it) as text, which the model reads', async () => {
    const c = conv('cj');
    await putConversation(c);
    conversations.value = [c];
    const saved = toolsFor(c).run('fetch_file', { url: 'https://cdn.example/three.min.js', path: '/user/scene/vendor/three.min.js' });
    await until(() => fetchRequest.value);
    fetchRequest.value!.done({ name: 'three.min.js', mime: 'application/javascript', data: new TextEncoder().encode('var THREE = {};\n').buffer, url: 'https://cdn.example/three.min.js', via: 'direct' });
    expect((await saved).content).toBe('Saved "/user/scene/vendor/three.min.js" from https://cdn.example/three.min.js (application/javascript, 16 bytes). Read it with read_file.\nThis made the working folder /user/scene/; from your next step on you also have read_file, edit_file and preview_page.');
    const f = (await listFiles()).find((x) => x.path === 'scene/vendor/three.min.js')!;
    expect(f.kind).toBe('text');
    expect(await readText(f.id)).toBe('var THREE = {};\n');
  });

  it('never saves outside a deep folder the user gave: a path too long is refused, asking for a shorter name', async () => {
    const dir = `${'a'.repeat(60)}/${'b'.repeat(60)}/${'c'.repeat(40)}/`;
    const c = await working('cd', dir);
    await putConversation(c);
    conversations.value = [c];
    const name = `${'n'.repeat(60)}.txt`;
    const fetched = toolsFor(c).run('fetch_file', { url: `https://files.example/${name}` });
    await until(() => fetchRequest.value);
    fetchRequest.value!.done({ name, mime: 'text/plain', data: new TextEncoder().encode('hi').buffer, url: `https://files.example/${name}`, via: 'direct' });
    await expect(fetched).rejects.toThrow(`/user/${dir}${name}`);
    // A script's file there is refused on its own, the others saved
    expect(await saveInWorkDir(c, [{ path: name, text: 'x' }, { path: 'ok.txt', text: 'y' }])).toEqual([
      { path: name, error: containing('Use a shorter name') },
      { path: 'ok.txt', replaced: false }
    ]);
    expect((await listFiles()).map((f) => f.path)).toEqual([`${dir}ok.txt`]);
  });

  it('is not made by a first save that fails (storage full): a fetched file or a written one', async () => {
    const c = conv('cq');
    await putConversation(c);
    conversations.value = [c];
    const full = () => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    };
    db().nodes.hook('creating', full);
    try {
      const fetched = toolsFor(c).run('fetch_file', { url: 'https://files.example/a.txt', path: '/user/notes/a.txt' });
      await until(() => fetchRequest.value);
      fetchRequest.value!.done({ name: 'a.txt', mime: 'text/plain', data: new TextEncoder().encode('hi').buffer, url: 'https://files.example/a.txt', via: 'direct' });
      await expect(fetched).rejects.toThrow(/quota/);
      await expect(toolsFor(c).run('write_file', { path: '/user/notes/a.md', content: 'x' })).rejects.toThrow(/quota/);
    } finally {
      db().nodes.hook('creating').unsubscribe(full);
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
    // Until then a relative path has nowhere to go: the refusal says how the first file makes the folder
    await expect(first.run('write_file', { path: 'index.html', content: 'x' })).rejects.toMatchObject({ english: containing('write, copy or fetch its first file into /user/<folder>/<path> to make it') });
    await first.run('write_file', { path: '/user/Todo App/index.html', content: '<p>hi</p>' });
    expect(workDirOf('c1')).toBe('Todo App/');
    const next = toolsFor(c);
    expect(next.names).toContain('read_file');
    // Paths are absolute under /user/<folder>/, or relative to the folder
    await next.run('write_file', { path: '/user/todo app/js/app.js', content: 'x' });
    expect((await listFiles()).map((f) => f.path).sort()).toEqual(['Todo App/index.html', 'Todo App/js/app.js']);
    expect((await next.run('read_file', { path: 'JS/APP.js' })).content).toContain('x');
    // The same path again is the same file
    const again = await next.run('write_file', { path: 'index.html', content: '<p>2</p>' });
    expect(again.content).toMatch(/^Replaced/);
    // The same text again saves nothing: the text from before the last change stays for undoing it
    expect((await next.run('write_file', { path: 'index.html', content: '<p>2</p>' })).content).toBe('"/user/Todo App/index.html" (8 bytes) has this text already: nothing changed.');
    expect((await next.run('read_file', { path: 'index.html', previous: true })).content).toContain('<p>hi</p>');
    // No path names another folder under /user
    await expect(next.run('read_file', { path: '/user/other/x.md' })).rejects.toMatchObject({ english: containing('file tools reach only /user/Todo App/') });
  });

  it('gets a number when another conversation has a folder of that name, and is named by the model', async () => {
    const a = conv('a');
    const b = conv('b');
    const d = conv('d');
    conversations.value = [a, b, d];
    await toolsFor(a).run('write_file', { path: '/user/notes/x.md', content: '1' });
    // The path it was saved at is said: the folder took a number
    expect((await toolsFor(b).run('write_file', { path: '/user/Notes/x.md', content: '2' })).content).toContain('Created "/user/Notes (2)/x.md"');
    expect([workDirOf('a'), workDirOf('b')]).toEqual(['notes/', 'Notes (2)/']);
    // The other chat's folder is out of reach, under its name before or after: the folder is this chat's own
    await expect(toolsFor(b).run('read_file', { path: '/user/notes/x.md' })).rejects.toThrow();
    await expect(toolsFor(d).run('write_file', { path: 'x.md', content: '3' })).rejects.toThrow(/作業フォルダがありません/);
    expect(workDirOf('d')).toBe('');
  });

  it('reaches only its own folder; a file attached from outside is read but not changed', async () => {
    const c = await working('c', 'mine/');
    conversations.value = [c];
    await make({ id: 'out', path: 'theirs/secret.md', origin: { kind: 'made' }, text: 'secret', by: 'model', conversationId: 'other' });
    await make({ id: 'in', path: 'mine/a.md', origin: { kind: 'made' }, text: 'a', by: 'model', conversationId: 'c' });
    const plain = toolsFor(c);
    await expect(plain.run('read_file', { path: 'out' })).rejects.toThrow(/ありません/);
    await expect(plain.run('read_file', { path: '/attachments/secret.md' })).rejects.toThrow(/ありません/);
    await expect(plain.run('read_file', { path: '../theirs/secret.md' })).rejects.toThrow();
    // No path leaves the folder: not "..", not another folder under /user
    await expect(plain.run('write_file', { path: '../theirs/secret.md', content: 'overwrite?' })).rejects.toThrow(/\.\./);
    await expect(plain.run('write_file', { path: '/user/theirs/secret.md', content: 'overwrite?' })).rejects.toThrow();
    expect(await readText('out')).toBe('secret');
    const history = [fake<MessageRecord>({ attachments: [{ fileId: 'out', name: 'theirs/secret.md', mime: 'text/markdown', bytes: 6 }], parts: [] })];
    const attached = toolsFor(c, history);
    const read = await attached.run('read_file', { path: '/attachments/secret.md' });
    expect(read.content).toContain('secret');
    expect(read.content).toContain('<file name="/attachments/secret.md">');
    // Attached from elsewhere: read-only
    await expect(attached.run('edit_file', { path: '/attachments/secret.md', old_string: 'secret', new_string: 'changed' })).rejects.toThrow(/読むだけ/);
    expect(await readText('out')).toBe('secret');
  });

  it('tells an image of its folder from a missing file, edits no image as text, and writes a text over it as on a disk', async () => {
    const c = await working('c', 'game/');
    conversations.value = [c];
    const png = () => new Blob(['x'], { type: 'image/png' });
    await putImage({ id: 'hero', mime: 'image/png', conversationId: 'c', folder: 'game/', name: 'hero.png' }, png());
    await make({ id: 'p', path: 'game/index.html', origin: { kind: 'made' }, text: '<img src="hero.png">', by: 'model', conversationId: 'c' });
    const tools = toolsFor(c);
    // The text tools tell a file that is not text from a missing one
    expect((await tools.run('read_file', { path: 'hero.png' })).media).toMatchObject([{ fileId: 'hero', mimeType: 'image/png' }]);
    await expect(tools.run('edit_file', { path: 'hero.png', old_string: 'x', new_string: 'y' })).rejects.toThrow(/image\/png/);
    await expect(tools.run('read_file', { path: 'hero.md' })).rejects.toThrow(/No file "hero.md"|ありません/);
    // A whole new text makes it a text file (its id kept)
    expect((await tools.run('write_file', { path: 'hero.png', content: 'x' })).content).toMatch(/^Replaced/);
    expect(atPath('game/hero.png')).toMatchObject({ id: 'hero', kind: 'text', mime: 'text/plain' });
  });

  it('reads an image made in the conversation at /attachments/; never another conversation’s', async () => {
    const c = conv('c');
    const o = await working('o', 'theirs/');
    conversations.value = [c, o];
    const png = () => new Blob(['x'], { type: 'image/png' });
    const at = await putImage({ id: 'made', mime: 'image/png', conversationId: 'c' }, png());
    await putImage({ id: 'foreign', mime: 'image/png', conversationId: 'o' }, png());
    // Made here, but the user put it in another chat's folder: theirs now; in a folder of their own: attached, read-only
    await putImage({ id: 'given', mime: 'image/png', conversationId: 'c', folder: 'theirs/', name: 'g.png' }, png());
    await putImage({ id: 'kept', mime: 'image/png', conversationId: 'c', folder: 'album/', name: 'k.png' }, png());
    // Offered without a folder only once the chat has files outside it (here images made with a tool)
    expect(toolsFor(c).names).toEqual(['write_file', 'fetch_file']);
    const made = [fake<MessageRecord>({ parts: [{ type: 'tool', toolCallId: 't', name: 'generate_image', argsText: '', state: 'output-available', uiDetails: { fileIds: ['made', 'given', 'kept'] } }] })];
    const tools = toolsFor(c, made);
    expect(tools.names).toEqual(['read_file', 'write_file', 'fetch_file']);
    // Only its own: one in another chat's folder is theirs now; by an id or its Files tab path none is found
    for (const path of ['foreign', 'given', 'made', at, '/attachments/g.png']) await expect(tools.run('read_file', { path })).rejects.toThrow(/作業フォルダがありません|ありません/);
    expect((await tools.run('read_file', { path: `/attachments/${at}` })).media).toMatchObject([{ fileId: 'made' }]);
    expect((await tools.run('read_file', { path: '/attachments/k.png' })).media).toMatchObject([{ fileId: 'kept' }]);
  });
});

describe('files another program changed (the desktop app\'s Files folder)', () => {
  it('are replaced by a model only after it read them; edit_file changes what it read', async () => {
    const c = await working('co', 'w/');
    await putConversation(c);
    conversations.value = [c];
    await make({ id: 'o1', path: 'w/notes.md', origin: { kind: 'upload' }, text: 'theirs\n', by: 'outside' });
    const { run } = toolsFor(c);
    await expect(run('write_file', { path: 'notes.md', content: 'mine\n' })).rejects.toMatchObject({ english: '/user/w/notes.md changed outside the app. Read it again, then change it.' });
    expect(await readText('o1')).toBe('theirs\n');
    await run('read_file', { path: 'notes.md' });
    await run('write_file', { path: 'notes.md', content: 'mine\n' });
    expect(await readText('o1')).toBe('mine\n');
    expect((await getFile('o1'))!.current.by).toBe('model');
    // Changed outside again: an edit reads the text it changes
    await setText('o1', 'theirs again\n', 'outside');
    await run('edit_file', { path: 'notes.md', old_string: 'again', new_string: 'and mine' });
    expect(await readText('o1')).toBe('theirs and mine\n');
  });
});

describe('files in requests', () => {
  it('names attached files by the paths the model reaches them by, numbered as they came and kept so', async () => {
    const c = await working('c', 'mine/');
    conversations.value = [c];
    await make({ id: 'in', path: 'mine/a.md', origin: { kind: 'made' }, text: 'in the folder', by: 'model', conversationId: 'c' });
    await make({ id: 'x1', path: 'notes/a.md', origin: { kind: 'upload' }, text: 'first', by: 'upload' });
    await make({ id: 'x2', path: 'old/a.md', origin: { kind: 'upload' }, text: 'second', by: 'upload' });
    await listFiles();
    const user = (id: string, at: number, fileIds: string[]): MessageRecord => ({
      id, conversationId: 'c', parentId: null, role: 'user', parts: [{ type: 'text', text: 'see' }], createdAt: at, status: 'done',
      attachments: fileIds.map((fileId) => ({ fileId, name: 'a.md', mime: 'text/markdown', text: 'x', totalChars: 1 }))
    });
    const history = [user('u1', 1, ['in', 'x1']), user('u2', 2, ['x2'])];
    const sent = buildRequestMessages(history, '').messages.map((m) => (m.parts[0]?.type === 'text' ? m.parts[0].text : ''));
    expect(sent[0]).toContain('<file name="/user/mine/a.md">');
    // The file in the folder keeps its name's place, so the others' names never change as files move
    expect(sent[0]).toContain('<file name="/attachments/a (2).md">');
    expect(sent[1]).toContain('<file name="/attachments/a (3).md">');
    expect(sent.join('')).not.toMatch(/id=/);
    expect((await toolsFor(c, history).run('read_file', { path: '/attachments/a (3).md' })).content).toContain('second');
  });
});

describe('sites', () => {
  it('is the nearest folder above a page with an index.html, else the page’s own folder; none at the top', async () => {
    for (const path of ['p/todo/index.html', 'p/todo/pages/about.html', 'p/notes/memo.html', 'index.html', 'counter.html']) await make({ id: path, path, origin: { kind: 'made' }, text: '', by: 'user' });
    expect(siteOf('p/todo/index.html')).toBe('p/todo/');
    expect(siteOf('p/todo/pages/about.html')).toBe('p/todo/');
    expect(siteOf('P/TODO/js/x.html')).toBe('P/TODO/');
    expect(siteOf('p/notes/memo.html')).toBe('p/notes/');
    // The top is never a site, even with an index.html there
    expect(siteOf('counter.html')).toBe('');
  });
});

describe('saving what other tools made', () => {
  it('saves a text or bytes; what is saved at a path replaces the file there, which becomes what was saved (bytes before bytes kept)', async () => {
    // With no working folder nothing is saved: a folder is never named for the model
    const none = conv('n');
    await putConversation(none);
    conversations.value = [none];
    expect((await saveInWorkDir(none, [{ path: 'out.txt', text: 'hi' }])).map((r) => 'error' in r)).toEqual([true]);
    expect(await listFiles()).toEqual([]);
    const c = await working('c', 'made/');
    await putConversation(c);
    conversations.value = [c];
    const png = (b: number) => new Blob([new Uint8Array([137, 80, 78, 71, b])], { type: 'image/png' });
    expect(await saveInWorkDir(c, [{ path: 'out.txt', text: 'hi' }, { path: 'badge.png', data: png(1), mime: 'image/png' }])).toEqual([
      { path: 'out.txt', replaced: false },
      { path: 'badge.png', replaced: false }
    ]);
    expect(await saveInWorkDir(c, [{ path: 'badge.png', data: png(2), mime: 'image/png' }])).toEqual([{ path: 'badge.png', replaced: true }]);
    const badge = (await listFiles()).find((f) => f.path === 'made/badge.png')!;
    expect(badge).toMatchObject({ kind: 'image', bytes: 5, previous: { by: 'model' } });
    expect([...new Uint8Array(await (await readBytes(badge.id, 'previous'))!.arrayBuffer())].at(-1)).toBe(1);
    // As on a disk: text over an image makes a text file, bytes over a text an image (same ids)
    expect(await saveInWorkDir(c, [{ path: 'badge.png', text: 'x' }, { path: 'out.txt', data: png(3), mime: 'image/png' }])).toEqual([
      { path: 'badge.png', replaced: true },
      { path: 'out.txt', replaced: true }
    ]);
    const now = await listFiles();
    expect(now.find((f) => f.path === 'made/badge.png')).toMatchObject({ id: badge.id, kind: 'text', mime: 'text/plain', bytes: 1 });
    expect(await readText(badge.id)).toBe('x');
    expect(now.find((f) => f.path === 'made/out.txt')).toMatchObject({ kind: 'image', mime: 'image/png', bytes: 5 });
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

  it('refuses a move or a folder rename that would make a path too deep or too long, moving nothing', async () => {
    const name = `${'n'.repeat(100)}.md`;
    await make({ id: 'h', path: `top/${name}`, origin: { kind: 'made' }, text: 'x', by: 'model' });
    const deep = `${'d'.repeat(60)}/${'e'.repeat(60)}/`;
    // The toast that says why
    vi.stubGlobal('window', globalThis);
    try {
      await moveItems(['h'], deep);
      expect(toast.value?.text).toContain(`${deep}${name}`);
      expect((await getFile('h'))!.path).toBe(`top/${name}`);
      expect(await renameFolder('top/', deep)).toBe(false);
      expect((await getFile('h'))!.path).toBe(`top/${name}`);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(await renameFolder('top/', 'short/')).toBe(true);
    expect((await getFile('h'))!.path).toBe(`short/${name}`);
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

describe('pages\' own files (the page API)', () => {
  it('gives the page API only to a page the user shows, and only with the setting on as it is shown', async () => {
    await make({ id: 'p', path: 'site/index.html', origin: { kind: 'made' }, text: '<p>hi</p>', by: 'user' });
    await refreshFiles();
    const page = (await getFile('p'))!;
    expect((await pageOf(page)).api).toBeUndefined();
    await saveSettings({ pageApi: true });
    try {
      expect((await pageOf(page)).api?.files).toBeDefined();
      expect((await pageOf(page)).api?.completions).toBeDefined();
      expect((await pageOf(page)).api?.models).toBeDefined();
      // A page a model tries
      expect((await pageOf(page, 'site/')).api).toBeUndefined();
    } finally {
      await saveSettings({ pageApi: false });
    }
  });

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
    // An AGENTS.md, which every chat in its folder is sent with, changes only by the user's hand
    for (const agents of ['AGENTS.md', 'docs/agents.md', 'AGENTS']) await expect(api.write(agents, 'x')).rejects.toThrow(/AGENTS\.md/);
    await expect(api.read('../other/secret.txt')).rejects.toThrow();
    expect(await api.read('nothing.txt')).toBeNull();
  });
});
