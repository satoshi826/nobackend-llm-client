// The file manager in the main area (#/files…), and a file's address (#/f/<id>: the file in the preview over its folder)
import { signal } from '@preact/signals';
import { catalogFile, ensureCatalog } from '../../../../lib/db/catalog';
import { cleanFolderName, folderOf } from '../../../../lib/paths';
import { getSetting, setSetting } from '../../../../lib/db/repo';
import { mainView, sidebarOpen, sidebarTab } from '../../../../state/screen/ui';
import { openPreview } from '../../../../state/screen/preview';
import { pushHash, registerRoute, setHash } from '../../../../state/screen/router';
import { nav, swap, type Toward } from '../../../../state/screen/motion';
import { fieldsOf, isOneOf } from '../../../../lib/parse';

/** What the Files tab lists: everything (by folder), a type, or the trash (trash: Recently deleted) */
export type FilerView = 'all' | 'text' | 'image' | 'other' | 'document' | 'upload' | 'trash';
const FILER_LAYOUTS = ['grid', 'list'] as const;
const FILER_SORTS = ['updated', 'name', 'type', 'size'] as const;
const FILER_ORDERS = ['asc', 'desc'] as const;
export type FilerSort = (typeof FILER_SORTS)[number];
export type FilerOrder = (typeof FILER_ORDERS)[number];
export interface FilerPrefs {
  layout: (typeof FILER_LAYOUTS)[number];
  sort: FilerSort;
  order: FilerOrder;
}
const DEFAULT_PREFS: FilerPrefs = { layout: 'grid', sort: 'updated', order: 'desc' };

/** The preferences as stored, each missing or unknown one as its default */
function filerPrefsOf(v: unknown): FilerPrefs {
  const f = fieldsOf(v);
  const d = DEFAULT_PREFS;
  return {
    layout: isOneOf(FILER_LAYOUTS, f.layout) ? f.layout : d.layout,
    sort: isOneOf(FILER_SORTS, f.sort) ? f.sort : d.sort,
    order: isOneOf(FILER_ORDERS, f.order) ? f.order : d.order
  };
}

export const filerView = signal<FilerView>('all');
/** Only items made in / attached to this conversation */
export const filerConversation = signal<string | null>(null);
/** The folder open ('todo-app/'; null is the top) */
export const filerFolder = signal<string | null>(null);
export const filerQuery = signal('');
export const filerPrefs = signal(DEFAULT_PREFS);

const PREFS_KEY = 'ui:filer';
let prefsLoaded = false;
export async function loadFilerPrefs() {
  if (prefsLoaded) return;
  prefsLoaded = true;
  filerPrefs.value = await getSetting(PREFS_KEY, filerPrefsOf);
}
export async function setFilerPrefs(patch: Partial<FilerPrefs>) {
  filerPrefs.value = { ...filerPrefs.value, ...patch };
  await setSetting(PREFS_KEY, filerPrefs.value);
}

const FILER_VIEWS: FilerView[] = ['all', 'text', 'image', 'other', 'document', 'upload', 'trash'];

/**
 * The Files tab in one of its three ways of showing things: by type (view), by chat (conversationId), or by folder
 * (view 'all', no chat; folder null is the top). Choosing one leaves the others. A new place is pushed onto the
 * browser's history, so Back returns to where this was. It moves as its relation to what was shown says
 * (docs/design-system.md "Motion"): into a folder in it or up to one above it goes in or back (nav); any other place,
 * and the Files tab from the chat, takes the shown one's place (swap), from `toward` (where it is in the list it was
 * chosen in). The place already shown stays as it is (the phone's drawer it was chosen in closes)
 */
export function openFiler(view: FilerView, conversationId: string | null, folder: string | null, toward: Toward = null) {
  const update = () => {
    showFiler(view, conversationId, folder);
    pushHash(filerHash());
  };
  if (mainView.peek().kind !== 'files') return swap('right', 'main', update);
  const from = { view: filerView.peek(), conversationId: filerConversation.peek(), folder: filerFolder.peek() };
  if (view === from.view && conversationId === from.conversationId && folder === from.folder) return void (sidebarOpen.value = false);
  const byFolder = (v: FilerView, c: string | null) => v === 'all' && !c;
  if (!byFolder(from.view, from.conversationId) || !byFolder(view, conversationId)) return swap(toward, 'main', update);
  if (inside(folder, from.folder)) return nav('forward', 'main', update);
  if (inside(from.folder, folder)) return nav('back', 'main', update);
  swap(toward, 'main', update);
}

/** Whether folder a is inside folder b (null: the top) */
const inside = (a: string | null, b: string | null) => a !== null && (b === null || (a !== b && a.startsWith(b)));

function showFiler(view: FilerView, conversationId: string | null, folder: string | null) {
  filerView.value = view;
  filerConversation.value = conversationId;
  filerFolder.value = folder;
  mainView.value = { kind: 'files' };
  sidebarTab.value = 'files';
  sidebarOpen.value = false;
}

/**
 * The sidebar's Files tab chosen: the file manager as it was left. The sidebar stays open (on a phone it is a drawer),
 * as it does when the chats tab is chosen: picking a tab is not picking a place yet
 */
export function selectFilesTab() {
  mainView.value = { kind: 'files' };
  sidebarTab.value = 'files';
  pushHash(filerHash());
}

/** The hash of what the Files tab shows ('#/files/todo-app/js/', '#/files?type=text', '#/files?chat=<id>'), so a reload reopens it */
const filerHash = () => {
  if (filerConversation.value) return `#/files?chat=${encodeURIComponent(filerConversation.value)}`;
  if (filerView.value !== 'all') return `#/files?type=${filerView.value}`;
  const f = filerFolder.value;
  return f ? `#/files/${f.split('/').map(encodeURIComponent).join('/')}` : '#/files';
};

/** A chat opened from the Files tab (a conversation, or a new one): it takes the Files tab's place, from the side the sidebar's Chats tab is on */
export function openChat(open: () => unknown) {
  swap('left', 'main', open);
}

/** Open a folder (null: the top); toward: where it is from the one shown, in the list it was chosen in */
export function openFolder(folder: string | null, toward: Toward = null) {
  openFiler('all', null, folder, toward);
}

/** Show what a hash names (a reload, Back, a link), and write the hash back in its own form (starting clears it) */
function restoreFiler(view: FilerView, conversationId: string | null, folder: string | null) {
  showFiler(view, conversationId, folder);
  setHash(filerHash());
}

registerRoute({
  pattern: /^#\/files\/?(?:\?(type|chat)=([^&]*))?$/,
  // The value is there whenever the key is
  open: ([, key, value = '']) => {
    if (key === 'type' && isOneOf(FILER_VIEWS, value)) restoreFiler(value, null, null);
    else if (key === 'chat') restoreFiler('all', decodeURIComponent(value), null);
    else restoreFiler('all', null, null);
  }
});
registerRoute({
  pattern: /^#\/files\/(.+\/)$/,
  open: ([, path = '']) => {
    let folder: string;
    try {
      folder = path.split('/').map(decodeURIComponent).join('/');
    } catch {
      return restoreFiler('all', null, null);
    }
    restoreFiler('all', null, cleanFolderName(folder) || null);
  }
});
// A file's address, loaded or reached by Forward: its folder in the Files tab, with the file in the preview over it
registerRoute({
  pattern: /^#\/f\/([\w-]+)$/,
  open: async ([, id = '']) => {
    await ensureCatalog();
    const f = catalogFile(id);
    if (!f) return;
    restoreFiler('all', null, folderOf(f.path) || null);
    openPreview([{ fileId: f.id }]);
  }
});
