import type { ProviderError, ProviderErrorKind } from './types';
import { t as tp } from './messages';
import { inEnglish, TranslatedError } from '../i18n';
import { fieldsOf, isRecord } from '../parse';

export class ProviderFailure extends Error {
  readonly error: ProviderError;
  constructor(error: ProviderError) {
    super(error.message);
    this.error = error;
  }
}

/** Normalize an HTTP error response into a ProviderError. Body and header contents are used only for display and never logged. */
export async function errorFromResponse(res: Response): Promise<ProviderError> {
  return classifyError(res.status, await bodyOf(res), res.headers.get('retry-after'));
}

/** An error response's body as JSON (null when it is not) */
async function bodyOf(res: Response): Promise<unknown> {
  try {
    const text = await res.text();
    const json: unknown = text ? JSON.parse(text) : null;
    return json;
  } catch {
    return null;
  }
}

/** What an error body says, in the fieldsOf classifyError reads */
interface ErrorBody {
  /** The provider's own words */
  said?: string;
  /** Its codes (code, type, status names, reasons), lowercased and joined */
  codes: string;
  /** The HTTP status it names, for an error sent inside a stream */
  status?: number;
  /** Moderation's reasons are given (OpenRouter's 403 for flagged input) */
  flagged: boolean;
  /** It asks for a payment protocol (x402) */
  asksPayment: boolean;
  /** How long to wait, in seconds (retry_after) */
  retryAfter?: number;
  /** How long to wait, as Gemini's RetryInfo says it ("17s") */
  retryDelay?: string;
  /** The parameter it names as the cause */
  param?: string;
}

/**
 * The fieldsOf of an error body ({ error: { message, code, type, param, ... } }, { error: "..." }, { message }, { detail }
 * or Gemini's google.rpc shape)
 */
function parseErrorBody(raw: unknown): ErrorBody {
  const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  const body = fieldsOf(raw);
  const err = isRecord(body.error) ? body.error : body;
  const meta = fieldsOf(err.metadata);
  const details = Array.isArray(err.details) ? err.details.map(fieldsOf) : [];
  const codes = [err.code, err.type, err.status, body.code, meta.error_type, fieldsOf(err.details).error_code, ...details.map((d) => d.reason)];
  return {
    said: text(body.error) ?? text(err.message) ?? text(body.message) ?? text(body.detail) ?? text(fieldsOf(body.details).message),
    codes: codes
      .filter((x) => typeof x === 'string')
      .join(' ')
      .toLowerCase(),
    status: [err.code, err.status, body.status].find((x) => typeof x === 'number'),
    flagged: Array.isArray(meta.reasons),
    asksPayment: body.x402Version !== undefined || Array.isArray(body.accepts),
    retryAfter: [err.retry_after, body.retry_after].find((x) => typeof x === 'number'),
    retryDelay: details.map((d) => d.retryDelay).find((x) => typeof x === 'string'),
    param: text(err.param)
  };
}

/**
 * How each kind is told apart, in this order, by the error's codes (code, type, status names, reasons; lowercased) and
 * by its message. Codes come first; a message pattern covers providers that only say it in words
 */
