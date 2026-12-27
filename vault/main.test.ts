// @vitest-environment jsdom
// The vault's page when the browser's storage refuses: each action says so in its own row and can be tried again, what
// was typed stays, and no key is in what is told or logged.
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { VAULT_PROTOCOL } from '../src/lib/vault/protocol';
import { fakeStorage } from '../src/test-fakes';

const KEY = 'tvly-SECRET';
const REFUSED = /^Couldn’t use the browser’s storage\./;
const logged = vi.fn();

/** The page, opened anew */
async function open(query: string) {
  vi.resetModules();
  history.replaceState(null, '', `?lang=en&${query}`);
  document.body.innerHTML = '<div id="root"></div>';
  await import('./main');
}
const openKey = () => open('view=keys&provider=tavily');
/** The button in the page's rows, the last of that name: that of a confirmation comes after the one that opened it */
const button = (name: string) => {
  const found = [...document.querySelectorAll('button')].filter((b) => b.textContent === name).at(-1);
  if (!found) throw new Error(`No button "${name}"`);
  return found;
};
const press = async (name: string) => (await vi.waitFor(() => button(name))).click();
const field = () => {
  const el = document.querySelector('input');
  if (!el) throw new Error('No field for the key');
  return el;
};
async function save(key: string) {
  const el = await vi.waitFor(field);
  el.value = key;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  await press('Check and save');
}
const told = (text: string) => vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toBe(text));
/** The row that says the storage refused, with the button there to press again */
const refusedIn = (name: string) =>
  vi.waitFor(() => {
    const error = document.querySelector('.err');
    expect(error?.textContent).toMatch(REFUSED);
    expect(error?.closest('.item')?.contains(button(name))).toBe(true);
    expect(button(name).disabled).toBe(false);
  });
/** The storage refuses these, with an error that holds the key, as none should be trusted not to */
const refuse = (...methods: ('get' | 'getAll' | 'put' | 'delete' | 'clear')[]) =>
  methods.map((m) => vi.spyOn(IDBObjectStore.prototype, m).mockImplementation(refusal));
const refusal = () => {
  throw new DOMException(`No room for ${KEY}`, 'QuotaExceededError');
};

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('localStorage', fakeStorage());
  vi.stubGlobal('BroadcastChannel', undefined);
  vi.stubGlobal('ResizeObserver', class { observe() {} });
  // In the app's page, on the same origin
  vi.stubGlobal('parent', { location, postMessage: () => {} });
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, m).mockImplementation(logged);
});
afterEach(async () => {
  expect(logged).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  // After a change the page still reads each key's status for the app: read once more, that has ended, and does not meet
  // what the next test refuses
  await (await import('./store')).statusMessage();
  vi.unstubAllGlobals();
});

it('says that a key was not saved, keeps it in the field, and saves it when pressed again', async () => {
  await openKey();
  const refusals = refuse('put');
  await save(KEY);
  await refusedIn('Check and save');
  expect(field().value).toBe(KEY);
  expect(document.body.textContent).not.toContain(KEY);
  for (const r of refusals) r.mockRestore();
  await press('Check and save');
  await told('Key saved.');
  expect(document.querySelector('.err')).toBeNull();
  expect(field().value).toBe('');
});

it('says so when the browser takes the key and refuses it as the write ends, as on a full disk', async () => {
  await openKey();
  const put = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, v: unknown) {
    const req = put.call(this, v);
    req.addEventListener('success', () => this.transaction.abort());
    return req;
  });
  await save(KEY);
  await refusedIn('Check and save');
  expect(field().value).toBe(KEY);
});

it('says that a key was not deleted, with the confirmation still open', async () => {
  await openKey();
  await save(KEY);
  await told('Key saved.');
  const refusals = refuse('delete');
  await press('Delete');
  await vi.waitFor(() => button('Cancel'));
  await press('Delete');
  await refusedIn('Delete');
  button('Cancel');
  for (const r of refusals) r.mockRestore();
  await press('Delete');
  await told('Key deleted.');
});

it('says that a key cannot be shown, and shows it when asked again', async () => {
  await openKey();
  await save(KEY);
  await told('Key saved.');
  vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementationOnce(refusal);
  await press('Show');
  await refusedIn('Show');
  await press('Show');
  await vi.waitFor(() => expect(document.querySelector('.secret')?.textContent).toBe(KEY));
  expect(document.querySelector('.err')).toBeNull();
});

it('says that the keys were not all deleted', async () => {
  await open('view=clear');
  const refusals = refuse('clear');
  await press('Delete all keys');
  await press('Delete all keys');
  await refusedIn('Delete all keys');
  for (const r of refusals) r.mockRestore();
  await press('Delete all keys');
  await told('Deleted all keys.');
});

it('says so as it opens when the keys cannot be read, with the form there', async () => {
  refuse('get', 'getAll');
  await openKey();
  await refusedIn('Check and save');
  // Nor saved: the same words, once
  await save(KEY);
  await refusedIn('Check and save');
  expect(document.querySelectorAll('.err')).toHaveLength(1);
  expect(field().value).toBe(KEY);
});

it('tells the app that the keys cannot be read, instead of leaving it without an answer', async () => {
  refuse('get', 'getAll');
  await open('view=transport&start=1');
  const { port1, port2 } = new MessageChannel();
  const answer = new Promise((resolve) => (port1.onmessage = (e) => resolve(e.data)));
  const e = new MessageEvent('message', { data: { type: 'connect', protocol: VAULT_PROTOCOL }, origin: location.origin, ports: [port2] });
  dispatchEvent(e);
  expect(await answer).toEqual({ type: 'unreadable' });
  port1.close();
});

it('answers only the app: not a page of another origin, nor a sandboxed frame, whose origin is null', async () => {
  await open('view=transport');
  const answers = (origin: string) => {
    const { port1, port2 } = new MessageChannel();
    const heard = vi.fn();
    port1.onmessage = heard;
    dispatchEvent(new MessageEvent('message', { data: { type: 'connect', protocol: VAULT_PROTOCOL }, origin, ports: [port2] }));
    port1.postMessage({ type: 'status' });
    return { heard, close: () => port1.close() };
  };
  const others = ['https://evil.example', 'null', `${location.origin}.evil.example`].map(answers);
  const app = answers(location.origin);
  await vi.waitFor(() => expect(app.heard).toHaveBeenCalled());
  for (const o of others) expect(o.heard).not.toHaveBeenCalled();
  for (const o of [app, ...others]) o.close();
});
