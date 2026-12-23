// Builds the security headers (Cloudflare Pages _headers format) in one place.
// The app and the key vault get separate allowed destinations (least privilege):
//   app:   only requests that need no key (model lists, providers used without a key, the price list at models.dev)
//   vault: requests that carry a key (LLMs, Tavily)
// Web pages are fetched only by the fetch page (its own CSP), never by the app
// Provider destinations come from src/lib/providers/endpoints.ts (including VITE_CUSTOM_PROVIDERS at build time, and
// every port of the loopback hosts for the server on the user's machine, whose address is set at runtime).
import { fetchRoutes } from './src/lib/fetcher/protocol';
import { appDirectOrigins, keyedProviderOrigins, type Env } from './src/lib/providers/endpoints';

/** An address's origin, also for the desktop app's own scheme (app://vault.nbl.localhost/), whose URL.origin is 'null' in Node */
const originOf = (url: string) => {
  const u = new URL(url);
  return `${u.protocol}//${u.host}`;
};

function origin(url: string | undefined, fallback: string): string {
  try {
    return url ? originOf(url) : fallback;
  } catch {
    return fallback;
  }
}

export function serviceOrigins(env: Env) {
  return {
    tavily: origin(env.VITE_TAVILY_BASE_URL, 'https://api.tavily.com'),
    /** The public price list the app reads when the user asks (src/lib/providers/read-prices.on-use.ts) */
    prices: origin(env.VITE_MODELS_DEV_BASE_URL, 'https://models.dev'),
    /** LLM providers the app calls directly */
    appProviders: appDirectOrigins(env),
    /** LLM providers the vault calls with a key attached */
    keyedProviders: keyedProviderOrigins(env)
  };
}

const COMMON = ['X-Content-Type-Options: nosniff', 'Referrer-Policy: no-referrer', 'Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()'];

/** CSP for the app. vaultOrigin / fetchOrigin: a vault / fetch page on a separate origin ('self' covers same-origin ones) */
export function appCsp(env: Env, vaultOrigin?: string, fetchOrigin?: string): string {
  const o = serviceOrigins(env);
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    // Videos play from stored data only (object URLs), never from another site
    'media-src blob:',
    "font-src 'self'",
    `connect-src 'self' ${[...o.appProviders, o.prices].join(' ')}`,
    // 'self': the sandbox (/sandbox/), and the vault and the fetch page while they are hosted with the app. Once those
    // have their own origins their same-origin copies are not built, so no framed page on this origin can reach out
    `frame-src ${["'self'", vaultOrigin, fetchOrigin].filter(Boolean).join(' ')}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    // Peer connections are outside every fetch directive: refused where the directive is enforced
    "webrtc 'block'",
    "require-trusted-types-for 'script'",
    'trusted-types dompurify app-sw app-pdf'
  ].join('; ');
}

/**
 * What code and pages in the sandbox reach, as the user chooses in Settings → Running code: only the sites the user
 * allows (LIBRARY_HOSTS at first; the others are asked about), any https or wss address, or nothing. Each is a sandbox page of its own (sandboxPage),
 * whose CSP the code in it cannot widen
 */
export type SandboxNetwork = 'web' | 'allowlist' | 'none';
export const SANDBOX_NETWORKS: readonly SandboxNetwork[] = ['allowlist', 'web', 'none'];

/** The sandbox page of a network, under the app's base path */
export const sandboxPage = (network: SandboxNetwork) => (network === 'none' ? 'sandbox/' : `sandbox/${network}/`);

/** The sites the sandbox may reach with allowed sites only, until the user changes them: the CDNs of npm and other packages, Google Fonts and PyPI */
export const LIBRARY_HOSTS = ['cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'unpkg.com', 'esm.sh', 'fonts.googleapis.com', 'fonts.gstatic.com', 'pypi.org', 'files.pythonhosted.org'];

/** A site the user may allow: a host name of two labels or more, with a port or not (no wildcard, scheme or path) */
export const isSiteHost = (h: string) => /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}(?::\d{1,5})?$/.test(h);

/**
 * CSP for the sandbox, opened in <iframe sandbox="allow-scripts allow-forms"> with no origin of its own. The HTML
 * and scripts it is given may run (inline, eval, workers from blob:), and reach in every fetch directive: on the web,
 * any https address (wss too for connections); with a list of hosts, those sites (https, and wss for connections;
 * anything that is not a host is left out); with none listed, nothing (images, media and fonts only from data: /
 * blob:). In every one a form's submit handlers run but the form goes nowhere; peer connections, outside every fetch
 * directive, are refused but on the web, in browsers that implement the webrtc directive. frameAncestors: only for the
 * header version
 */
export function sandboxCsp(reach: 'web' | readonly string[], frameAncestors = true): string {
  const hosts = reach === 'web' ? [] : reach.filter(isSiteHost);
  const sites = reach === 'web' ? ['https:'] : hosts.map((h) => `https://${h}`);
  const from = (...own: string[]) => [...own, ...sites].join(' ') || "'none'";
  return [
    "default-src 'none'",
    `script-src ${from("'unsafe-inline'", "'unsafe-eval'", 'blob:')}`,
    `style-src ${from("'unsafe-inline'")}`,
    `img-src ${from('data:', 'blob:')}`,
    `font-src ${from('data:')}`,
    `media-src ${from('data:', 'blob:')}`,
    'worker-src blob:',
    `connect-src ${reach === 'web' ? 'https: wss:' : from(...hosts.map((h) => `wss://${h}`))}`,
    `frame-src ${from()}`,
    "base-uri 'none'",
    "form-action 'none'",
    ...(reach === 'web' ? [] : ["webrtc 'block'"]),
    ...(frameAncestors ? ["frame-ancestors 'self'"] : [])
  ].join('; ');
}

