// Key store: saving, encrypting and unlocking keys, and sending requests with keys attached. Runs only inside the key vault page.
// Whether that page shares the app's origin or lives on a separate one is decided at deploy time (same code).
//
// Storage rules (not configurable):
//   - if the vault has no passphrase, keys are stored as is
//   - with a passphrase, all keys are stored encrypted (setting one later re-encrypts the stored keys)
//   - unlocking happens once for the whole vault. If the passphrase is forgotten, "delete all keys" and enter them again
import { decryptSecret, encryptSecret, MIN_PASSPHRASE_LENGTH, parseEncryptedBlob, WrongPassphraseError, type EncryptedBlob } from '../src/lib/crypto/passphrase';
import { ACCOUNT_IDS, accountById, type KeyStatus, type VaultState } from '../src/lib/keys/accounts';
import { failureOf, sendOrFail } from '../src/lib/providers/errors';
import { isLoopbackUrl, LOOPBACK_HOSTS } from '../src/lib/providers/loopback';
import { assertNever, isRecord, messageOf } from '../src/lib/parse';
import { parseStringPairs } from '../src/lib/vault/protocol';
import { formatList, formatNumber } from '../src/lib/i18n';
import { t } from './messages';
import { b64url, openWithPrf, randomBytes, sealWithPrf, unb64url, type SealedPassphrase } from './passkey';
import { fromBase64, toBase64 } from '../src/lib/base64';

// ---- Storage (IndexedDB) ----
interface SecretRec {
  id: string;
  key?: string;
  enc?: EncryptedBlob;
  createdAt: number;
}
/** Passphrase check value (a known string, encrypted). Kept in the same store as the keys under a reserved ID */
const META_ID = '__passphrase__';
const CHECK_TEXT = 'nbl-vault-passphrase-check';
interface MetaRec {
  id: typeof META_ID;
  check: EncryptedBlob;
  /** Passphrase ID (renewed every time it is set or changed) */
  pid?: string;
}
/** Passkeys that can unlock the vault (one record each, under this prefix + the credential id) */
const PASSKEY_PREFIX = '__passkey__:';
interface PasskeyRec extends SealedPassphrase {
  id: string;
  /** Credential id (base64url) */
  credentialId: string;
  /** PRF input (base64) */
  salt: string;
  /** Passphrase id it was made under (passkeys are removed when the passphrase changes) */
  pid: string;
  createdAt: number;
  lastUsedAt?: number;
}
/** Marker for wrapping the app's data key (so the app cannot get other ciphertexts decrypted) */
const DATA_KEY_PREFIX = 'nbl-data-key:';

let dbp: Promise<IDBDatabase> | null = null;
function openDB(): Promise<IDBDatabase> {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open('key-vault', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('secrets', { keyPath: 'id' });
      req.onsuccess = () => {
        // Another tab's newer vault upgrades the store: let it go at once (an open connection would hold the upgrade
        // back), and open again on the next use (an older vault then fails to open instead of writing old records)
        req.result.onversionchange = () => {
          req.result.close();
          dbp = null;
        };
        resolve(req.result);
      };
      req.onerror = () => reject(req.error);
    });
  }
  return dbp;
}

