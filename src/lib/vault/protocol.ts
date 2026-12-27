// Message format between the key vault (a separate-origin iframe) and the app.
// The app never holds API keys; it only asks "attach this provider's key and send to this URL".

import type { KeyStatus } from '../keys/accounts';
import { ENDPOINTS } from '../providers/endpoints';
import { isOneOf, isRecord } from '../parse';

export const VAULT_PROTOCOL = 'nbl-vault/2';

/** How a send through the vault failed */
export const VAULT_ERROR_KINDS = ['host-mismatch', 'auth', 'aborted', 'network-or-cors'] as const;
export type VaultErrorKind = (typeof VAULT_ERROR_KINDS)[number];

/** App → vault (via MessagePort) */
export type ToVault =
  | { type: 'fetch'; id: string; providerId: string; url: string; method: 'GET' | 'POST'; headers: [string, string][]; body?: string }
  | { type: 'abort'; id: string }
  | { type: 'status' }
  /** Delete all keys (ack when done) */
  | { type: 'clear-all'; id: string };

/** The vault's last restore of its keys from its copy in localStorage, after its IndexedDB was found empty */
export interface KeysRestored {
  at: number;
  /** How many keys came back */
  keys: number;
}

/** Where the vault's IndexedDB is (src/lib/db/place.ts), and whether that storage says it is persisted */
export interface KeysPlace {
  bucket: boolean;
  persisted: boolean;
}

/** Vault → app (via MessagePort) */
export type FromVault =
  | { type: 'status'; providers: Record<string, KeyStatus>; restored?: KeysRestored; place?: KeysPlace }
  /** Instead of the status: the browser's storage refuses to be read */
  | { type: 'unreadable' }
  | { type: 'ack'; id: string }
  | { type: 'head'; id: string; status: number; statusText: string; headers: [string, string][] }
  | { type: 'chunk'; id: string; chunk: Uint8Array }
  | { type: 'end'; id: string }
  | { type: 'error'; id: string; kind: VaultErrorKind; message: string }
  /** The vault speaks another version of this protocol (it was deployed apart from the app): nothing else follows */
  | { type: 'mismatch'; protocol: string };

/** A vault view → the app around it (window.postMessage): its content's height, or Esc pressed in it */
export type FromVaultView = { type: 'vault-resize'; height: number } | { type: 'vault-escape' };

/** Response headers the vault may relay (nothing related to keys or cookies) */
export const PASSTHROUGH_HEADERS = [
  ...new Set(['content-type', 'retry-after', 'x-ratelimit-remaining-requests', 'x-ratelimit-remaining-tokens', ...Object.values(ENDPOINTS).flatMap((e) => e.responseHeaders ?? [])].map((h) => h.toLowerCase()))
];

/** A list of string pairs (headers) */
export function parseStringPairs(v: unknown): [string, string][] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: [string, string][] = [];
  for (const p of v) {
    if (!Array.isArray(p) || p.length !== 2) return undefined;
    const name: unknown = p[0];
    const value: unknown = p[1];
    if (typeof name !== 'string' || typeof value !== 'string') return undefined;
    out.push([name, value]);
  }
  return out;
}

/** A message from the app, or undefined when it is not exactly one */
export function parseToVault(raw: unknown): ToVault | undefined {
  if (!isRecord(raw)) return undefined;
  const { type, id } = raw;
  if (type === 'status') return { type };
  if (typeof id !== 'string') return undefined;
  switch (type) {
    case 'abort':
    case 'clear-all':
      return { type, id };
    case 'fetch': {
      const { providerId, url, method, body } = raw;
      const headers = parseStringPairs(raw.headers);
      if (typeof providerId !== 'string' || typeof url !== 'string' || (method !== 'GET' && method !== 'POST') || !headers) return undefined;
      if (body !== undefined && typeof body !== 'string') return undefined;
      return { type, id, providerId, url, method, headers, ...(body !== undefined && { body }) };
    }
  }
  return undefined;
}

const parseKeyStatus = (v: unknown): KeyStatus | undefined =>
  isRecord(v) && typeof v.present === 'boolean' ? { present: v.present } : undefined;

/** A message from the vault, or undefined when it is not exactly one */
export function parseFromVault(raw: unknown): FromVault | undefined {
  if (!isRecord(raw)) return undefined;
  const { type, id } = raw;
  if (type === 'mismatch') return typeof raw.protocol === 'string' ? { type, protocol: raw.protocol } : undefined;
  if (type === 'unreadable') return { type };
  if (type === 'status') {
    if (!isRecord(raw.providers)) return undefined;
    const providers: Record<string, KeyStatus> = {};
    for (const [k, v] of Object.entries(raw.providers)) {
      const s = parseKeyStatus(v);
      if (!s) return undefined;
      providers[k] = s;
    }
    const r = raw.restored;
    const restored = isRecord(r) && typeof r.at === 'number' && typeof r.keys === 'number' ? { at: r.at, keys: r.keys } : undefined;
    const p = raw.place;
    const place = isRecord(p) && typeof p.bucket === 'boolean' && typeof p.persisted === 'boolean' ? { bucket: p.bucket, persisted: p.persisted } : undefined;
    return { type, providers, ...(restored ? { restored } : {}), ...(place ? { place } : {}) };
  }
  if (typeof id !== 'string') return undefined;
  switch (type) {
    case 'ack':
    case 'end':
      return { type, id };
    case 'head': {
      const { status, statusText } = raw;
      const headers = parseStringPairs(raw.headers);
      return typeof status === 'number' && typeof statusText === 'string' && headers ? { type, id, status, statusText, headers } : undefined;
    }
    case 'chunk':
      return raw.chunk instanceof Uint8Array ? { type, id, chunk: raw.chunk } : undefined;
    case 'error': {
      const { kind, message } = raw;
      return isOneOf(VAULT_ERROR_KINDS, kind) && typeof message === 'string' ? { type, id, kind, message } : undefined;
    }
  }
  return undefined;
}

/** A message from a vault view, or undefined when it is not exactly one */
export function parseFromVaultView(raw: unknown): FromVaultView | undefined {
  if (!isRecord(raw)) return undefined;
  const { type, height } = raw;
  if (type === 'vault-escape') return { type };
  return type === 'vault-resize' && typeof height === 'number' ? { type, height } : undefined;
}
