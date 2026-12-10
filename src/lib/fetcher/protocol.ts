// Messages between the app and the fetch page (fetch/), a separate page that alone may reach any https address.
// The app opens it in a frame with the address to fetch; the page asks the user, fetches, and posts the result.
import { isOneOf, isRecord } from '../parse';

/** Largest file the fetch page passes on */
export const MAX_FETCH_BYTES = 20 * 1024 * 1024;

/**
 * read: a page's text for a model to read (may fall back to Jina Reader); save: a file kept as it is; page: a GET that
 * a page or code in the sandbox made and the site refused (CORS), fetched again (only with a relay)
 */
export type FetchMode = 'read' | 'save' | 'page';
/** How it was fetched: straight from the site, through the user's relay, or as text from Jina Reader (read only) */
const FETCH_VIAS = ['direct', 'relay', 'jina'] as const;
export type FetchVia = (typeof FETCH_VIAS)[number];

/**
 * The fetch page's ways to a site. direct: how it reaches the site from this computer: with the browser's own fetch
 * (''), or through an endpoint on the fetch page's own origin that fetches for it with a relay's rules and answers (the
 * desktop shell's, desktop/src-tauri/src/relay.rs); then the page reaches no site itself (its CSP). relay: the user's
 * relay for sites that refuse browsers (optional). jina: Jina Reader (reading only)
 */
export function fetchRoutes(env: Record<string, unknown>): { direct: string; relay: string; jina: string } {
  const read = (name: string) => {
    const v = env[name];
    return typeof v === 'string' ? v : '';
  };
  return { direct: read('VITE_FETCH_DIRECT_URL'), relay: read('VITE_FETCH_RELAY_URL'), jina: (read('VITE_JINA_BASE_URL') || 'https://r.jina.ai').replace(/\/+$/, '') };
}

/** The app's proof that it framed the page (sent once the page has loaded); the page shows nothing until then */
export const FETCH_HELLO = { type: 'fetch-hello' } as const;

/** What was fetched */
export interface Fetched {
  name: string;
  mime: string;
  data: ArrayBuffer;
  /** The address it came from (after redirects) */
  url: string;
  via: FetchVia;
}

/**
 * Where text of the conversation found in an address is: a file (its path), a message, a tool's result, the
 * instructions, or only the user's latest request
 */
export type LeakPlace = { kind: 'file'; name: string } | { kind: (typeof LEAK_KINDS)[number] };
const LEAK_KINDS = ['message', 'result', 'instructions', 'request'] as const;

/**
 * What the app found about an address the model asked for that did not appear in the conversation as it is (it was
 * put together): the parts of its href that appeared nowhere (start and end offsets), and text of the conversation
 * found in them. The fetch page always asks about such an address, also on a site not asked about
 */
export interface FetchCheck {
  composed: [number, number][];
  match?: { place: LeakPlace; text: string };
}

/**
 * A check as the fetch page takes it (from its address): null when there is none. One not in its shape still counts as
 * a put-together address, with nothing marked: it is asked about
 */
export function parseCheck(raw: string | null, href: string): FetchCheck | null {
  if (raw === null) return null;
  const unmarked: FetchCheck = { composed: [] };
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return unmarked;
  }
  if (!isRecord(v) || !Array.isArray(v.composed)) return unmarked;
  const composed: [number, number][] = [];
  let end = 0;
  for (const r of v.composed) {
    if (!Array.isArray(r)) return unmarked;
    const from: unknown = r[0];
    const to: unknown = r[1];
    if (typeof from !== 'number' || typeof to !== 'number' || !Number.isInteger(from) || !Number.isInteger(to) || from < end || to <= from || to > href.length) return unmarked;
    composed.push([from, to]);
    end = to;
  }
  const m = v.match;
  if (m === undefined) return { composed };
  const p = isRecord(m) ? m.place : undefined;
  const place: LeakPlace | null = !isRecord(p) ? null : p.kind === 'file' && typeof p.name === 'string' ? { kind: 'file', name: p.name.slice(0, 200) } : isOneOf(LEAK_KINDS, p.kind) ? { kind: p.kind } : null;
  if (!place || !isRecord(m) || typeof m.text !== 'string' || !m.text) return { composed };
  return { composed, match: { place, text: m.text.slice(0, MAX_MATCH_CHARS) } };
}

/** Most characters of a match shown in the question */
export const MAX_MATCH_CHARS = 120;

/** The app to a fetch page opened with mode=page, which stays open and takes the sandbox's requests in turn */
export type ToPageFetcher = { type: 'page-get'; id: string; url: string } | { type: 'page-cancel'; id: string };

/** A request from the app as the fetch page takes it: undefined when it is not in its shape */
export function parseToPageFetcher(raw: unknown): ToPageFetcher | undefined {
  if (!isRecord(raw) || typeof raw.id !== 'string') return undefined;
  const { type, id, url } = raw;
  if (type === 'page-cancel') return { type, id };
  return type === 'page-get' && typeof url === 'string' ? { type, id, url } : undefined;
}

