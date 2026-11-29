// Key vault entry point. Embedded by the app in an iframe.
//   ?view=transport          … no UI. Relays send requests from the app
//   ?view=keys&provider=ID   … add, show, replace or delete the key of one provider (unlock if locked)
//   ?view=security           … passphrase (set, unlock, lock, change, remove) and deleting all keys
//   ?view=security&setup=1   … only the passphrase setup form (used in the first-run guide)
//   ?view=unlock             … only the unlock form (used on the app's lock screen)
// Every view is opened with ?session=<app page ID>; unlock state is shared only among vault pages with that ID
// No dependencies. The DOM is built with createElement and textContent only (no innerHTML).
import { VAULT_PROTOCOL, type ToVault } from '../src/lib/vault/protocol';
import { detectLang, formatList, getLang, setLang } from '../src/lib/i18n';
import { MIN_PASSPHRASE_LENGTH } from '../src/lib/crypto/passphrase';
import { handle } from './core';
import {
  addPasskey,
  allowedHosts,
  allStatus,
  clearAll,
  label as providerLabel,
  lastFour,
  listPasskeys,
  lock,
  onChange,
  passkeySupport,
  remove,
  removePasskey,
  removePassphrase,
  revealKey,
  saveKey,
  setPassphrase,
  status,
  unlock,
  unlockWithPasskey,
  vaultState
} from './store';
import { formatDateTime } from '../src/lib/i18n';
import { ACCOUNT_IDS as PROVIDER_IDS, accountById } from '../src/lib/keys/accounts';
import './style.css';
import { t } from './messages';

// App origins allowed to embed us: the one given at build time (separate-origin hosting) and our own (same-origin hosting)
const APP_ORIGINS: string[] = [
  ...String((import.meta as any).env?.VITE_APP_ORIGIN || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  // never 'null', the origin of every sandboxed frame
  ...(location.origin !== 'null' ? [location.origin] : [])
];
/** Origin of the embedding app (only available in Chromium-based browsers) */
const parentOrigin: string | undefined = (location as any).ancestorOrigins?.[0];
const isolated = parentOrigin ? parentOrigin !== location.origin : undefined;

const params = new URLSearchParams(location.search);
/** Touch-first device (same test as the app's components/device.ts, which the vault cannot import) */
const touchDevice = matchMedia('(pointer: coarse)').matches;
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

// ---- Connection to the app (MessagePort) ----
const ports = new Set<MessagePort>();

window.addEventListener('message', (e) => {
  if (!APP_ORIGINS.includes(e.origin)) return; // ignore anything but the allowed app origins
  if (e.data?.type !== 'connect' || !e.ports[0]) return;
  const port = e.ports[0];
  // An app of another version (the vault deployed apart from it): say so instead of keeping silent
  if (e.data?.protocol !== VAULT_PROTOCOL) {
    port.postMessage({ type: 'mismatch', protocol: VAULT_PROTOCOL });
    return;
  }
  ports.add(port);
  port.onmessage = (ev) => {
    void handle(ev.data as ToVault, (m, transfer) => port.postMessage(m, transfer ?? []));
  };
  void allStatus().then((s) => port.postMessage({ type: 'status', providers: s.keys, vault: s.vault }));
});

onChange(() => {
  void allStatus().then((s) => {
    for (const p of ports) p.postMessage({ type: 'status', providers: s.keys, vault: s.vault });
  });
  reveal = null; // hide the shown key whenever the vault changes (lock, replace, delete)
  if (view === 'keys' || view === 'security' || view === 'unlock') void render();
});

// ---- Views ----
type Child = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string | boolean | ((e: Event) => void)> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, '').toLowerCase(), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false) el.setAttribute(k, v);
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** The app's trash icon (its path is the one in src/components/ui.tsx), drawn in the DOM since the vault's CSP loads no images */
function trashIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  const attrs = { class: 'icon', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13');
  svg.append(path);
  return svg;
}

