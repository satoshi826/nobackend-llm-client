// What every image and video provider shares: what a call takes, its errors, sending, and reading what comes back.
import type { Endpoint } from '../../lib/providers/endpoints';
import type { AuthRef, ProviderError, Transport } from '../../lib/providers/types';
import { ProviderFailure, sendOrFail } from '../../lib/providers/errors';
import { fromBase64 } from '../../lib/base64';
import { fieldsOf, listOf } from '../../lib/parse';

/** What a media provider needs of its connection (lib/providers/endpoints.ts) */
export type Connection = Pick<Endpoint, 'id' | 'baseUrl'>;

/** What a call to a provider takes: its connection and that connection's own settings, its key (through the vault), its abort signal */
export interface CallContext {
  config: Connection;
  /** The connection's own settings (its preset's ProviderSetting values) */
  settings: Record<string, boolean>;
  auth: AuthRef | undefined;
  transport: Transport;
  signal?: AbortSignal;
}

/** Who sees a model's prompt, as its list says: kept private, passed on without the user's name, or not known */
export const MODEL_PRIVACIES = ['private', 'anonymized', 'unknown'] as const;
export type ModelPrivacy = (typeof MODEL_PRIVACIES)[number];

/** Who sees the prompt, for the input box, the answer and the tool's approval card */
export interface PrivacyLabel {
  tone: 'green' | 'amber' | 'zinc';
  label: string;
  title: string;
}

/** A provider's error with what it suggests instead, after a content-policy rejection */
export class MediaApiError extends ProviderFailure {
  readonly suggestion?: { prompt?: string; model?: string };
  constructor(error: ProviderError, suggestion?: { prompt?: string; model?: string }) {
    super(error);
    this.suggestion = suggestion;
  }
}

/**
 * Send a request: not reaching the provider, or an error answer, throws a ProviderFailure. rejected: the provider's
 * own reading of an error answer, tried first
 */
export const send = (c: Pick<CallContext, 'transport' | 'auth'>, url: string, init: RequestInit, rejected?: (status: number, body: unknown) => ProviderFailure | undefined) =>
  sendOrFail(() => c.transport.fetch(url, init, c.auth), undefined, rejected);

export const jsonPost = (body: unknown, signal?: AbortSignal): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
  body: JSON.stringify(body),
  signal
});

/** GET a JSON answer */
export async function getJson(c: Pick<CallContext, 'transport' | 'auth' | 'signal'>, url: string): Promise<unknown> {
  const res = await send(c, url, { method: 'GET', headers: { Accept: 'application/json' }, signal: c.signal });
  const data: unknown = await res.json();
  return data;
}

/** GET a model list and map its entries (found in data.data unless list says otherwise), dropping the ones map rejects */
export async function fetchModelList<M>(c: Pick<CallContext, 'transport' | 'auth'>, url: string, map: (raw: unknown) => M | null, list: (data: unknown) => unknown = (data) => fieldsOf(data).data): Promise<M[]> {
  return listOf(list(await getJson(c, url))).map(map).filter((m) => m !== null);
}

// Reading a provider's JSON answer: each level may be missing or of another type, and reads as empty or undefined then


/** The image type from its first bytes (PNG, JPEG, WebP, GIF); PNG when unknown */
export function sniffMime(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
  if (bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return 'image/png';
}

/** The images of an OpenAI-style answer (data[].b64_json): each of the type `type` gives for its entry, else of the type its bytes show */
export function b64Images(data: unknown, type?: (entry: Record<string, unknown>) => string): Blob[] {
  return listOf(fieldsOf(data).data).flatMap((x) => {
    const entry = fieldsOf(x);
    if (typeof entry.b64_json !== 'string') return [];
    const bytes = fromBase64(entry.b64_json);
    return [new Blob([bytes], { type: type?.(entry) ?? sniffMime(bytes) })];
  });
}