/** What a request on the store gives, still unread */
async function idb(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<unknown> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const req = fn(db.transaction('secrets', mode).objectStore('secrets'));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function parseSecretRec(v: unknown): SecretRec | undefined {
  if (!isRecord(v) || typeof v.id !== 'string' || typeof v.createdAt !== 'number') return undefined;
  const { id, createdAt, key } = v;
  const enc = v.enc === undefined ? undefined : parseEncryptedBlob(v.enc);
  if ((key !== undefined && typeof key !== 'string') || (v.enc !== undefined && !enc)) return undefined;
  return { id, createdAt, ...(key !== undefined && { key }), ...(enc && { enc }) };
}

function parseMetaRec(v: unknown): MetaRec | undefined {
  if (!isRecord(v) || v.id !== META_ID || (v.pid !== undefined && typeof v.pid !== 'string')) return undefined;
  const check = parseEncryptedBlob(v.check);
  return check && { id: v.id, check, ...(v.pid !== undefined && { pid: v.pid }) };
}

function parsePasskeyRec(v: unknown): PasskeyRec | undefined {
  if (!isRecord(v)) return undefined;
  const { id, credentialId, salt, pid, createdAt, lastUsedAt, iv, ct } = v;
  if (typeof id !== 'string' || typeof credentialId !== 'string' || typeof salt !== 'string' || typeof pid !== 'string' || typeof createdAt !== 'number') return undefined;
  if (typeof iv !== 'string' || typeof ct !== 'string' || (lastUsedAt !== undefined && typeof lastUsedAt !== 'number')) return undefined;
  return { id, credentialId, salt, pid, createdAt, iv, ct, ...(lastUsedAt !== undefined && { lastUsedAt }) };
}

const getRec = async (id: string) => parseSecretRec(await idb('readonly', (s) => s.get(id)));
const putRec = (r: SecretRec | MetaRec | PasskeyRec) => idb('readwrite', (s) => s.put(r));
const delRec = (id: string) => idb('readwrite', (s) => s.delete(id));
const getMeta = async () => parseMetaRec(await idb('readonly', (s) => s.get(META_ID)));
/** The records whose id passes `keep`, each read by `parse` (one that does not parse is left out) */
async function recordsWhere<T>(keep: (id: string) => boolean, parse: (v: unknown) => T | undefined): Promise<T[]> {
  const all = await idb('readonly', (s) => s.getAll());
  const out: T[] = [];
  if (Array.isArray(all))
    for (const v of all) {
      const r = isRecord(v) && typeof v.id === 'string' && keep(v.id) ? parse(v) : undefined;
      if (r) out.push(r);
    }
  return out;
}
const allRecs = () => recordsWhere((id) => id !== META_ID && !id.startsWith(PASSKEY_PREFIX), parseSecretRec);
const passkeyRecs = () => recordsWhere((id) => id.startsWith(PASSKEY_PREFIX), parsePasskeyRec);

// ---- In-memory state (unlocked keys and passphrase) and sharing between vault pages ----
const mem = new Map<string, string>();
let passphrase: string | null = null;
const listeners = new Set<() => void>();
const bc: BroadcastChannel | null = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('key-vault') : null;
/**
 * ID of each app page (the app appends it to the vault URL). Unlock state is shared only among vault pages with the same ID.
 * Other tabs and reloaded pages get a different ID, so each one has to be unlocked when opened.
 */
const SESSION = typeof location !== 'undefined' ? (new URLSearchParams(location.search).get('session') ?? '') : '';

function emit() {
  for (const l of listeners) l();
}

/** What vault pages tell each other: stored contents changed (to every page), or unlock state (among pages of one app page) */
type Shared =
  | { type: 'changed' }
  | { type: 'hello'; session: string }
  | { type: 'sync'; session: string; pass: string | null; keys: [string, string][] };

function parseShared(v: unknown): Shared | undefined {
  if (!isRecord(v)) return undefined;
  const { type, session } = v;
  if (type === 'changed') return { type };
  if (typeof session !== 'string') return undefined;
  if (type === 'hello') return { type, session };
  const keys = parseStringPairs(v.keys);
  if (type !== 'sync' || !keys || (typeof v.pass !== 'string' && v.pass !== null)) return undefined;
  return { type, session, pass: v.pass, keys };
}

function share(m: Shared) {
  bc?.postMessage(m);
}

/** Broadcast our state to the other vault pages (same-origin iframes) */
function broadcast() {
  share({ type: 'sync', session: SESSION, pass: passphrase, keys: [...mem] });
}

if (bc) {
  bc.onmessage = (e) => {
    const d = parseShared(e.data);
    if (!d || (d.type !== 'changed' && d.session !== SESSION)) return;
    switch (d.type) {
      case 'hello':
        if (passphrase !== null || mem.size) broadcast();
        else share({ type: 'changed' });
        return;
      case 'sync':
        mem.clear();
        for (const [id, key] of d.keys) mem.set(id, key);
        passphrase = d.pass;
        break;
      case 'changed':
        break;
      default:
        assertNever(d);
    }
    emit();
  };
  share({ type: 'hello', session: SESSION });
}

/** Only the stored contents changed (in-memory state is the same) */
function changed() {
  share({ type: 'changed' });
  emit();
}

export function onChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

type Result = { ok: boolean; message: string };

// ---- State ----
export function allowedHosts(id: string): string[] {
  const a = accountById(id);
  return !a ? [] : a.loopback ? LOOPBACK_HOSTS : [a.host];
}

export function label(id: string): string {
  return accountById(id)?.label ?? id;
}

export async function vaultState(): Promise<VaultState> {
  const meta = await getMeta();
  const has = !!meta || (await allRecs()).some((r) => r.enc);
  return { hasPassphrase: has, locked: has && passphrase === null, passphraseId: has ? (meta?.pid ?? 'legacy') : null };
}

/** A key's status, as the app is told it (nothing of the key itself) */
export async function status(id: string): Promise<KeyStatus> {
  const r = await getRec(id);
  if (r?.enc) return { present: true, encrypted: true, locked: !mem.has(id) };
  if (r?.key) return { present: true, encrypted: false, locked: false };
  return { present: false, encrypted: false, locked: false };
}

/** The key's last four characters, for the vault's own page only ('' while it is locked or absent) */
export async function lastFour(id: string): Promise<string> {
  const r = await getRec(id);
  return (r?.enc ? mem.get(id) : r?.key)?.slice(-4) ?? '';
}

export async function allStatus(): Promise<{ keys: Record<string, KeyStatus>; vault: VaultState }> {
  const keys: Record<string, KeyStatus> = {};
  for (const id of ACCOUNT_IDS) keys[id] = await status(id);
  return { keys, vault: await vaultState() };
}

// ---- Saving and deleting keys ----
/**
 * Ask the browser to keep this page's storage when it clears data on its own (low on space; Safari clears sites not
 * opened for 7 days). Asked when a key is saved: the user has just pressed save, and now there is something to lose
 */
function keepStorage() {
  void globalThis.navigator?.storage?.persist?.().catch(() => undefined);
}

export async function saveKey(id: string, key: string): Promise<Result> {
  const account = accountById(id);
  if (!account) return { ok: false, message: t('common.unsupportedProvider') };
  const k = key.trim();
  if (!k) return { ok: false, message: t('store.enterKey') };
  const vs = await vaultState();
  if (vs.locked) return { ok: false, message: t('store.unlockFirst') };
  if (account.keyCheck) {
    const { url, headers } = account.keyCheck;
    try {
      await sendOrFail(() => keyedFetch(id, url, { method: 'GET', headers: { Accept: 'application/json', ...headers } }, k));
    } catch (e) {
      return { ok: false, message: failureOf(e).message };
    }
  }
  const base = { id, createdAt: Date.now() };
  if (passphrase !== null) {
    await putRec({ ...base, enc: await encryptSecret(k, passphrase) });
    mem.set(id, k);
    broadcast();
  } else {
    await putRec({ ...base, key: k });
  }
  keepStorage();
  changed();
  return { ok: true, message: passphrase !== null ? t('store.savedEncrypted') : t('store.saved') };
}

export async function remove(id: string) {
  mem.delete(id);
  await delRec(id);
  broadcast();
  changed();
}

/** Delete all keys and the passphrase (also the way out when the passphrase is forgotten) */
export async function clearAll() {
  await idb('readwrite', (s) => s.clear());
  mem.clear();
  passphrase = null;
  broadcast();
  changed();
}

// ---- Passphrase ----
async function verify(pass: string): Promise<boolean> {
  const meta = await getMeta();
  if (!meta) return false;
  try {
    return (await decryptSecret(meta.check, pass)) === CHECK_TEXT;
  } catch {
    return false;
  }
}

/** Re-encrypt all stored keys with a new passphrase (null turns them back into plaintext) */
async function rewriteAll(next: string | null) {
  for (const r of await allRecs()) {
    const key = r.key ?? mem.get(r.id);
    if (key === undefined) continue; // old keys that could not be unlocked stay as they are
    await putRec(next === null ? { id: r.id, createdAt: r.createdAt, key } : { id: r.id, createdAt: r.createdAt, enc: await encryptSecret(key, next) });
    if (next === null) mem.delete(r.id);
    else mem.set(r.id, key);
  }
  const meta = await getMeta();
  // Passkeys hold the passphrase itself, so a new (or no) passphrase makes them useless: remove them
  if (next !== passphrase) for (const p of await passkeyRecs()) await delRec(p.id);
  if (next === null) await delRec(META_ID);
  // Keep the ID when re-aligning with the same passphrase (the app's data key need not be rewrapped)
  else await putRec({ id: META_ID, check: await encryptSecret(CHECK_TEXT, next), pid: meta?.pid && next === passphrase ? meta.pid : crypto.randomUUID() });
  passphrase = next;
}

/** Set or change the passphrase (changing requires confirming the current one) */
export async function setPassphrase(next: string, current?: string): Promise<Result> {
  if (next.length < MIN_PASSPHRASE_LENGTH) return { ok: false, message: t('pass.tooShort', { min: MIN_PASSPHRASE_LENGTH }) };
  const vs = await vaultState();
  if (vs.locked) return { ok: false, message: t('store.unlockCurrentFirst') };
  if (vs.hasPassphrase && !(await verify(current ?? ''))) return { ok: false, message: t('store.wrongCurrent') };
  await rewriteAll(next);
  broadcast();
  changed();
  return { ok: true, message: vs.hasPassphrase ? t('store.changed') : t('store.setDone') };
}

/** Remove the passphrase (keys are re-saved unencrypted; requires confirming the current one) */
export async function removePassphrase(current: string): Promise<Result> {
  if ((await vaultState()).locked) return { ok: false, message: t('store.unlockFirstShort') };
  if (!(await verify(current))) return { ok: false, message: t('store.wrongCurrent') };
  await rewriteAll(null);
  broadcast();
  changed();
  return { ok: true, message: t('store.removed') };
}

export async function unlock(pass: string): Promise<Result> {
  const meta = await getMeta();
  const recs = await allRecs();
  if (meta) {
    if (!(await verify(pass))) return { ok: false, message: new WrongPassphraseError().message };
  }
  // Legacy format (per-key passphrases): open whatever this passphrase can open, and adopt it as the vault-wide passphrase
  let opened = 0;
  let failed = 0;
  for (const r of recs) {
    if (!r.enc) continue;
    try {
      mem.set(r.id, await decryptSecret(r.enc, pass));
      opened++;
    } catch {
      failed++;
    }
  }
  if (!meta && opened === 0) return { ok: false, message: new WrongPassphraseError().message };
  passphrase = pass;
  // If keys remain in plaintext or there is no check value yet, bring everything in line with this passphrase
  if (!meta || recs.some((r) => r.key)) await rewriteAll(pass);
  broadcast();
  changed();
  return failed
    ? { ok: true, message: t('unlock.partial', { count: formatNumber(failed) }) }
    : { ok: true, message: t('unlock.done') };
}

// ---- Wrapping / unwrapping the app's data key (used to encrypt conversations) with the passphrase ----
export async function wrapDataKey(raw: string): Promise<EncryptedBlob> {
  if (passphrase === null) throw new KeyError('auth', t('store.notUnlocked'));
  return encryptSecret(DATA_KEY_PREFIX + raw, passphrase);
}

export async function unwrapDataKey(wrapped: unknown): Promise<string> {
  if (passphrase === null) throw new KeyError('auth', t('store.notUnlocked'));
  const blob = parseEncryptedBlob(wrapped);
  if (!blob) throw new KeyError('auth', t('store.notDataKey'));
  const text = await decryptSecret(blob, passphrase);
  if (!text.startsWith(DATA_KEY_PREFIX)) throw new KeyError('auth', t('store.notDataKey'));
  return text.slice(DATA_KEY_PREFIX.length);
}

// ---- Passkeys (WebAuthn PRF; see passkey.ts) ----
export interface PasskeyInfo {
  credentialId: string;
  createdAt: number;
  lastUsedAt?: number;
}

/** Whether this browser can do passkeys with PRF: false when it says it cannot, undefined when it does not say */
export async function passkeySupport(): Promise<boolean | undefined> {
  if (typeof PublicKeyCredential === 'undefined' || !navigator.credentials || !isSecureContext) return false;
  try {
    // Older browsers have no getClientCapabilities
    const caps: Record<string, boolean> | undefined = await PublicKeyCredential.getClientCapabilities?.();
    if (caps && 'extension:prf' in caps) return !!caps['extension:prf'];
  } catch {
    /* not reported */
  }
  return undefined;
}

export async function listPasskeys(): Promise<PasskeyInfo[]> {
  const pid = (await getMeta())?.pid ?? 'legacy';
  return (await passkeyRecs())
    .filter((p) => p.pid === pid)
    .map(({ credentialId, createdAt, lastUsedAt }) => ({ credentialId, createdAt, lastUsedAt }))
    .sort((a, b) => a.createdAt - b.createdAt);
}

function webauthnFailure(e: unknown): Result {
  const name = e instanceof DOMException ? e.name : undefined;
  if (name === 'NotAllowedError' || name === 'AbortError') return { ok: false, message: t('passkey.cancelled') };
  if (name === 'InvalidStateError') return { ok: false, message: t('passkey.exists') };
  if (name === 'SecurityError' || name === 'NotSupportedError') return { ok: false, message: t('passkey.unsupported') };
  return { ok: false, message: t('passkey.failed', { reason: messageOf(e) }) };
}

/** The PRF output a credential came back with (the browser gives it as an ArrayBuffer) */
function prfOutput(cred: PublicKeyCredential): ArrayBuffer | undefined {
  const first = cred.getClientExtensionResults().prf?.results?.first;
  return first instanceof ArrayBuffer ? first : undefined;
}

type PrfResult = { ok: true; credentialId: string; output: ArrayBuffer } | { ok: false; message: string };

/** Ask the authenticator for PRF(salt) of one of these passkeys (user verification required) */
async function prfOf(list: { credentialId: string; salt: string }[]): Promise<PrfResult> {
  const [only, ...others] = list;
  const prf =
    only && !others.length
      ? { eval: { first: fromBase64(only.salt) } }
      : { evalByCredential: Object.fromEntries(list.map((c) => [c.credentialId, { first: fromBase64(c.salt) }])) };
  let cred: Credential | null;
  try {
    cred = await navigator.credentials.get({
      publicKey: {
        challenge: randomBytes(32),
        allowCredentials: list.map((c) => ({ type: 'public-key' as const, id: unb64url(c.credentialId) })),
        userVerification: 'required',
        timeout: 120_000,
        extensions: { prf }
      }
    });
  } catch (e) {
    return { ok: false, message: webauthnFailure(e).message };
  }
  if (!(cred instanceof PublicKeyCredential)) return { ok: false, message: t('passkey.cancelled') };
  const output = prfOutput(cred);
  if (!output) return { ok: false, message: t('passkey.noPrf') };
  return { ok: true, credentialId: b64url(cred.rawId), output };
}

/** Register a passkey that can unlock the vault (needs a passphrase, and the vault unlocked) */
export async function addPasskey(): Promise<Result> {
  const vs = await vaultState();
  if (!vs.hasPassphrase) return { ok: false, message: t('passkey.needPassphrase') };
  if (passphrase === null) return { ok: false, message: t('store.unlockFirst') };
  const pass = passphrase;
  const salt = randomBytes(32);
  const existing = await listPasskeys();
  let cred: Credential | null;
  try {
    cred = await navigator.credentials.create({
      publicKey: {
        rp: { name: t('passkey.rpName') },
        user: { id: randomBytes(16), name: t('passkey.userName'), displayName: t('passkey.userName') },
        challenge: randomBytes(32),
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 }
        ],
        excludeCredentials: existing.map((p) => ({ type: 'public-key' as const, id: unb64url(p.credentialId) })),
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
        timeout: 120_000,
        extensions: { prf: { eval: { first: salt } } }
      }
    });
  } catch (e) {
    return webauthnFailure(e);
  }
  if (!(cred instanceof PublicKeyCredential)) return { ok: false, message: t('passkey.cancelled') };
  const credentialId = b64url(cred.rawId);
  let output = prfOutput(cred);
  if (!output && !cred.getClientExtensionResults().prf?.enabled) return { ok: false, message: t('passkey.noPrf') };
  // Some authenticators give the PRF output only when the passkey is used, not when it is made: ask once more
  if (!output) {
    const r = await prfOf([{ credentialId, salt: toBase64(salt) }]);
    if (!r.ok) return { ok: false, message: r.message };
    output = r.output;
  }
  const meta = await getMeta();
  await putRec({ id: PASSKEY_PREFIX + credentialId, credentialId, salt: toBase64(salt), ...(await sealWithPrf(output, pass)), pid: meta?.pid ?? 'legacy', createdAt: Date.now() });
  changed();
  return { ok: true, message: t('passkey.added') };
}

