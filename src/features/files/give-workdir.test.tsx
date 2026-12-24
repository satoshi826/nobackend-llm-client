// @vitest-environment jsdom
// A chat's working folder given by the user: to a chat that has none (yet, or since its folder was deleted), never to a
// temporary chat, and taken off a new chat before it is sent; chosen among the Files tab's folders, the most recently
// used first, or made new in the chooser; and a folder of the Files tab lists the chats working in it
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { makeFolder, removeFolders } from '../../lib/db/files';
import { folderPath, resetCatalog } from '../../lib/db/catalog';
import { db, type Conversation } from '../../lib/db/schema';
import { putConversation } from '../../lib/db/repo';
import { conversations, newChat } from '../../state/conversations';
import { currentId, isDraft, startNewChat } from '../../state/screen/open';
import { loadLaterData } from '../../state/lifecycle';
import { toast } from '../../state/toast';
import { chatsInFolder, dropWorkDir, giveWorkDir, shownWorkDir, workDirChoices } from './state';
import { FolderChooser, WorkDirControl } from './components/WorkDir';
import { FolderChats } from './filer/FolderChats';

const conv = (id: string, extra: Partial<Conversation> = {}): Conversation => ({ id, title: id, createdAt: 1, updatedAt: 1, currentLeafId: null, providerId: 'p', modelId: 'm', pinned: 0, tags: [], ...extra });

/** Save conversations, and hold them in memory as the app does */
async function keep(...list: Conversation[]) {
  for (const c of list) if (!c.temporary) await putConversation(c);
  conversations.value = list;
}
const live = (id: string) => conversations.value.find((c) => c.id === id)!;

const box = document.createElement('div');
document.body.append(box);
/** Until what a press started has come to what is expected, however busy the machine */
const until = (expected: () => void) => act(() => vi.waitFor(expected));

class NoObserver {
  observe() {}
  disconnect() {}
  unobserve() {}
}
beforeAll(async () => {
  vi.stubGlobal('IntersectionObserver', NoObserver);
  // The files feature's loader (the catalog): until it has run, a folder is not told from one deleted
  await loadLaterData();
});

beforeEach(async () => {
  await Promise.all(db().tables.map((t) => t.clear()));
  resetCatalog();
  conversations.value = [];
  startNewChat();
});
afterEach(async () => {
  await act(() => render(null, box));
  vi.useRealTimers();
});

describe('giving a chat its working folder', () => {
  it('gives an existing folder to a chat that has none, and never another once it has one', async () => {
    await makeFolder('notes/');
    await makeFolder('site/');
    await keep(conv('c'));
    expect(shownWorkDir(live('c'))).toEqual({ kind: 'none' });
    expect(await giveWorkDir(live('c'), 'notes/')).toBe(true);
    expect(shownWorkDir(live('c'))).toEqual({ kind: 'folder', path: 'notes/' });
    expect(await giveWorkDir(live('c'), 'site/')).toBe(false);
    expect(folderPath(live('c').workDirId)).toBe('notes/');
  });

  it('refuses a temporary chat, and a folder that is not there', async () => {
    await makeFolder('notes/');
    await keep(conv('t', { temporary: true }), conv('c'));
    expect(await giveWorkDir(live('t'), 'notes/')).toBe(false);
    expect(live('t').workDirId).toBeUndefined();
    expect(await giveWorkDir(live('c'), 'gone/')).toBe(false);
    expect(live('c').workDirId).toBeUndefined();
  });

  it('gives one to a new chat not saved yet, which stays a draft', async () => {
    await makeFolder('notes/');
    newChat.value = { ...newChat.value, temporary: undefined, workDirId: undefined };
    expect(await giveWorkDir(newChat.value, 'notes/')).toBe(true);
    expect(folderPath(newChat.value.workDirId)).toBe('notes/');
    expect(isDraft.value).toBe(true);
    expect(conversations.value).toEqual([]);
  });

  it('takes the folder off a new chat not sent yet, at the mark beside it, so another can be given; never off a saved chat', async () => {
    await makeFolder('notes/');
    await makeFolder('site/');
    newChat.value = { ...newChat.value, temporary: undefined, workDirId: undefined };
    await giveWorkDir(newChat.value, 'notes/');
    await act(() => render(<WorkDirControl conv={newChat.value} />, box));
    const remove = () => box.querySelector<HTMLButtonElement>('button[aria-label="作業フォルダを外す"]');
    await act(() => remove()!.click());
    expect(newChat.value.workDirId).toBeUndefined();
    expect(await giveWorkDir(newChat.value, 'site/')).toBe(true);
    expect(folderPath(newChat.value.workDirId)).toBe('site/');

    await keep(conv('c'));
    await giveWorkDir(live('c'), 'notes/');
    await act(() => render(<WorkDirControl conv={live('c')} />, box));
    expect(remove()).toBeNull();
    expect(dropWorkDir(live('c'))).toBe(false);
    expect(folderPath(live('c').workDirId)).toBe('notes/');
  });

  it('sees a chat whose folder was deleted as having none, said so, and lets it be given one again', async () => {
    await keep(conv('c', { workDirId: await makeFolder('old/') }));
    await makeFolder('new/');
    await removeFolders(['old/']);
    expect(shownWorkDir(live('c'))).toEqual({ kind: 'deleted' });
    expect(await giveWorkDir(live('c'), 'new/')).toBe(true);
    expect(shownWorkDir(live('c'))).toEqual({ kind: 'folder', path: 'new/' });
  });
});