/** Whether a message is the app's hello */
export const isFetchHello = (raw: unknown): boolean => isRecord(raw) && raw.type === FETCH_HELLO.type;

/**
 * Why a fetch did not succeed, as the fetch page tells the app (which tells the model): the site's answer, the site out
 * of reach (directly, or through the relay too), a file over MAX_FETCH_BYTES, a redirect to an address that is not
 * https, too many redirects, or the connection broken off
 */
export type FetchFailure =
  | { kind: 'status'; host: string; status: number }
  | { kind: 'unreachable'; host: string; relay: boolean }
  | { kind: 'too-big' }
  | { kind: 'bad-redirect'; host: string }
  | { kind: 'redirects'; host: string }
  | { kind: 'broken'; host: string };

/** A failure as the app takes it from the fetch page: null when it is not in its shape */
export function parseFailure(f: unknown): FetchFailure | null {
  if (!isRecord(f)) return null;
  if (f.kind === 'too-big') return { kind: 'too-big' };
  const host = typeof f.host === 'string' && f.host ? f.host.slice(0, 253) : null;
  if (!host) return null;
  const { status } = f;
  if (f.kind === 'status') return typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 999 ? { kind: 'status', host, status } : null;
  if (f.kind === 'unreachable') return { kind: 'unreachable', host, relay: f.relay === true };
  return f.kind === 'bad-redirect' || f.kind === 'redirects' || f.kind === 'broken' ? { kind: f.kind, host } : null;
}

export type FromFetcher =
  | { type: 'fetch-resize'; height: number }
  /** mode=page: it is asking the user (show it), or no longer (hide it) */
  | { type: 'page-asking'; asking: boolean }
  | ({ type: 'page-result'; id: string } & Fetched)
  | { type: 'page-error'; id: string; message: string }
  | ({ type: 'fetch-result' } & Fetched)
  /**
   * A fetch failed: the page shows why and may try again, and the app tells it if the user closes the page then; after
   * a failure no retry can fix, the page closes itself
   */
  | { type: 'fetch-failed'; failure: FetchFailure }
  /** Cancelled, closed after a failure, or the settings view closed: nothing was fetched */
  | { type: 'fetch-close' };

function parseFetched(v: Record<string, unknown>): Fetched | undefined {
  const { name, mime, data, url, via } = v;
  return typeof name === 'string' && typeof mime === 'string' && data instanceof ArrayBuffer && typeof url === 'string' && isOneOf(FETCH_VIAS, via) ? { name, mime, data, url, via } : undefined;
}

/** A message from the fetch page as the app takes it: undefined when it is not in its shape */
export function parseFromFetcher(raw: unknown): FromFetcher | undefined {
  if (!isRecord(raw)) return undefined;
  const { type, id } = raw;
  switch (type) {
    case 'fetch-resize':
      return typeof raw.height === 'number' ? { type, height: raw.height } : undefined;
    case 'page-asking':
      return typeof raw.asking === 'boolean' ? { type, asking: raw.asking } : undefined;
    case 'page-result': {
      const f = parseFetched(raw);
      return typeof id === 'string' && f ? { type, id, ...f } : undefined;
    }
    case 'page-error':
      return typeof id === 'string' && typeof raw.message === 'string' ? { type, id, message: raw.message } : undefined;
    case 'fetch-result': {
      const f = parseFetched(raw);
      return f && { type, ...f };
    }
    case 'fetch-failed': {
      const failure = parseFailure(raw.failure);
      return failure ? { type, failure } : undefined;
    }
    case 'fetch-close':
      return { type };
  }
  return undefined;
}

/** Only https addresses are fetched (no http, no data:, no file:, no credentials in the address) */
export function fetchableUrl(raw: string): URL | null {
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'https:' && !u.username && !u.password ? u : null;
  } catch {
    return null;
  }
}

/** A file name for what was fetched: Content-Disposition first, then the last part of the address */
export function nameFor(url: URL, disposition: string | null, mime: string): string {
  const fromHeader = disposition?.match(/filename\*=UTF-8''([^;]+)/i)?.[1] ?? disposition?.match(/filename="?([^";]+)"?/i)?.[1];
  let name = '';
  try {
    name = decodeURIComponent(fromHeader ?? url.pathname.split('/').filter(Boolean).pop() ?? '');
  } catch {
    name = fromHeader ?? '';
  }
  // oxlint-disable-next-line no-control-regex -- control characters are what it removes
  name = name.replace(/[\u0000-\u001f\u007f/\\]/g, '').trim();
  // Named after the host when the address has no file name (the host's dots are not an extension)
  const fromHost = !name;
  if (fromHost) name = url.hostname;
  if (fromHost || !/\.[a-z0-9]{1,8}$/i.test(name)) {
    const ext = EXT_FOR[mime];
    if (ext) name += `.${ext}`;
  }
  return name.slice(0, 120);
}

const EXT_FOR: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/csv': 'csv',
  'text/html': 'html',
  'application/json': 'json'
};
