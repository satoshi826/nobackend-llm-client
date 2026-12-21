// Key state. The keys themselves live only in the key vault (a separate page); the main app only knows whether each is set.
import { messageOf } from '../lib/parse';
import { signal } from '@preact/signals';
import { vault, vaultIsolated } from '../lib/vault/client';
import { EMPTY_KEY_STATUS, type KeyStatus } from '../lib/keys/accounts';
import type { AuthRef } from '../lib/providers/types';
import type { KeysRestored } from '../lib/vault/protocol';
import { showToast } from './ui';

export const keyInfos = signal<Record<string, KeyStatus>>({});
/** Whether the vault's status has been received at least once (until then keyInfos is a placeholder) */
export const vaultStatusKnown = signal(false);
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
    vault.onStatus((st, restored) => {
      keyInfos.value = st;
      keysRestored.value = restored ?? null;
      vaultStatusKnown.value = true;
    });
  }
  try {
    await vault.requestStatus();
  } catch (e) {
    showToast(messageOf(e), 'error');
  }
}

/** Delete all API keys (asks the vault, because the main app cannot delete a cross-origin vault's keys directly) */
export async function clearAllKeys() {
  await vault.clearAll();
}

// ---- Old keys left on the main app's origin after moving to a cross-origin vault ----
const LOCAL_KEY_DB = 'key-vault';
export const leftoverLocalKeys = signal(false);

/** The copy a vault on this origin kept of its keys (vault/store.ts) */
export const LOCAL_KEY_COPY = 'key-vault:keys';

export async function checkLeftoverLocalKeys() {
  if (!vaultIsolated) return;
  const dbs = (await indexedDB.databases?.()) ?? [];
  leftoverLocalKeys.value = dbs.some((d) => d.name === LOCAL_KEY_DB) || localStorage.getItem(LOCAL_KEY_COPY) !== null;
}

export async function clearLeftoverLocalKeys() {
  localStorage.removeItem(LOCAL_KEY_COPY);
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(LOCAL_KEY_DB);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
  leftoverLocalKeys.value = false;
}
