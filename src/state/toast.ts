// What the app says for a moment, over whatever the screen shows: a toast, and the work it brings data back with
import { signal } from '@preact/signals';

/** settings: the settings tab where the user puts it right; shownIn: the conversation, or the file, whose own view says the same */
export interface Toast {
  text: string;
  kind: 'info' | 'error';
  settings?: string;
  shownIn?: string;
}
export const toast = signal<Toast | null>(null);

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function showToast(text: string, kind: Toast['kind'] = 'info', about: Pick<Toast, 'settings' | 'shownIn'> = {}) {
  toast.value = { text, kind, ...about };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = null), kind === 'error' ? 6000 : 3500);
}

/** Status shown over the app while it brings data back (a folder's copy or backup; empty when idle) */
export const dataWork = signal('');
