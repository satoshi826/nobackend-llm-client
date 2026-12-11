// Telling the user what needs them while the app is behind other windows: the badge and notifications
import type { Page } from 'playwright';
import { addVenice, type Flow, send, settled, until } from './helpers.ts';

/** What the app asked of the stand-ins below */
interface Told {
  via: 'sw' | 'page';
  title: string;
  body?: string;
  tag?: string;
}

declare global {
  interface Window {
    /** The stand-ins for the browser's notifications and badge, and the page put behind other windows (notifications) */
    notify_?: {
      permission: NotificationPermission;
      /** What the browser answers when asked for permission */
      answer: NotificationPermission;
      told: Told[];
      badges: number[];
      hide(hidden: boolean): void;
    };
  }
}

/**
 * Stands in for the browser's notifications (from the page and from the Service Worker) and the app badge, recording
 * what the app asks of them, and lets the flow put the page behind other windows (hidden and not focused)
 */
function standIns() {
  let hidden = false;
  const state: NonNullable<Window['notify_']> = {
    permission: 'default',
    answer: 'granted',
    told: [],
    badges: [],
    hide(h) {
      hidden = h;
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event(h ? 'blur' : 'focus'));
    }
  };
  window.notify_ = state;
  Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
  Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => hidden });
  Document.prototype.hasFocus = () => !hidden;
  Object.defineProperty(navigator, 'setAppBadge', { configurable: true, value: async (n = 0) => void state.badges.push(n) });
  Object.defineProperty(navigator, 'clearAppBadge', { configurable: true, value: async () => void state.badges.push(0) });
  class StandIn {
    static get permission() {
      return state.permission;
    }
    static async requestPermission() {
      state.permission = state.answer;
      return state.answer;
    }
    constructor(title: string, o?: NotificationOptions) {
      state.told.push({ via: 'page', title, body: o?.body, tag: o?.tag });
    }
    close() {}
  }
  Object.defineProperty(window, 'Notification', { configurable: true, writable: true, value: StandIn });
  if (typeof ServiceWorkerRegistration !== 'undefined') {
    ServiceWorkerRegistration.prototype.showNotification = async (title, o) => void state.told.push({ via: 'sw', title, body: o?.body, tag: o?.tag });
    ServiceWorkerRegistration.prototype.getNotifications = async () => [];
  }
}

const told = (page: Page) => page.evaluate(() => window.notify_?.told ?? []);
const badge = (page: Page) => page.evaluate(() => window.notify_?.badges.at(-1));
const hide = (page: Page, hidden: boolean) => page.evaluate((h) => window.notify_?.hide(h), hidden);

export const notifications: Flow = {
  name: 'notifications',
  label:
    'Settings → Chat: turning notifications on asks the browser, says so when it blocks them and stays off, and turns on once it grants them → with the page behind other windows, an answer that finishes is told by a notification with the chat\'s title and counted on the badge → in a new chat, a tool waiting for approval is told and counted too → back in front, the open chat is seen and the badge counts one → a click on the notification (passed on by the Service Worker) opens the first chat, and the badge clears',
  async run({ page, url, a11y, shot }) {
    await page.addInitScript(standIns);
    await page.goto(url);
    await addVenice(page);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('tab', { name: 'Chat', exact: true }).click();
    const toggle = page.getByRole('switch', { name: /^Notify me while the app is in the background/ });
    await page.evaluate(() => window.notify_ && (window.notify_.answer = 'denied'));
    await toggle.click();
    await page.getByText('Your browser blocks notifications here.').waitFor();
    if (await toggle.isChecked()) throw new Error('Notifications turned on though the browser blocked them');
    await shot('notifications blocked');
    // Allowed in the site's settings, then turned on
    await page.evaluate(() => window.notify_ && Object.assign(window.notify_, { permission: 'default', answer: 'granted' }));
    await toggle.click();
    await until('notifications to turn on', () => toggle.isChecked());
    await page.getByText('Nothing arrives once the app is closed.').waitFor();
    await a11y('notifications on');
    await shot('notifications on');
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close' }).click();

    // Behind other windows: the answer is told when it finishes
    await hide(page, true);
    await send(page, '通知のテスト');
    await settled(page);
    const first = await until('the conversation to have an address', () => /^#\/c\/(.+)$/.exec(new URL(page.url()).hash)?.[1]);
    await until('the finished answer to be told', async () => (await told(page)).length === 1);
    const [done] = await told(page);
    if (done?.title !== 'Answer finished' || done.body !== '通知のテスト' || done.tag !== `conversation:${first}`) throw new Error(`The finished answer was told as ${JSON.stringify(done)}`);
    if ((await badge(page)) !== 1) throw new Error(`The badge shows ${await badge(page)}, not 1`);

    // A new chat whose tool waits for approval
    await page.getByRole('button', { name: 'New chat' }).click();
    await send(page, '計算して');
    const approval = page.getByRole('group', { name: 'Confirm tool run' });
    await approval.getByRole('button', { name: 'Run', exact: true }).waitFor();
    await until('the approval to be told', async () => (await told(page)).length === 2);
    const asked = (await told(page))[1];
    if (asked?.title !== 'Waiting for your approval' || asked.body !== '計算して' || asked.tag === done.tag) throw new Error(`The approval was told as ${JSON.stringify(asked)}`);
    await until('the badge to count two chats', async () => (await badge(page)) === 2);

    // Back in front, on the chat that asks: it is seen; the answer it then finishes is not told
    await hide(page, false);
    await until('the badge to count one chat', async () => (await badge(page)) === 1);
    await approval.getByRole('button', { name: 'Run', exact: true }).click();
    await settled(page);
    if ((await told(page)).length !== 2) throw new Error('An answer finished in front of the user was told');

    // The first notification clicked: the Service Worker brings the window forward and asks it to open that chat
    await page.evaluate((id) => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'open-conversation', id } })), first);
    await page.locator('[data-message-id]').filter({ hasText: '通知のテスト' }).first().waitFor();
    await until('the badge to clear', async () => (await badge(page)) === 0);
  }
};
