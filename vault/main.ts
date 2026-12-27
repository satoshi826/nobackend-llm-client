// Key vault entry point. Embedded by the app in an iframe.
//   ?view=transport          … no UI. Relays send requests from the app (&start=1: the app starts, and this is its first page of the vault)
//   ?view=keys&provider=ID   … add, show, replace or delete the key of one provider
//   ?view=clear              … deleting all keys
// No dependencies. The DOM is built with createElement and textContent only (no innerHTML).
import { parseToVault, VAULT_PROTOCOL, type FromVaultView } from '../src/lib/vault/protocol';
import { isRecord } from '../src/lib/parse';
import { detectLang, formatList, getLang, setLang } from '../src/lib/i18n';
import { handle } from './core';
import { allowedHosts, clearAll, openAtStart, statusMessage, label as providerLabel, lastFour, onChange, remove, revealKey, saveKey, status } from './store';
import { ACCOUNT_IDS as PROVIDER_IDS, accountById } from '../src/lib/keys/accounts';
import './style.css';
import { h, pageRoot, trashIcon, type Child } from './dom';
import { t } from './messages';

// App origins allowed to embed us: the one given at build time (separate-origin hosting) and our own (same-origin hosting)
const appOrigin: unknown = import.meta.env.VITE_APP_ORIGIN;
const APP_ORIGINS: string[] = [
  ...(typeof appOrigin === 'string' ? appOrigin : '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  // never 'null', the origin of every sandboxed frame
  ...(location.origin !== 'null' ? [location.origin] : [])
];
/**
 * Whether the app around us is on another origin, so that a script in it cannot reach the keys: reading its location
 * throws exactly then, in every browser (location.ancestorOrigins is Chromium's only). Opened directly, the vault shows nothing.
 */
const isolated: boolean = (() => {
  try {
    return window.parent.location.origin !== location.origin;
  } catch {
    return true;
  }
})();

const params = new URLSearchParams(location.search);
const view = params.get('view') ?? 'transport';
/**
 * Shown inside a card of the app's settings: rows recessed instead of a card of their own, and no word on where keys
 * are kept (Settings → Privacy and data tells it)
 */
const compact = params.get('compact') === '1';
document.documentElement.classList.toggle('compact', compact);
// The app passes its language; a vault opened on its own follows the browser
{
  const l = params.get('lang');
  setLang(l === 'ja' || l === 'en' || l === 'zh' ? l : detectLang());
  document.documentElement.lang = getLang();
}
// Dark unless the app asks for light (the app is dark only for now)
document.documentElement.classList.toggle('dark', params.get('theme') !== 'light');

if (params.has('start')) void openAtStart();

// ---- Connection to the app (MessagePort) ----
const ports = new Set<MessagePort>();

window.addEventListener('message', (e) => {
  if (!APP_ORIGINS.includes(e.origin)) return; // ignore anything but the allowed app origins
  const d: unknown = e.data;
  const port = e.ports.at(0);
  if (!isRecord(d) || d.type !== 'connect' || !port) return;
  // An app of another version (the vault deployed apart from it): say so instead of keeping silent
  if (d.protocol !== VAULT_PROTOCOL) {
    port.postMessage({ type: 'mismatch', protocol: VAULT_PROTOCOL });
    return;
  }
  ports.add(port);
  port.onmessage = (ev) => {
    const m = parseToVault(ev.data);
    if (!m) return;
    void handle(m, (out, transfer) => {
      port.postMessage(out, transfer ?? []);
    });
  };
  void statusMessage().then((m) => {
    port.postMessage(m);
  });
});

onChange(() => {
  void statusMessage().then((m) => {
    for (const p of ports) p.postMessage(m);
  });
  shown = null; // hide the shown key whenever the keys change (replace, delete)
  if (view === 'keys' || view === 'clear') void render();
});

// ---- Views ----
/** A delete with a label: the danger button with the trash icon */
function deleteButton(label: string, onclick?: () => void): HTMLButtonElement {
  return h('button', { type: 'button', class: 'btn danger', ...(onclick && { onclick }) }, trashIcon(), label);
}

const root = pageRoot();
/** What the last action did, under the groups */
let done: string | null = null;
/** A row with actions: the saved key's, that of the form for a key, and that of deleting all keys */
type ActionRow = 'saved' | 'form' | 'clear';
/** Why the last action failed, in the row it was started from */
let failure: { row: ActionRow; text: string } | null = null;
/** Action awaiting the second confirmation step (no confirm()); it stays open when the action fails */
let confirming: 'clear-all' | 'delete-key' | null = null;
/** The key typed and not saved yet: the form is drawn anew after every action */
let typed = '';
/** The saved key, shown in full */
let shown: string | null = null;

function toApp(m: FromVaultView) {
  for (const o of APP_ORIGINS) window.parent.postMessage(m, o);
}

function postHeight() {
  // The document height never drops below the iframe height, so measure the content (root) instead (follows shrinking too)
  const height = Math.ceil(root.getBoundingClientRect().height);
  toApp({ type: 'vault-resize', height });
}

/**
 * Run a button's action: the button keeps its label and shows a spinner over it (aria-busy) until it is done. One that
 * the browser's storage refuses is told in the app's words only (what was thrown is not shown or logged). fn gives what
 * to say after it, null for nothing
 */
async function run(btn: HTMLButtonElement, row: ActionRow, fn: () => Promise<{ ok: boolean; message: string } | null>) {
  done = failure = null;
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  const r = await fn().catch(() => ({ ok: false, message: t('store.unavailable') }));
  if (r?.ok) done = r.message;
  else if (r) failure = { row, text: r.message };
  void render();
}

/**
 * A group as in the app's settings (docs/design-system.md, "Settings"): its heading and a note, the rows in one card
 * divided by lines
 */
function group(o: { title?: string; note?: Child }, ...rows: Child[]): HTMLElement {
  return h(
    'section',
    { class: 'group' },
    o.title && h('h3', {}, o.title),
    o.note && h('p', { class: 'note' }, o.note),
    h('div', { class: 'list' }, ...rows)
  );
}

/** One row of a group: its name and a short hint on the left, its control on the right; below: a wide control or a form */
function item(o: { label?: Child; hint?: Child; control?: Child; below?: Child }): HTMLElement {
  return h(
    'div',
    { class: 'item' },
    (o.label || o.hint || o.control) &&
      h('div', { class: 'item-head' }, h('div', { class: 'item-text' }, o.label && h('div', {}, o.label), o.hint && h('div', { class: 'item-hint' }, o.hint)), o.control),
    o.below && h('div', { class: 'item-below' }, o.below)
  );
}

/** What stands under a row, and below it why the row's last action failed */
function under(row: ActionRow, what: Child, text = failure?.row === row && failure.text): Child {
  return text ? h('div', { class: 'stack' }, what, h('p', { class: 'err', role: 'alert' }, text)) : what;
}

/** A translated sentence with one placeholder shown as <code> (one template per sentence, so word order can differ) */
function withCode(text: string, placeholder: string, code: string): Child[] {
  const i = text.indexOf(placeholder);
  if (i < 0) return [text];
  return [text.slice(0, i), h('code', {}, code), text.slice(i + placeholder.length)];
}

/** The second step of a destructive action, under its row: what will happen, then the action or cancel */
function confirmCard(row: ActionRow, warning: string, label: string, action: () => Promise<{ ok: boolean; message: string }>): HTMLElement {
  const yes = deleteButton(label);
  yes.addEventListener('click', () => {
    void run(yes, row, async () => {
      const r = await action();
      confirming = null;
      return r;
    });
  });
  return h(
    'div',
    { class: 'inset stack', role: 'alert' },
    h('p', {}, warning),
    h('div', { class: 'btns' }, yes, h('button', { type: 'button', class: 'btn outline', onclick: () => {
      confirming = failure = null;
      void render();
    } }, t('common.cancel')))
  );
}

/** Key of one provider (show, delete, add or replace) */
async function renderKey(id: string): Promise<Node[]> {
  if (!PROVIDER_IDS.includes(id)) return [h('p', { class: 'muted' }, t('common.unsupportedProvider'))];
  // Not read: the form is there all the same, to try again with
  const read = await Promise.all([status(id), lastFour(id)]).catch(() => null);
  const [st, last4] = read ?? [{ present: false }, ''];
  const name = providerLabel(id);
  const account = accountById(id);
  // A provider that needs a key is a connection only while it has one
  const deleteWarning = account?.kind === 'llm' && !account.keyOptional ? t('key.deleteProviderWarning', { name }) : t('key.deleteWarning', { name });
  const where = compact ? null : isolated ? h('span', {}, ...withCode(t('key.isolated'), '{host}', location.host)) : t('key.sameOrigin');
  const rows: Node[] = [];
  if (st.present) {
    const toggle: HTMLButtonElement = h('button', { type: 'button', class: 'btn outline', onclick: () => {
      if (shown) {
        shown = null;
        void render();
      } else
        void run(toggle, 'saved', async () => {
          const r = await revealKey(id);
          if (!r.ok) return r;
          shown = r.key;
          return null;
        });
    } }, shown ? t('key.hide') : t('key.show'));
    const del = deleteButton(t('common.delete'), () => {
      confirming = 'delete-key';
      failure = null;
      void render();
    });
    rows.push(
      item({
        label: h('span', { class: 'strong' }, last4 ? t('key.registeredLast4', { last4 }) : t('key.registered')),
        hint: t('key.hosts', { hosts: formatList(allowedHosts(id)) }),
        control: h('div', { class: 'btns' }, toggle, confirming !== 'delete-key' && del),
        below: under(
          'saved',
          confirming === 'delete-key'
            ? confirmCard('saved', deleteWarning, t('common.delete'), async () => {
                await remove(id);
                return { ok: true, message: t('key.deleted') };
              })
            : shown && h('div', { class: 'mono secret' }, shown)
        )
      })
    );
  }
  const key = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: t('key.placeholder', { name }), class: 'mono', 'aria-label': t('key.label', { name }), oninput: () => (typed = key.value) });
  key.value = typed;
  const submit = h('button', { type: 'submit', class: 'btn primary' }, t('key.save'));
  rows.push(
    item({
      label: st.present ? t('key.replace') : t('key.label', { name }),
      hint: isolated ? t('key.plainNoteVault') : t('key.plainNoteBrowser'),
      below: under(
        'form',
        h(
          'form',
          { class: 'inline', onsubmit: (e: Event) => {
            e.preventDefault();
            void run(submit, 'form', async () => {
              const r = await saveKey(id, key.value);
              if (r.ok) typed = '';
              return r;
            });
          } },
          key,
          submit
        ),
        failure?.row === 'form' ? failure.text : !read && t('store.unavailable')
      )
    })
  );
  const optional = account?.keyOptional && !st.present ? t('key.optional') : null;
  return [group({ note: where || optional ? h('span', {}, where, where && optional && ' ', optional) : null }, ...rows)];
}