/**
 * The CSP a sandbox page is served with: none's reaches nothing; the allowed sites' page has the web's, which it
 * narrows to the sites the app sends before anything runs on it (sandbox/sandbox.html)
 */
export const sandboxPageCsp = (network: SandboxNetwork, frameAncestors = true) => sandboxCsp(network === 'none' ? [] : 'web', frameAncestors);

/**
 * CSP for a worker started from the app's files (the PDF reader, pdf.js): a worker gets the CSP of its own script's
 * response, not the page's. It loads nothing, reaches nothing and compiles nothing (no eval, no WebAssembly): the
 * page fetches what pdf.js needs (character maps) and passes it in
 */
export function workerCsp(): string {
  return ["default-src 'none'", "require-trusted-types-for 'script'", "trusted-types 'none'"].join('; ');
}

/**
 * CSP for the fetch page: the one document that may reach any https address (it asks the user before each fetch).
 * Where it fetches through the shell's relay on its own origin (fetchRoutes: direct), it reaches no site itself: only
 * that relay, the user's relay and Jina Reader. appOrigins are the apps allowed to embed it ('self' when hosted
 * same-origin)
 */
export function fetchCsp(env: Env, appOrigins: string[]): string {
  const { direct, relay, jina } = fetchRoutes(env);
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    `connect-src ${direct ? ["'self'", relay && originOf(relay), originOf(jina)].filter(Boolean).join(' ') : 'https:'}`,
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${appOrigins.join(' ')}`,
    "object-src 'none'",
    "webrtc 'block'",
    "require-trusted-types-for 'script'",
    "trusted-types 'none'"
  ].join('; ');
}

/** CSP for the key vault. appOrigins are the apps allowed to embed it ('self' when hosted same-origin) */
export function vaultCsp(env: Env, appOrigins: string[]): string {
  const o = serviceOrigins(env);
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    `connect-src ${[...o.keyedProviders, o.tavily].join(' ')}`,
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${appOrigins.join(' ')}`,
    "object-src 'none'",
    "webrtc 'block'",
    "require-trusted-types-for 'script'",
    "trusted-types 'none'"
  ].join('; ');
}

/**
 * _headers for deploying the app (format shared by Cloudflare Pages and Workers static assets).
 * CSP is applied per document: the app page (/ and /index.html) and the same-origin vault (under /vault/), and to
 * workers: on assets/, where it only takes effect on a script that runs as a worker.
 * Writing "app CSP on /*, removed on /vault/*" would depend on "! Header" support,
 * and if removal fails the two CSPs stack and block the vault's requests, so we avoid it.
 * The app switches views via #, so no other path ever returns HTML (404).
 */
