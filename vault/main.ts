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
/** Shown inside a card of the app's settings: rows recessed instead of a card of their own, and no word on where keys are kept */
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
let message: { ok: boolean; text: string } | null = null;
/** Action awaiting the second confirmation step (no confirm()) */
let confirming: 'clear-all' | 'delete-key' | null = null;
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

function show(m: { ok: boolean; text: string }) {
  message = m;
  void render();
}

/** Run a button's action: the button keeps its label and shows a spinner over it (aria-busy) until it is done */
async function run(btn: HTMLButtonElement, fn: () => Promise<{ ok: boolean; message: string }>) {
  message = null;
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  const r = await fn();
  show({ ok: r.ok, text: r.message });
}

/**
 * A group as in the app's settings (docs/design-system.md, "Settings are grouped lists"): its heading and a note, the
 * rows in one card divided by lines, a footnote
 */
function group(o: { title?: string; note?: Child; footer?: Child }, ...rows: Child[]): HTMLElement {
  return h(
    'section',
    { class: 'group' },
    o.title && h('h3', {}, o.title),
    o.note && h('p', { class: 'note' }, o.note),
    h('div', { class: 'list' }, ...rows),
    o.footer && h('p', { class: 'note' }, o.footer)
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

/** A translated sentence with one placeholder shown as <code> (one template per sentence, so word order can differ) */
function withCode(text: string, placeholder: string, code: string): Child[] {
  const i = text.indexOf(placeholder);
  if (i < 0) return [text];
  return [text.slice(0, i), h('code', {}, code), text.slice(i + placeholder.length)];
}

/** The second step of a destructive action, under its row: what will happen, then the action or cancel */
function confirmCard(warning: string, label: string, action: () => Promise<{ ok: boolean; message: string }>): HTMLElement {
  const yes = deleteButton(label);
  yes.addEventListener('click', () => {
    confirming = null;
    void run(yes, action);
  });
  return h(
    'div',
    { class: 'inset stack', role: 'alert' },
    h('p', {}, warning),
    h('div', { class: 'btns' }, yes, h('button', { type: 'button', class: 'btn outline', onclick: () => {
      confirming = null;
      void render();
    } }, t('common.cancel')))
  );
}

/** Key of one provider (show, delete, add or replace) */
async function renderKey(id: string): Promise<Node[]> {
  if (!PROVIDER_IDS.includes(id)) return [h('p', { class: 'muted' }, t('common.unsupportedProvider'))];
  const [st, last4] = await Promise.all([status(id), lastFour(id)]);
  const name = providerLabel(id);
  // Where the key is kept; inside the app's settings this is told once for every key, above them
  const where = compact ? null : isolated ? h('span', {}, ...withCode(t('key.isolated'), '{host}', location.host)) : t('key.sameOrigin');
  const rows: Node[] = [];
  if (st.present) {
    const toggle = shown
      ? h('button', { type: 'button', class: 'btn outline', onclick: () => {
          shown = null;
          void render();
        } }, t('key.hide'))
      : h('button', { type: 'button', class: 'btn outline', onclick: async () => {
          const r = await revealKey(id);
          if (!r.ok) return show({ ok: false, text: r.message });
          shown = r.key;
          void render();
        } }, t('key.show'));
    const del = deleteButton(t('common.delete'), () => {
      confirming = 'delete-key';
      void render();
    });
    rows.push(
      item({
        label: h('span', { class: 'strong' }, last4 ? t('key.registeredLast4', { last4 }) : t('key.registered')),
        hint: t('key.hosts', { hosts: formatList(allowedHosts(id)) }),
        control: h('div', { class: 'btns' }, toggle, confirming !== 'delete-key' && del),
        below:
          confirming === 'delete-key'
            ? confirmCard(t('key.deleteWarning', { name }), t('common.delete'), async () => {
                await remove(id);
                return { ok: true, message: t('key.deleted') };
              })
            : shown && h('div', { class: 'mono secret' }, shown)
      })
    );
  }
  const key = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: t('key.placeholder', { name }), class: 'mono', 'aria-label': t('key.label', { name }) });
  const submit = h('button', { type: 'submit', class: 'btn primary' }, t('key.save'));
  rows.push(
    item({
      label: st.present ? t('key.replace') : t('key.label', { name }),
      hint: isolated ? t('key.plainNoteVault') : t('key.plainNoteBrowser'),
      below: h(
        'form',
        { class: 'inline', onsubmit: (e: Event) => {
          e.preventDefault();
          void run(submit, () => saveKey(id, key.value));
        } },
        key,
        submit
      )
    })
  );
  const optional = accountById(id)?.keyOptional && !st.present ? t('key.optional') : null;
  return [
    group(
      { note: where || optional ? h('span', {}, where, where && optional && ' ', optional) : null, footer: t(isolated ? 'key.scopeIsolated' : 'key.scope', { hosts: formatList(allowedHosts(id)) }) },
      ...rows
    )
  ];
}

/** Deleting all keys */
function renderClear(): Node[] {
  const warning = t('clear.warning');
  const clear = async () => {
    await clearAll();
    return { ok: true, message: t('clear.done') };
  };
  return [
    group(
      { title: t('clear.title'), note: warning },
      item({
        below:
          confirming === 'clear-all'
            ? confirmCard(warning, t('clear.title'), clear)
            : h('div', { class: 'btns' }, deleteButton(t('clear.title'), () => {
                confirming = 'clear-all';
                void render();
              }))
      })
    )
  ];
}

async function render() {
  const nodes = view === 'clear' ? renderClear() : await renderKey(params.get('provider') ?? '');
  if (message) nodes.push(h('p', { class: message.ok ? 'ok' : 'err', role: 'status' }, message.text));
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
