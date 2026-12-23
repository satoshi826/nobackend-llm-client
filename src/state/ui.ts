// Screen state (modals, toasts, sidebar)
import { computed, effect, signal } from '@preact/signals';

export type ModalName = 'settings' | 'models';
/** Core tabs, or the id of a tab a feature registered */
export type SettingsTab = 'connections' | 'chat' | 'appearance' | 'privacy' | 'about' | (string & {});

export const modal = signal<ModalName | null>(null);
/** Status shown over the app while it brings data back (a folder's copy or backup; empty when idle) */
export const dataWork = signal('');
/** What the main area shows: the chat, or a screen registered by a feature (e.g. { kind: 'files' }) */
export type MainViewState = { kind: string };
export const mainView = signal<MainViewState>({ kind: 'chat' });
/** Selected sidebar tab ('chats' or a feature's tab id) */
export const sidebarTab = signal('chats');
/** The settings tab shown: null opens on the list of tabs on a phone, and on the first tab elsewhere */
export const settingsTab = signal<SettingsTab | null>(null);
/** On a phone the sidebar is a drawer, opened over the screen (and, as the chat list, under it: state/router.ts) */
export const sidebarOpen = signal(false);
/** Widths where the sidebar is a drawer */
export const DRAWER_WIDTHS = '(max-width: 767px)';
// ---- The pane beside the chat (its actions: state/pane.ts) ----
/** Where the sheet stands on a phone: a bar over the input box, half the screen (the view), or the whole of it */
export type SheetStop = 'bar' | 'half' | 'full';

/** The file shown (null: closed), and whether it is being edited (a 3D model in the scene editor) */
export const pane = signal<{ fileId: string; editing?: boolean } | null>(null);
export const sheetStop = signal<SheetStop>('half');

/** The window's width, by the three layouts the pane takes: a phone's sheet, beside a folded sidebar, beside the sidebar */
function widthSignal() {
  const query = (q: string) => (typeof matchMedia === 'function' ? matchMedia(q) : null);
  const phone = query('(max-width: 767px)');
  const mid = query('(min-width: 768px) and (max-width: 1279px)');
  const read = () => (phone?.matches ? 'phone' : mid?.matches ? 'mid' : 'wide');
  const s = signal<'phone' | 'mid' | 'wide'>(read());
  const update = () => (s.value = read());
  phone?.addEventListener?.('change', update);
  mid?.addEventListener?.('change', update);
  return s;
}
export const layoutWidth = widthSignal();

/** Below 1280 px the sidebar folds while the pane is open, so the chat keeps its room: it then opens as a drawer */
export const sidebarFolded = computed(() => !!pane.value && layoutWidth.value === 'mid');

/** An edited message that could not be sent (no key yet, say): its edit box opens again with the text when it shows */
export const heldEdit = signal<{ messageId: string; text: string } | null>(null);
/** Signal to move focus to the input box (moves each time the value changes) */
export const composerFocus = signal(0);
/** A message of the open conversation's path to bring into view (its list does, then clears it) */
export const messageToSee = signal<string | null>(null);
/** The chat header's context panel (where the context goes, and compaction) is open */
export const contextPanelOpen = signal(false);
/** settings: the settings tab where the user puts it right; shownIn: the conversation whose own messages say the same */
export interface Toast {
  text: string;
  kind: 'info' | 'error';
  settings?: string;
  shownIn?: string;
}
export const toast = signal<Toast | null>(null);

/** Purpose of the model picker: change the conversation's model, or regenerate with another model */
export type ModelPickerTarget = { kind: 'conversation' } | { kind: 'regenerate'; assistantId: string };
export const modelPickerTarget = signal<ModelPickerTarget>({ kind: 'conversation' });

export function openModelPicker(target: ModelPickerTarget = { kind: 'conversation' }) {
  modelPickerTarget.value = target;
  modal.value = 'models';
}

/** Opens the settings at a tab, or without one where they start (see settingsTab) */
export function openSettings(tab: SettingsTab | null = null) {
  settingsTab.value = tab;
  modal.value = 'settings';
}

// What a toast says is put right in the settings: they open there
effect(() => {
  const tab = toast.value?.settings;
  if (tab) openSettings(tab);
});

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function showToast(text: string, kind: Toast['kind'] = 'info', about: Pick<Toast, 'settings' | 'shownIn'> = {}) {
  toast.value = { text, kind, ...about };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = null), kind === 'error' ? 6000 : 3500);
}
