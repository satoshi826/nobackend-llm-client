// Telling the user that something needs them while the app is not in front: an answer that ended, a tool call waiting
// for approval, a question of the model's (ask_user). The app's icon counts the conversations with such an event not seen yet (the badge, where the browser
// shows one); a notification, turned on in Settings → Chat, says what happened. Only while the app runs (a tab in the
// background, a window minimized): there is no server and no push
import { effect, signal } from '@preact/signals';
import { platform } from '#platform';
import type { Conversation, MessageRecord } from '../lib/db/schema';
import { fieldsOf, stringOf } from '../lib/parse';
import { conversations, currentId, openConversation } from './conversations';
import { vaultState } from './keys';
import { saveSettings, settings } from './settings';
import { t } from './messages';

export type Attention = 'done' | 'error' | 'limit' | 'approval' | 'question';

/** What an answer that ended asks of the user: nothing when the user stopped it */
export function attentionOf(answer: Pick<MessageRecord, 'status' | 'meta'>): Attention | null {
  if (answer.status === 'error') return 'error';
  if (answer.status !== 'done') return null;
  return answer.meta?.finishReason === 'limit' ? 'limit' : 'done';
}

/** The user is looking at the app: its page shown and its window focused (tests run without a page) */
const inFront = () => typeof document === 'undefined' || (document.visibilityState === 'visible' && document.hasFocus());

/** Conversations with an event the user has not seen yet */
export const unseen = signal<ReadonlySet<string>>(new Set());

/** Something in a conversation needs the user: counted, and told when notifications are on, only while the app is not in front */
export function attend(convId: string, what: Attention) {
  if (inFront()) return;
  unseen.value = new Set(unseen.value).add(convId);
  if (settings.value.notifications && canNotify() && Notification.permission === 'granted') void notify(convId, what);
}

/**
 * What a notification says: what happened, and in which conversation, by its title; no title while a passphrase is
 * set (a lock screen may show it) nor a temporary chat's, and never what was written
 */
export function noticeOf(what: Attention, conv: Pick<Conversation, 'title' | 'temporary'> | undefined, passphrase: boolean): { title: string; body: string } {
  return { title: t(`attention.${what}`), body: conv && !conv.temporary && !passphrase ? conv.title : '' };
}

/** One notification per conversation: a newer one replaces it */
const tagOf = (convId: string) => `conversation:${convId}`;

/** Through the Service Worker where there is one (Android shows no other), else from the page */
async function notify(convId: string, what: Attention) {
  const { title, body } = noticeOf(what, conversations.value.find((c) => c.id === convId), vaultState.value.hasPassphrase);
  const options = { body, tag: tagOf(convId), data: { conversationId: convId }, icon: `${import.meta.env.BASE_URL}icon-192.png` };
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
    if (reg) return await reg.showNotification(title, options);
    const n = new Notification(title, options);
    n.onclick = () => {
      window.focus();
      n.close();
      open(convId);
    };
  } catch (e) {
    console.warn('Could not show a notification', e);
  }
}

/** The notification of a conversation the user has now seen goes */
async function unnotify(convId: string) {
  const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
  for (const n of (await reg?.getNotifications({ tag: tagOf(convId) })) ?? []) n.close();
}

/** The open conversation is seen once the app is in front */
function look() {
  const id = currentId.peek();
  if (!id || !unseen.peek().has(id) || !inFront()) return;
  const next = new Set(unseen.peek());
  next.delete(id);
  unseen.value = next;
  void unnotify(id).catch(() => {});
}

function open(convId: string) {
  if (conversations.value.some((c) => c.id === convId)) void openConversation(convId);
}

/** A message from the Service Worker asking to open a conversation (a notification was clicked): its id */
export function openRequestOf(data: unknown): string | undefined {
  const f = fieldsOf(data);
  return f.type === 'open-conversation' ? stringOf(f.id) : undefined;
}

/** Notifications can be shown here: the browser has them (iOS only in an app added to the Home Screen) */
export const canNotify = () => platform.notifications && typeof Notification !== 'undefined';

/**
 * Turn notifications on or off; on asks the browser's permission first (called from the user's press, which the
 * browser requires). What the browser answered: notifications stay off unless it granted them
 */
export async function setNotifications(on: boolean): Promise<NotificationPermission> {
  const permission = on && Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
  await saveSettings({ notifications: on && permission === 'granted' });
  return permission;
}

effect(() => {
  void currentId.value;
  look();
});

// The badge counts the conversations not seen (cleared at start: what an earlier visit left there is gone)
effect(() => {
  const n = unseen.value.size;
  if (typeof navigator === 'undefined' || !('setAppBadge' in navigator)) return;
  void (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
});

// A conversation deleted (or a temporary chat left) is not counted
effect(() => {
  const ids = new Set(conversations.value.map((c) => c.id));
  const u = unseen.peek();
  if ([...u].some((id) => !ids.has(id))) unseen.value = new Set([...u].filter((id) => ids.has(id)));
});

if (typeof window !== 'undefined') {
  document.addEventListener('visibilitychange', look);
  window.addEventListener('focus', look);
  if ('serviceWorker' in navigator)
    navigator.serviceWorker.addEventListener('message', (e) => {
      const id = openRequestOf(e.data);
      if (id) open(id);
    });
}