/** A delete with a label: the danger button with the trash icon */
function deleteButton(label: string, onclick?: () => void): HTMLButtonElement {
  return h('button', { type: 'button', class: 'btn danger', ...(onclick && { onclick }) }, trashIcon(), label);
}

const root = document.getElementById('root')!;
let message: { ok: boolean; text: string } | null = null;
/** Action awaiting the second confirmation step (no confirm()) */
let confirming: 'clear-all' | 'delete-key' | null = null;
/** Passkey (credential id) whose removal awaits confirmation */
let confirmingPasskey: string | null = null;
/** Whether the passphrase change/remove form is open */
let passMode: 'idle' | 'change' | 'remove' = 'idle';
/** Showing the saved key: asking for the passphrase, or the key shown in full */
let reveal: 'asking' | { key: string } | null = null;

function postHeight() {
  // The document height never drops below the iframe height, so measure the content (root) instead (follows shrinking too)
  const height = Math.ceil(root.getBoundingClientRect().height);
  for (const o of APP_ORIGINS) window.parent.postMessage({ type: 'vault-resize', height }, o);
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

function passFields(autocomplete: string): { box: HTMLElement; p1: HTMLInputElement; p2: HTMLInputElement; check(): string | null } {
  const p1 = h('input', { type: 'password', autocomplete, 'aria-label': t('pass.label') });
  const p2 = h('input', { type: 'password', autocomplete, 'aria-label': t('pass.confirmAria') });
  return {
    box: h('div', { class: 'grid2' }, h('label', {}, t('pass.label'), p1), h('label', {}, t('pass.confirm'), p2)),
    p1,
    p2,
    check: () =>
      p1.value.length < MIN_PASSPHRASE_LENGTH ? t('pass.tooShort', { min: MIN_PASSPHRASE_LENGTH }) : p1.value !== p2.value ? t('pass.mismatch') : null
  };
}

/** Passkey button for the unlock forms (focused first, so Enter uses it) */
function passkeyUnlockButton(): HTMLElement {
  const error = h('p', { class: 'err', role: 'alert' });
  const btn = h('button', { type: 'button', class: 'btn primary', 'data-autofocus': true }, t('passkey.unlock'));
  btn.addEventListener('click', async () => {
    message = null;
    error.textContent = '';
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    const r = await unlockWithPasskey();
    if (r.ok) return show({ ok: true, text: r.message });
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
    error.textContent = r.message;
    postHeight();
  });
  return h('div', { class: 'stack' }, btn, error);
}

function unlockForm(note: string, passkeys = false): HTMLElement {
  const pass = h('input', { type: 'password', autocomplete: 'current-password', 'aria-label': t('pass.label'), 'data-autofocus': !passkeys });
  const btn = h('button', { type: 'submit', class: 'btn primary' }, t('unlock.button'));
  const error = h('p', { class: 'err', role: 'alert' });
  return h(
    'form',
    { class: 'stack', onsubmit: async (e: Event) => {
      e.preventDefault();
      message = null;
      error.textContent = '';
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
      const r = await unlock(pass.value);
      if (r.ok) return show({ ok: true, text: r.message });
      // Keep what was typed so the user can fix it, instead of re-rendering the whole page
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      error.textContent = r.message;
      pass.focus();
      pass.select();
      postHeight();
    } },
    passkeys && passkeyUnlockButton(),
    passkeys && h('div', { class: 'muted small' }, t('passkey.or')),
    h('label', {}, note, pass),
    btn,
    error
  );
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

/** Registered passkeys and registering a new one (security view, while unlocked with a passphrase) */
async function passkeyGroup(): Promise<HTMLElement> {
  const [list, support] = await Promise.all([listPasskeys(), passkeySupport()]);
  const add = h('button', { type: 'button', class: 'btn outline' }, t('passkey.add'));
  add.addEventListener('click', () => void run(add, addPasskey));
  const rows = list.map((p) => {
    if (confirmingPasskey !== p.credentialId)
      return item({
        label: t('passkey.item', { date: formatDateTime(p.createdAt) }),
        hint: p.lastUsedAt ? t('passkey.lastUsed', { date: formatDateTime(p.lastUsedAt) }) : null,
        control: deleteButton(t('common.delete'), () => {
          confirmingPasskey = p.credentialId;
          void render();
        })
      });
    const yes = deleteButton(t('common.delete'));
    yes.addEventListener('click', () => {
      confirmingPasskey = null;
      void run(yes, async () => {
        await removePasskey(p.credentialId);
        return { ok: true, message: t('passkey.removed') };
      });
    });
    const no = h('button', { type: 'button', class: 'btn outline', onclick: () => {
      confirmingPasskey = null;
      void render();
    } }, t('common.cancel'));
    return item({ label: t('passkey.item', { date: formatDateTime(p.createdAt) }), below: h('div', { class: 'inset stack', role: 'alert' }, h('p', {}, t('passkey.deleteWarning')), h('div', { class: 'btns' }, yes, no)) });
  });
  return group(
    { title: t('passkey.title'), note: t('passkey.desc'), footer: t('passkey.changeNote') },
    ...(rows.length ? rows : [item({ hint: t('passkey.listEmpty') })]),
    support === false ? item({ hint: t('passkey.unsupportedNote') }) : item({ below: h('div', { class: 'btns' }, add) })
  );
}

/** A translated sentence with one placeholder shown as <code> (one template per sentence, so word order can differ) */
function withCode(text: string, placeholder: string, code: string): Child[] {
  const i = text.indexOf(placeholder);
  if (i < 0) return [text];
  return [text.slice(0, i), h('code', {}, code), text.slice(i + placeholder.length)];
}

function registeredLabel(last4: string, encrypted: boolean): string {
  if (last4) return t(encrypted ? 'key.registeredLast4Encrypted' : 'key.registeredLast4', { last4 });
  return t(encrypted ? 'key.registeredEncrypted' : 'key.registered');
}

async function showKey(id: string, pass?: string): Promise<string | null> {
  const r = await revealKey(id, pass);
  if (!r.ok) return r.message;
  reveal = { key: r.key };
  void render();
  return null;
}

/** Passphrase asked again before showing a saved key (opens under the key's row) */
function revealForm(id: string): HTMLElement {
  const pass = h('input', { type: 'password', autocomplete: 'current-password', 'aria-label': t('pass.label'), 'data-autofocus': true });
  const btn = h('button', { type: 'submit', class: 'btn primary' }, t('key.show'));
  const error = h('p', { class: 'err', role: 'alert' });
  const cancel = h('button', { type: 'button', class: 'btn outline', onclick: () => {
    reveal = null;
    void render();
  } }, t('common.cancel'));
  return h(
    'form',
    { class: 'inset stack', onsubmit: async (e: Event) => {
      e.preventDefault();
      error.textContent = '';
      btn.disabled = true;
      const failed = await showKey(id, pass.value);
      if (!failed) return;
      btn.disabled = false;
      error.textContent = failed;
      pass.focus();
      pass.select();
      postHeight();
    } },
    h('label', {}, t('key.revealNote'), pass),
    h('div', { class: 'btns' }, btn, cancel),
    error
  );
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

/** Key of one provider (show, delete, add or replace). Unlock if the vault is locked */
async function renderKey(id: string): Promise<Node[]> {
  if (!PROVIDER_IDS.includes(id)) return [h('p', { class: 'muted' }, t('common.unsupportedProvider'))];
  const [st, vs, last4] = await Promise.all([status(id), vaultState(), lastFour(id)]);
  const name = providerLabel(id);
  // Where the key is kept; inside the app's settings this is told once for every key, above them
  const where = compact ? null : isolated === false ? t('key.sameOrigin') : h('span', {}, ...withCode(t('key.isolated'), '{host}', location.host));
  if (vs.locked) return [group({ note: where }, item({ below: unlockForm(t('key.unlockAll'), (await listPasskeys()).length > 0) }))];
  const rows: Node[] = [];
  if (st.present) {
    const shown = reveal !== null && reveal !== 'asking' ? reveal.key : null;
    const toggle = shown
      ? h('button', { type: 'button', class: 'btn outline', onclick: () => {
          reveal = null;
          void render();
        } }, t('key.hide'))
      : h('button', { type: 'button', class: 'btn outline', onclick: async () => {
          if (vs.hasPassphrase) {
            reveal = 'asking';
            return void render();
          }
          const failed = await showKey(id);
          if (failed) show({ ok: false, text: failed });
        } }, t('key.show'));
    const del = deleteButton(t('common.delete'), () => {
      confirming = 'delete-key';
      void render();
    });
    rows.push(
      item({
        label: h('span', { class: 'strong' }, registeredLabel(last4, st.encrypted)),
        hint: t('key.hosts', { hosts: formatList(allowedHosts(id)) }),
        control: h('div', { class: 'btns' }, toggle, confirming !== 'delete-key' && del),
        below:
          confirming === 'delete-key'
            ? confirmCard(t('key.deleteWarning', { name }), t('common.delete'), async () => {
                await remove(id);
                return { ok: true, message: t('key.deleted') };
              })
            : reveal === 'asking'
              ? revealForm(id)
              : shown && h('div', { class: 'mono secret' }, shown)
      })
    );
  }
  const key = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: t('key.placeholder', { name }), class: 'mono', 'aria-label': t('key.label', { name }) });
  const submit = h('button', { type: 'submit', class: 'btn primary' }, t('key.save'));
  rows.push(
    item({
      label: st.present ? t('key.replace') : t('key.label', { name }),
      hint: vs.hasPassphrase ? t('key.encryptNote') : isolated === false ? t('key.plainNoteBrowser') : t('key.plainNoteVault'),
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
      { note: where || optional ? h('span', {}, where, where && optional && ' ', optional) : null, footer: t(isolated === false ? 'key.scope' : 'key.scopeIsolated', { hosts: formatList(allowedHosts(id)) }) },
      ...rows
    )
  ];
}

/** Whole vault: passphrase (set, unlock, lock, change, remove), passkeys, and deleting all keys (last) */
async function renderSecurity(): Promise<Node[]> {
  const vs = await vaultState();
  const setup = params.get('setup') === '1';
  if (setup && vs.hasPassphrase) return [h('p', { class: 'ok' }, t('security.setupDone'))];
  const title = setup ? undefined : t('security.title');
  const nodes: Node[] = [];
  if (!vs.hasPassphrase) {
    const f = passFields('new-password');
    const btn = h('button', { type: 'submit', class: 'btn primary' }, setup ? t('security.setupButton') : t('security.setButton'));
    nodes.push(
      group(
        { title, note: setup ? t('security.setupHint', { min: MIN_PASSPHRASE_LENGTH }) : t('security.unencrypted') },
        item({
          below: h(
            'form',
            { class: 'stack', onsubmit: (e: Event) => {
              e.preventDefault();
              const err = f.check();
              if (err) return show({ ok: false, text: err });
              void run(btn, () => setPassphrase(f.p1.value));
            } },
            f.box,
            h('div', { class: 'btns' }, btn)
          )
        })
      )
    );
  } else if (vs.locked) {
    nodes.push(group({ title, footer: t('security.forgotten') }, item({ below: unlockForm(t('security.unlockLabel'), (await listPasskeys()).length > 0) })));
  } else {
    const cancel = h('button', { type: 'button', class: 'btn outline', onclick: () => {
      passMode = 'idle';
      void render();
    } }, t('common.cancel'));
    const current = h('input', { type: 'password', autocomplete: 'current-password', 'aria-label': t('pass.current') });
    let change: HTMLElement;
    if (passMode === 'change') {
      const f = passFields('new-password');
      const btn = h('button', { type: 'submit', class: 'btn primary' }, t('security.change'));
      change = h(
        'form',
        { class: 'stack', onsubmit: (e: Event) => {
          e.preventDefault();
          const err = f.check();
          if (err) return show({ ok: false, text: err });
          void run(btn, async () => {
            const r = await setPassphrase(f.p1.value, current.value);
            if (r.ok) passMode = 'idle';
            return r;
          });
        } },
        h('label', {}, t('pass.current'), current),
        h('div', { class: 'strong' }, t('pass.new')),
        f.box,
        h('div', { class: 'btns' }, btn, cancel)
      );
    } else if (passMode === 'remove') {
      const btn = h('button', { type: 'submit', class: 'btn danger' }, t('security.remove'));
      change = h(
        'form',
        { class: 'stack', onsubmit: (e: Event) => {
          e.preventDefault();
          void run(btn, async () => {
            const r = await removePassphrase(current.value);
            if (r.ok) passMode = 'idle';
            return r;
          });
        } },
        h('p', {}, t('security.removeWarning')),
        h('label', {}, t('pass.current'), current),
        h('div', { class: 'btns' }, btn, cancel)
      );
    } else {
      change = h(
        'div',
        { class: 'btns' },
        h('button', { type: 'button', class: 'btn outline', onclick: () => {
          passMode = 'change';
          void render();
        } }, t('security.changeOpen')),
        h('button', { type: 'button', class: 'btn outline', onclick: () => {
          passMode = 'remove';
          void render();
        } }, t('security.remove'))
      );
    }
    nodes.push(
      group(
        { title },
        item({ label: t('security.unlocked'), hint: t('security.lockHint'), control: h('button', { type: 'button', class: 'btn outline', onclick: () => lock() }, t('security.lock')) }),
        item({ below: change })
      )
    );
    if (passMode === 'idle') nodes.push(await passkeyGroup());
  }
  if (setup) return nodes;
  const warning = vs.hasPassphrase ? t('security.clearAllWarningPass') : t('security.clearAllWarning');
  const clear = async () => {
    await clearAll();
    return { ok: true, message: t('security.clearedAll') };
  };
  nodes.push(
    group(
      { title: t('security.clearAll'), note: warning },
      item({
        below:
          confirming === 'clear-all'
            ? confirmCard(warning, t('security.clearAll'), clear)
            : h('div', { class: 'btns' }, deleteButton(t('security.clearAll'), () => {
                confirming = 'clear-all';
                void render();
              }))
      })
    )
  );
  return nodes;
}

/** The app's lock screen: only the unlock form */
async function renderUnlock(): Promise<Node[]> {
  const vs = await vaultState();
  if (!vs.locked) return [h('p', { class: 'ok' }, t('unlock.done'))];
  return [unlockForm(t('pass.label'), (await listPasskeys()).length > 0)];
}

async function render() {
  const nodes = view === 'security' ? await renderSecurity() : view === 'unlock' ? await renderUnlock() : await renderKey(params.get('provider') ?? '');
  if (message) nodes.push(h('p', { class: message.ok ? 'ok' : 'err', role: 'status' }, message.text));
  root.replaceChildren(...nodes);
  postHeight();
  // Put the cursor in the unlock field (unless the user is already working inside this page). On touch devices only
  // on the app's lock screen, where typing is the only way on: elsewhere it would bring up the on-screen keyboard
  if (touchDevice && view !== 'unlock') return;
  if (!root.contains(document.activeElement)) root.querySelector<HTMLElement>('[data-autofocus]')?.focus();
}

if (view === 'keys' || view === 'security' || view === 'unlock') {
  // Forward Esc to the parent (app) so it closes the open view
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') for (const o of APP_ORIGINS) window.parent.postMessage({ type: 'vault-escape' }, o);
  });
  if (window.parent === window) {
    // When opened directly (not embedded), storage is partitioned differently, so do not allow any actions
    root.replaceChildren(h('p', { class: 'muted' }, t('common.embedOnly')));
  } else {
    void render();
    new ResizeObserver(postHeight).observe(root);
  }
}