/** The chooser's rows: their names, in order */
const rows = () => [...box.ownerDocument.querySelectorAll<HTMLButtonElement>('[role="dialog"] li button')].map((b) => b.querySelector('.truncate')?.textContent);
const dialog = () => box.ownerDocument.querySelector<HTMLElement>('[role="dialog"]');
async function type(field: HTMLInputElement, value: string) {
  await act(() => {
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('the folder chooser', () => {
  it('lists a new folder first, then the folders by path, the most recently used first (changed, or a chat in it was), searched by path', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1000);
    await makeFolder('archive/');
    vi.setSystemTime(2000);
    const site = await makeFolder('site/');
    vi.setSystemTime(3000);
    await makeFolder('archive/deep/');
    // A chat in site/ changed after the others: site/ was used last
    await keep(conv('c'), conv('s', { workDirId: site, updatedAt: 5000 }));
    expect(workDirChoices.value.map((f) => f.path)).toEqual(['site/', 'archive/deep/', 'archive/']);
    const onClose = vi.fn();
    await act(() => render(<FolderChooser conv={live('c')} onClose={onClose} />, box));
    expect(rows()).toEqual(['新しいフォルダ', 'site', 'archive/deep', 'archive']);
    await type(dialog()!.querySelector('input')!, 'DEEP');
    expect(rows()).toEqual(['新しいフォルダ', 'archive/deep']);
    // A folder picked is the chat's, and the chooser closes
    await act(() => [...dialog()!.querySelectorAll<HTMLButtonElement>('li button')][1]!.click());
    await until(() => expect(onClose).toHaveBeenCalled());
    expect(shownWorkDir(live('c'))).toEqual({ kind: 'folder', path: 'archive/deep/' });
  });

  it('makes a new folder at the top of the Files tab from a name typed in place, and gives it to the chat; a name in use is refused as the Files tab refuses it', async () => {
    await makeFolder('notes/');
    await keep(conv('c'));
    const onClose = vi.fn();
    await act(() => render(<FolderChooser conv={live('c')} onClose={onClose} />, box));
    // What was searched for is the name to start from
    await type(dialog()!.querySelector('input')!, 'notes');
    await act(() => dialog()!.querySelector<HTMLButtonElement>('li button')!.click());
    const name = dialog()!.querySelector<HTMLInputElement>('form input')!;
    expect(name.value).toBe('notes');
    await act(() => name.form!.requestSubmit());
    await until(() => expect(toast.value?.text).toBe('「notes/」はもうあります'));
    expect(onClose).not.toHaveBeenCalled();
    expect(live('c').workDirId).toBeUndefined();
    await type(name, 'travel');
    await act(() => name.form!.requestSubmit());
    await until(() => expect(onClose).toHaveBeenCalled());
    expect(shownWorkDir(live('c'))).toEqual({ kind: 'folder', path: 'travel/' });
  });
});

describe("a folder's chats", () => {
  it('are the chats working in it, the most recent first, a temporary one only while it is open', async () => {
    const notes = await makeFolder('notes/');
    await keep(conv('old', { workDirId: notes, updatedAt: 1 }), conv('new', { workDirId: notes, updatedAt: 3 }), conv('ghost', { workDirId: notes, updatedAt: 2, temporary: true }), conv('other'));
    expect(chatsInFolder('notes/', currentId.value).map((c) => c.id)).toEqual(['new', 'old']);
    currentId.value = 'ghost';
    expect(chatsInFolder('notes/', currentId.value).map((c) => c.id)).toEqual(['new', 'ghost', 'old']);
    expect(chatsInFolder('other/', currentId.value)).toEqual([]);
  });

  it('show the latest three, and all of them in the conversation chooser', async () => {
    const notes = await makeFolder('notes/');
    await keep(...[1, 2, 3, 4, 5].map((n) => conv(`chat ${n}`, { workDirId: notes, updatedAt: n })));
    await act(() => render(<FolderChats path="notes/" />, box));
    const chips = () => [...box.querySelectorAll('li button')].map((b) => b.textContent);
    expect(chips()).toEqual(['chat 5', 'chat 4', 'chat 3', 'このフォルダの会話5すべて（5 件）']);
    await act(() => [...box.querySelectorAll<HTMLButtonElement>('li button')].at(-1)!.click());
    expect(rows()).toEqual(['新しいチャット', 'chat 5', 'chat 4', 'chat 3', 'chat 2', 'chat 1']);
  });

  it('show nothing for a folder no chat works in, a single chat itself at any width, and "All" only on a phone while the latest fit', async () => {
    const notes = await makeFolder('notes/');
    await act(() => render(<FolderChats path="notes/" />, box));
    expect(box.querySelector('ul')).toBeNull();
    const only = conv('only', { workDirId: notes, updatedAt: 1 });
    await keep(only);
    await act(() => render(<FolderChats path="notes/" />, box));
    const items = () => [...box.querySelectorAll('li')];
    expect(items().map((li) => [li.textContent, li.className])).toEqual([['only', 'max-w-48 min-w-0']]);
    await keep(only, conv('second', { workDirId: notes, updatedAt: 2 }));
    await act(() => render(<FolderChats path="notes/" />, box));
    expect(items().at(-1)!.className).toBe('sm:hidden');
  });
});