export async function removePasskey(credentialId: string) {
  await delRec(PASSKEY_PREFIX + credentialId);
  changed();
}

/** Unlock with one of the registered passkeys */
export async function unlockWithPasskey(): Promise<Result> {
  const pid = (await getMeta())?.pid ?? 'legacy';
  const recs = (await passkeyRecs()).filter((p) => p.pid === pid);
  if (!recs.length) return { ok: false, message: t('passkey.none') };
  const r = await prfOf(recs);
  if (!r.ok) return { ok: false, message: r.message };
  const rec = recs.find((p) => p.credentialId === r.credentialId);
  if (!rec) return { ok: false, message: t('passkey.unknown') };
  let pass: string;
  try {
    pass = await openWithPrf(r.output, rec);
  } catch {
    return { ok: false, message: t('passkey.unknown') };
  }
  const res = await unlock(pass);
  if (res.ok) await putRec({ ...rec, lastUsedAt: Date.now() });
  return res;
}

export function lock() {
  if (passphrase === null && mem.size === 0) return;
  passphrase = null;
  mem.clear();
  broadcast();
  emit();
}

async function keyFor(id: string): Promise<string | undefined> {
  return mem.get(id) ?? (await getRec(id))?.key;
}

/**
 * The saved key itself, for showing it on the key page (it never leaves the vault page).
 * With a passphrase, it must be entered again even while unlocked, so an unlocked device left alone does not give the key away.
 */