const SIGNS: [ProviderErrorKind, RegExp, RegExp | null][] = [
  [
    'content-policy',
    /content_?policy|content_filter|moderation|flagged|safety|prohibited|request_declined|blocklist/,
    /content[\s_]?(management )?polic|safety (system|filter)|flagged|moderation|violates? (our|the|its) (usage |content )?polic/i
  ],
  [
    'insufficient-balance',
    /insufficient_(balance|quota|credits?|funds)|credit_balance|spend_limit|usage_limit|billing|payment_required|budget_exceeded|not_enough_balance|balance_required/,
    /credit balance is too low|insufficient (usd |diem )?(or diem )?(balance|credits?|funds)|reached your specified api usage limits|budget has been exceeded|out of credits/i
  ],
  [
    'model-unavailable',
    /model_not_found|model_not_allowed|model_not_available|model_access_denied|pro_only_model|invalid_model|model_offline|all_fallbacks_failed|no_fallback_available/,
    /\bmodels?\b.*\b(not found|does not exist|not available|not supported|not allowed|decommissioned)|invalid model/i
  ],
  [
    'context-length',
    /context_length|context_window|too_many_tokens|string_above_max_length|request_too_large|payload_too_large/,
    /context (length|window)|prompt is too long|too many tokens|input token count .*exceeds|maximum number of tokens allowed|reduce the length of the messages|input is too long|tokens .*must be <=/i
  ],
  ['overloaded', /overloaded|capacity|unavailable|no_available/, /overloaded|at capacity|no instances available|high demand|\bbusy\b/i],
  ['rate-limit', /rate_limit|too_many_requests|resource_exhausted|throttl|quota_exceeded|slow_down/, null],
  ['auth', /authentication|invalid_api_key|api_key_invalid|unauthenticated|permission|unauthorized|invalid_key|expired_key|token_not_found|auth_error/, null],
  ['timeout', /timeout|deadline_exceeded/, null]
];

/** The kind an HTTP status says on its own, when nothing in the body says more */
function kindOfStatus(status: number | undefined, body: ErrorBody): ProviderErrorKind {
  if (status === undefined) return 'server';
  if (status === 401 || status === 403) return 'auth';
  // A 402 that asks for a payment protocol (x402) means no key was sent
  if (status === 402) return body.asksPayment ? 'auth' : 'insufficient-balance';
  if (status === 404) return 'model-unavailable';
  if (status === 413) return 'context-length';
  if (status === 429) return 'rate-limit';
  if (status === 408 || status === 504 || status === 524) return 'timeout';
  if (status === 498 || status === 503 || status === 529) return 'overloaded';
  return status >= 400 && status < 500 ? 'bad-request' : 'server';
}

/**
 * The common error of a provider's error answer: the HTTP status (absent for one sent inside a stream), its body (as
 * received) and its retry-after header
 */
export function classifyError(status: number | undefined, raw: unknown, retryAfter?: string | null): ProviderError {
  const body = parseErrorBody(raw);
  const { said, codes } = body;
  const httpStatus = status ?? body.status;
  const kind: ProviderErrorKind =
    httpStatus === 403 && body.flagged
      ? 'content-policy'
      : (SIGNS.find(([, c, m]) => c.test(codes) || (!!m && !!said && m.test(said)))?.[0] ?? kindOfStatus(httpStatus, body));
  const retryAfterMs = kind === 'rate-limit' || kind === 'overloaded' ? waitOf(retryAfter, body) : undefined;
  return {
    kind,
    status: httpStatus,
    message: messageOf(kind, retryAfterMs),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    detail: detailOf(said),
    ...(body.param ? { param: body.param } : {})
  };
}

/**
 * A provider's error as a tool's (web_search, generate_image, a page reader's call): its card shows it as it is, the
 * model reads its kind's text in English with the provider's own words
 */
export function providerToolError(e: ProviderError): TranslatedError {
  const said = inEnglish(() => messageOf(e.kind, e.retryAfterMs));
  return new TranslatedError(() => e.message, e.detail ? `${said} The provider said: ${e.detail}` : said);
}

/**
 * The text of an error as a chat answer shows it. Its notice offers another model wherever it offers to regenerate, so
 * a rate limit with no wait known says so too: a daily limit may be the model's own (Gemini's are)
 */
export function answerErrorText(e: ProviderError): string {
  return e.kind === 'rate-limit' && !e.retryAfterMs ? tp('error.rateLimitOrOther') : e.message;
}