export function appHeadersFile(env: Env, base = '/'): string {
  const { vaultOrigin, fetchOrigin } = separateOrigins(env);
  const app = `  Content-Security-Policy: ${appCsp(env, vaultOrigin, fetchOrigin)}`;
  return [
    `${base}*`,
    ...COMMON.map((h) => '  ' + h),
    '  Cross-Origin-Opener-Policy: same-origin',
    '  Cross-Origin-Resource-Policy: same-origin',
    '',
    base,
    app,
    '',
    `${base}index.html`,
    app,
    '',
    `${base}assets/*`,
    `  Content-Security-Policy: ${workerCsp()}`,
    '',
    // DNS prefetch hints could carry data in host names (CSP does not cover them)
    `${base}sandbox/*`,
    '  X-DNS-Prefetch-Control: off',
    '',
    // Each sandbox page its own CSP, on paths no other's rule matches: a header set by two rules would be sent twice,
    // and the browser would hold the page to both
    ...SANDBOX_NETWORKS.flatMap((n) => {
      const csp = `  Content-Security-Policy: ${sandboxPageCsp(n)}`;
      const page = `${base}${sandboxPage(n)}`;
      return n === 'none' ? [page, csp, '', `${page}index.html`, csp, ''] : [`${page}*`, csp, ''];
    }),
    ...(vaultOrigin ? [] : [`${base}vault/*`, `  Content-Security-Policy: ${vaultCsp(env, ["'self'"])}`, '']),
    ...(fetchOrigin ? [] : [`${base}fetch/*`, `  Content-Security-Policy: ${fetchCsp(env, ["'self'"])}`, ''])
  ].join('\n');
}

/**
 * The vault and the fetch page on origins of their own (VITE_VAULT_URL / VITE_FETCH_URL). Then the app build leaves
 * out its same-origin copies: a page on the app's origin that may reach any address (the fetch page) or that holds
 * the keys (the vault) would be within reach of a script running in the app.
 */
export function separateOrigins(env: Env): { vaultOrigin?: string; fetchOrigin?: string } {
  return {
    vaultOrigin: env.VITE_VAULT_URL ? originOf(env.VITE_VAULT_URL) : undefined,
    fetchOrigin: env.VITE_FETCH_URL ? originOf(env.VITE_FETCH_URL) : undefined
  };
}

/** The CSPs of the app build's pages, by page path */
export function appPagePolicies(env: Env): Record<string, string> {
  const { vaultOrigin, fetchOrigin } = separateOrigins(env);
  return {
    '/index.html': appCsp(env, vaultOrigin, fetchOrigin),
    ...(vaultOrigin ? {} : { '/vault/index.html': vaultCsp(env, ["'self'"]) }),
    ...(fetchOrigin ? {} : { '/fetch/index.html': fetchCsp(env, ["'self'"]) })
  };
}

/**
 * The same CSP as a <meta> tag, for hosts that send no headers of their own (GitHub Pages). A meta CSP cannot carry
 * frame-ancestors, so there other sites can still embed the pages; everything else applies.
 */
export function cspMetaTag(policy: string): string {
  const kept = policy
    .split('; ')
    .filter((d) => !/^(frame-ancestors|report-uri|report-to|sandbox)\b/.test(d))
    .join('; ');
  return `<meta http-equiv="Content-Security-Policy" content="${kept.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}" />`;
}

/** The apps allowed to embed a vault or fetch page on its own origin (VITE_APP_ORIGIN, comma-separated) */
function embeddingApps(env: Env): string[] {
  const list = (env.VITE_APP_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean);
  return list.length ? list : ["'self'"];
}

/** CSP of a fetch page / vault hosted on a separate origin */
export const fetchPagePolicy = (env: Env) => fetchCsp(env, embeddingApps(env));
export const vaultPagePolicy = (env: Env) => vaultCsp(env, embeddingApps(env));

const separateHeaders = (policy: string) => ['/*', `  Content-Security-Policy: ${policy}`, ...COMMON.map((h) => '  ' + h), '  Cross-Origin-Resource-Policy: same-origin', ''].join('\n');

/** _headers for a fetch page hosted on a separate origin */
export const fetchHeadersFile = (env: Env) => separateHeaders(fetchPagePolicy(env));

/** _headers for a vault hosted on a separate origin */
export const vaultHeadersFile = (env: Env) => separateHeaders(vaultPagePolicy(env));