/** Deleting all keys */
function renderClear(): Node[] {
  const clear = async () => {
    await clearAll();
    return { ok: true, message: t('clear.done') };
  };
  return [
    group(
      { title: t('clear.title'), note: t('clear.note') },
      item({
        below: under(
          'clear',
          confirming === 'clear-all'
            ? confirmCard('clear', t('clear.warning'), t('clear.title'), clear)
            : h('div', { class: 'btns' }, deleteButton(t('clear.title'), () => {
                confirming = 'clear-all';
                void render();
              }))
        )
      })
    )
  ];
}

async function render() {
  const nodes = view === 'clear' ? renderClear() : await renderKey(params.get('provider') ?? '');
  if (done) nodes.push(h('p', { class: 'ok', role: 'status' }, done));
  root.replaceChildren(...nodes);
  postHeight();
}

if (view === 'keys' || view === 'clear') {
  // Forward Esc to the parent (app) so it closes the open view
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') toApp({ type: 'vault-escape' });
  });
  if (window.parent === window) {
    // When opened directly (not embedded), storage is partitioned differently, so do not allow any actions
    root.replaceChildren(h('p', { class: 'muted' }, t('common.embedOnly')));
  } else {
    void render();
    new ResizeObserver(postHeight).observe(root);
  }
}
