// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attend, attentionOf, noticeOf, openRequestOf, setNotifications, unseen } from './attention';
import { conversations, currentId } from './conversations';
import { EMPTY_VAULT_STATE } from '../lib/keys/accounts';
import { vaultState } from './keys';
import { DEFAULT_SETTINGS, settings } from './settings';
import { endRun } from './runs';
import type { Conversation } from '../lib/db/schema';

const conv = (id: string, extra: Partial<Conversation> = {}): Conversation => ({ id, title: `Title ${id}`, createdAt: 0, updatedAt: 0, currentLeafId: null, providerId: 'p', modelId: 'm', pinned: 0, tags: [], ...extra });

let visible = true;
let focused = true;
/** The app comes to the front or goes behind, as the browser tells it */
function front(on: boolean) {
  visible = on;
  focused = on;
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event(on ? 'focus' : 'blur'));
}

const badge = vi.fn<(n: number) => Promise<void>>(async () => {});
const shown: { title: string; options?: NotificationOptions }[] = [];
class FakeNotification {
  static permission: NotificationPermission = 'granted';
  static requestPermission = vi.fn(async () => FakeNotification.permission);
  onclick: (() => void) | null = null;
  constructor(title: string, options?: NotificationOptions) {
    shown.push({ title, options });
  }
  close() {}
}

beforeEach(() => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (visible ? 'visible' : 'hidden') });
  document.hasFocus = () => focused;
  Object.defineProperty(navigator, 'setAppBadge', { configurable: true, value: badge });
  Object.defineProperty(navigator, 'clearAppBadge', { configurable: true, value: () => badge(0) });
  vi.stubGlobal('Notification', FakeNotification);
  FakeNotification.permission = 'granted';
  settings.value = { ...DEFAULT_SETTINGS, notifications: true };
  vaultState.value = EMPTY_VAULT_STATE;
  conversations.value = [conv('a'), conv('b'), conv('t', { temporary: true })];
  currentId.value = 'a';
  front(true);
  unseen.value = new Set();
  badge.mockClear();
  shown.length = 0;
});

afterEach(() => vi.unstubAllGlobals());

describe('what needs the user', () => {
  it('is an answer that ended on its own, with an error or at the tool limit, not one the user stopped', () => {
    expect(attentionOf({ status: 'done' })).toBe('done');
    expect(attentionOf({ status: 'error' })).toBe('error');
    expect(attentionOf({ status: 'done', meta: { finishReason: 'limit' } })).toBe('limit');
    expect(attentionOf({ status: 'aborted' })).toBeNull();
  });

  it('counts only while the app is hidden or its window is not focused', () => {
    attend('a', 'done');
    expect(unseen.value.size).toBe(0);
    expect(shown).toEqual([]);
    visible = true;
    focused = false;
    attend('a', 'approval');
    expect([...unseen.value]).toEqual(['a']);
    focused = true;
    visible = false;
    attend('b', 'done');
    expect([...unseen.value]).toEqual(['a', 'b']);
  });

  it('counts a run that ends with an answer through endRun, an approval and an answer once per conversation', () => {
    front(false);
    endRun('a', { status: 'aborted' });
    endRun('a');
    expect(unseen.value.size).toBe(0);
    attend('a', 'approval');
    endRun('a', { status: 'done' });
    expect([...unseen.value]).toEqual(['a']);
    expect(badge).toHaveBeenLastCalledWith(1);
  });
});

describe('the badge', () => {
  it('shows the number of conversations not seen, and each goes once the app is in front on it', () => {
    front(false);
    attend('a', 'done');
    attend('b', 'approval');
    expect(badge).toHaveBeenLastCalledWith(2);
    // Back on a: only a is seen
    front(true);
    expect([...unseen.value]).toEqual(['b']);
    expect(badge).toHaveBeenLastCalledWith(1);
    currentId.value = 'b';
    expect(unseen.value.size).toBe(0);
    expect(badge).toHaveBeenLastCalledWith(0);
  });

  it('opening a conversation while the app is behind does not count it as seen', () => {
    front(false);
    attend('b', 'done');
    currentId.value = 'b';
    expect([...unseen.value]).toEqual(['b']);
  });

  it('drops a conversation that is deleted', () => {
    front(false);
    attend('b', 'done');
    conversations.value = [conv('a')];
    expect(unseen.value.size).toBe(0);
    expect(badge).toHaveBeenLastCalledWith(0);
  });
});

describe('notifications', () => {
  it('say what happened and the title, but no title with a passphrase or of a temporary chat', () => {
    expect(noticeOf('done', conv('a'), false)).toEqual({ title: '回答が終わりました', body: 'Title a' });
    expect(noticeOf('approval', conv('a'), false)).toEqual({ title: 'ツールの承認を待っています', body: 'Title a' });
    expect(noticeOf('error', conv('a'), true)).toEqual({ title: '回答がエラーで止まりました', body: '' });
    expect(noticeOf('limit', conv('t', { temporary: true }), false)).toEqual({ title: 'ツールを使える回数の上限で、回答が止まりました', body: '' });
  });

  it('are shown, one per conversation, only when turned on and granted', async () => {
    front(false);
    attend('a', 'done');
    await vi.waitFor(() => expect(shown).toHaveLength(1));
    expect(shown[0]).toMatchObject({ title: '回答が終わりました', options: { body: 'Title a', tag: 'conversation:a', data: { conversationId: 'a' } } });
    vaultState.value = { ...EMPTY_VAULT_STATE, hasPassphrase: true };
    attend('a', 'approval');
    await vi.waitFor(() => expect(shown).toHaveLength(2));
    expect(shown[1]).toMatchObject({ title: 'ツールの承認を待っています', options: { body: '', tag: 'conversation:a' } });
    settings.value = { ...settings.value, notifications: false };
    attend('b', 'done');
    settings.value = { ...settings.value, notifications: true };
    FakeNotification.permission = 'denied';
    attend('b', 'done');
    await new Promise((r) => setTimeout(r, 10));
    expect(shown).toHaveLength(2);
    expect(unseen.value.size).toBe(2);
  });

  it('turn on only when the browser grants them', async () => {
    settings.value = DEFAULT_SETTINGS;
    FakeNotification.permission = 'default';
    FakeNotification.requestPermission.mockResolvedValueOnce('denied');
    expect(await setNotifications(true)).toBe('denied');
    expect(settings.value.notifications).toBe(false);
    FakeNotification.requestPermission.mockResolvedValueOnce('granted');
    expect(await setNotifications(true)).toBe('granted');
    expect(settings.value.notifications).toBe(true);
    expect(await setNotifications(false)).toBe('default');
    expect(settings.value.notifications).toBe(false);
  });

  it('a click passed on by the Service Worker names the conversation to open', () => {
    expect(openRequestOf({ type: 'open-conversation', id: 'a' })).toBe('a');
    expect(openRequestOf({ type: 'open-conversation', id: 1 })).toBeUndefined();
    expect(openRequestOf({ type: 'other', id: 'a' })).toBeUndefined();
    expect(openRequestOf('open-conversation')).toBeUndefined();
  });
});