export async function revealKey(id: string, pass = ''): Promise<{ ok: true; key: string } | { ok: false; message: string }> {
  const vs = await vaultState();
  if (vs.locked) return { ok: false, message: t('store.unlockFirst') };
  if (vs.hasPassphrase && !(await verify(pass))) return { ok: false, message: new WrongPassphraseError().message };
  const key = await keyFor(id);
  return key ? { ok: true, key } : { ok: false, message: t('store.noKey', { name: label(id) }) };
}

// ---- Sending with keys attached ----
/**
 * What a segment of an allowed path is made of: the letters, digits and `-._~:` the API paths and their parameters
 * (ids, model names) use, and nothing a server might decode again or read apart: no `%` (so no encoded, or doubly
 * encoded, `.`, `/` or `\`), no `;` (parameters some servers cut off), no `\`
 */
const SEGMENT = /^[A-Za-z0-9._~:-]+$/;
const DOTS = /^\.+$/;

/** Whether one path segment fits a pattern segment, where `*` stands for one parameter (without `:`, not only dots) */
function segmentFits(pattern: string, seg: string): boolean {
  const [head, tail] = pattern.split('*');
  if (head === undefined || tail === undefined) return seg === pattern;
  const param = seg.slice(head.length, seg.length - tail.length);
  return seg.length > head.length + tail.length && seg.startsWith(head) && seg.endsWith(tail) && !param.includes(':') && !DOTS.test(param);
}