/** The text of each kind: what happened, then what to do */
function messageOf(kind: ProviderErrorKind, retryAfterMs?: number): string {
  switch (kind) {
    case 'aborted':
      return tp('stream.stopped');
    case 'auth':
      return tp('error.auth');
    case 'insufficient-balance':
      return tp('error.balance');
    case 'rate-limit':
      return retryAfterMs ? tp('error.rateLimitAfter', { seconds: Math.ceil(retryAfterMs / 1000) }) : tp('error.rateLimit');
    case 'model-unavailable':
      return tp('error.model');
    case 'context-length':
      return tp('error.contextLength');
    case 'content-policy':
      return tp('error.policy');
    case 'overloaded':
      return tp('error.overloaded');
    case 'timeout':
      return tp('error.timeout');
    case 'bad-request':
      return tp('error.badRequest');
    case 'network-or-cors':
      return tp('error.network');
    case 'server':
    case 'host-mismatch':
      return tp('error.server');
  }
}

/** How long the provider asks to wait: the retry-after header, a retry_after field (seconds) or Gemini's RetryInfo ("17s") */
function waitOf(header: string | null | undefined, body: ErrorBody): number | undefined {
  const fromHeader = parseRetryAfter(header);
  if (fromHeader !== undefined) return fromHeader;
  if (body.retryAfter !== undefined) return body.retryAfter * 1000;
  const n = body.retryDelay !== undefined ? parseFloat(body.retryDelay) : NaN;
  return Number.isFinite(n) ? n * 1000 : undefined;
}

/** Key-like strings: known key prefixes, Google keys, and long random tokens (mixed case with digits, or hex) */
const KEYLIKE = /\b(?:sk|pk|rk|gsk|csk|xai|nvapi|tvly|jina)[-_][\w*-]{6,}|\bAIza[\w-]{20,}|\b(?=[\w-]*\d)(?=[\w-]*[A-Z])(?=[\w-]*[a-z])[\w-]{32,}|\b[a-f0-9]{32,}\b/g;
const DETAIL_MAX = 600;

/** The provider's own words for the details: key-like strings taken out (some providers echo part of the key), cut short */
export function detailOf(text: string | undefined): string | undefined {
  const s = text?.replace(KEYLIKE, '•••').trim();
  if (!s) return undefined;
  return s.length > DETAIL_MAX ? s.slice(0, DETAIL_MAX) + '…' : s;
}

/** When fetch itself fails (no response). Browsers report CORS failures only as "Failed to fetch". */
export function errorFromFetchFailure(err: unknown, corsHint?: string): ProviderError {
  if (isAbort(err)) return { kind: 'aborted', message: tp('stream.stopped') };
  return { kind: 'network-or-cors', message: tp('error.network'), hint: corsHint };
}

/**
 * Send a request: not reaching the provider, or an error answer, throws a ProviderFailure (the common error).
 * rejected: the caller's own reading of an error answer (its status and JSON body), tried first
 */
export async function sendOrFail(send: () => Promise<Response>, corsHint?: string, rejected?: (status: number, body: unknown) => ProviderFailure | undefined): Promise<Response> {
  let res: Response;
  try {
    res = await send();
  } catch (e) {
    // The key vault reports not reaching the provider in its own words: it gets the same text and hint as a request without a key
    throw e instanceof ProviderFailure && e.error.kind !== 'network-or-cors' ? e : new ProviderFailure(errorFromFetchFailure(e, corsHint));
  }
  if (!res.ok) {
    const body = await bodyOf(res);
    throw rejected?.(res.status, body) ?? new ProviderFailure(classifyError(res.status, body, res.headers.get('retry-after')));
  }
  return res;
}

/** The common error of what a request threw: the one it carries, or that of a fetch that failed */
export const failureOf = (e: unknown): ProviderError => (e instanceof ProviderFailure ? e.error : errorFromFetchFailure(e));

export function isAbort(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'name' in err && err.name === 'AbortError';
}

function parseRetryAfter(v?: string | null): number | undefined {
  if (!v) return undefined;
  const n = Number(v);
  if (Number.isFinite(n)) return n * 1000;
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.max(0, t - Date.now()) : undefined;
}
