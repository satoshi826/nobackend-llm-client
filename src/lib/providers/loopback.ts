// The one place a connection's address is set at runtime: a server on the user's own machine (endpoints.ts loopback).
// Only a loopback host is accepted, on any port. Shared by the app (the address field), the key vault (refusal) and
// the CSP (csp.config.ts), so it depends on no other module.

/**
 * The loopback hosts an address may name. Not [::1]: a CSP source cannot name an IPv6 address, so the app and the
 * vault could not reach it
 */
export const LOOPBACK_HOSTS = ['localhost', '127.0.0.1'];

/** CSP sources for every port of the loopback hosts, http and https */
export const LOOPBACK_ORIGINS = ['http', 'https'].flatMap((scheme) => LOOPBACK_HOSTS.map((h) => `${scheme}://${h}:*`));

/** Whether a URL is http(s) on a loopback host, with no user name or password */
export const isLoopbackUrl = (u: URL) => (u.protocol === 'http:' || u.protocol === 'https:') && LOOPBACK_HOSTS.includes(u.hostname) && !u.username && !u.password;

export type AddressProblem = 'notUrl' | 'notLoopback' | 'extras';

/**
 * An address as the user typed it, as a base URL (no trailing slash), or why it cannot be one. `http://` is assumed
 * when no scheme is given (localhost:1234/v1)
 */
export function loopbackAddress(text: string): { address: string } | { problem: AddressProblem } {
  const s = text.trim();
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `http://${s}`);
  } catch {
    return { problem: 'notUrl' };
  }
  if (u.username || u.password || u.search || u.hash) return { problem: 'extras' };
  if (!isLoopbackUrl(u)) return { problem: 'notLoopback' };
  return { address: `${u.origin}${u.pathname.replace(/\/+$/, '')}` };
}
