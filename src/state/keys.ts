// Key state. The keys themselves live only in the key vault (a separate page); the main app only knows whether each is set.
import { inTime } from '../lib/in-time';
import { messageOf } from '../lib/parse';
import { signal } from '@preact/signals';
import { clearDatabase, isStored } from '../lib/db/place';
import { vault, vaultIsolated } from '../lib/vault/client';
import { EMPTY_KEY_STATUS, type KeyStatus } from '../lib/keys/accounts';
import type { AuthRef } from '../lib/providers/types';
import type { KeysPlace, KeysRestored } from '../lib/vault/protocol';

export const keyInfos = signal<Record<string, KeyStatus>>({});
/** Whether the vault's status has been received at least once (until then keyInfos is a placeholder) */
export const vaultStatusKnown = signal(false);
/** Why the status was not received (empty: it was, or is still waited for): shown where keys are set, as without it the connections look never made */
export const keysUnread = signal('');
/** Where the vault says its keys are (diagnostics) */
export const keysPlace = signal<KeysPlace | null>(null);
/** When the vault last brought its keys back from its copy in localStorage (diagnostics) */
export const keysRestored = signal<KeysRestored | null>(null);

export function keyStatus(id: string): KeyStatus {
  return keyInfos.value[id] ?? EMPTY_KEY_STATUS;
}

/** Whether the key is usable */
export function keyReady(id: string): boolean {
  return keyStatus(id).present;
}

/** Directive asking the vault to attach the key to a request (undefined when no key is usable, i.e. send without a key) */
export function authFor(id: string): AuthRef | undefined {
  return keyReady(id) ? { keyId: id } : undefined;
}

let subscribed = false;
export async function connectKeys() {
  if (!subscribed) {
    subscribed = true;
    vault.onStatus((st, { restored, place }) => {
      keyInfos.value = st;
      keysRestored.value = restored ?? null;
      keysPlace.value = place ?? null;
      vaultStatusKnown.value = true;
      keysUnread.value = '';
    });
  }
  try {
    await vault.requestStatus();
  } catch (e) {
    keysUnread.value = messageOf(e);
  }
}

// ---- Old keys left on the main app's origin after moving to a cross-origin vault ----
const LOCAL_KEY_DB = 'key-vault';
export const leftoverLocalKeys = signal(false);

/** The copy a vault on this origin kept of its keys (vault/store.ts) */
const LOCAL_KEY_COPY = 'key-vault:keys';

export async function checkLeftoverLocalKeys() {
  if (!vaultIsolated) return;
  leftoverLocalKeys.value = (await isStored(LOCAL_KEY_DB)) || localStorage.getItem(LOCAL_KEY_COPY) !== null;
}

/** @returns whether they are gone */
function clearLocalKeys(): Promise<boolean> {
  localStorage.removeItem(LOCAL_KEY_COPY);
  return clearDatabase(LOCAL_KEY_DB);
}

/** @returns whether they are gone: the notice of them stays until they are */
export async function clearLeftoverLocalKeys(): Promise<boolean> {
  const gone = await clearLocalKeys();
  leftoverLocalKeys.value = !gone;
  return gone;
}

/** The longest a vault that does not answer holds up the deletion of the rest */
const CLEAR_MS = 3000;

/**
 * Deletes all API keys on this origin and in the vault, which alone can delete them on an origin of its own.
 * @returns whether they are gone, as far as can be told
 */
export async function clearAllKeys(): Promise<boolean> {
  const cleared = await inTime(vault.clearAll(), CLEAR_MS).then(
    () => true,
    () => false
  );
  const gone = await clearLocalKeys();
  return vaultIsolated ? cleared : gone;
}