/**
 * Whether a URL's path is one of these patterns (or, with anyPrefix, ends in one), segment by segment as it is sent.
 * A segment outside SEGMENT, a dot segment or an empty one (`//`, a trailing `/`) never matches; the query is not part of it
 */
function pathFits(patterns: string[], pathname: string, anyPrefix = false): boolean {
  const segs = pathname.slice(1).split('/');
  if (!segs.every((seg) => SEGMENT.test(seg) && !DOTS.test(seg))) return false;
  return patterns.some((p) => {
    const ps = p.slice(1).split('/');
    const end = segs.slice(-ps.length);
    return (anyPrefix ? segs.length >= ps.length : segs.length === ps.length) && ps.every((x, i) => end[i] !== undefined && segmentFits(x, end[i]));
  });
}

/** Why this account's key may not be sent to this URL (null when it may) */
export function refusal(id: string, url: string): string | null {
  const a = accountById(id);
  if (!a) return t('common.unsupportedProvider');
  const host = formatList(allowedHosts(id));
  const otherHost = t('store.hostMismatch', { name: a.label, host });
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return otherHost;
  }
  if (a.loopback) {
    // Any port of a loopback host: the address is the user's, set in the app
    if (!isLoopbackUrl(u)) return otherHost;
  } else {
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
    if ((u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) || u.username || u.password || u.host !== a.host) return otherHost;
  }
  return pathFits(a.paths, u.pathname, a.loopback) ? null : t('store.pathMismatch', { name: a.label, host, path: u.pathname });
}

export class KeyError extends Error {
  readonly kind: 'host-mismatch' | 'auth';
  constructor(kind: 'host-mismatch' | 'auth', message: string) {
    super(message);
    this.kind = kind;
  }
}

/**
 * Attaches the key and sends only when the URL is one of the account's API paths on its host.
 * @param candidate key to verify before saving (defaults to the stored key)
 */
export async function keyedFetch(id: string, url: string, init: RequestInit, candidate?: string): Promise<Response> {
  const kh = accountById(id)?.keyHeader;
  const refused = refusal(id, url);
  if (refused || !kh) throw new KeyError('host-mismatch', refused ?? t('common.unsupportedProvider'));
  const key = candidate ?? (await keyFor(id));
  if (!key) throw new KeyError('auth', t('store.noKey', { name: label(id) }));
  const headers = new Headers(init.headers);
  // Drop auth headers coming from the app and attach the key only to this provider's header
  for (const h of ['authorization', 'cookie', 'proxy-authorization', 'x-api-key', 'x-goog-api-key', 'api-key']) headers.delete(h);
  headers.set(kh.name, `${kh.prefix}${key}`);
  return fetch(url, { ...init, headers, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
}
