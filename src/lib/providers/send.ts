// Sending a request to a provider: the address under its connection's base, with the connection's headers
import type { AuthRef, ProviderConfig, ProviderPreset, Transport } from './types';
import { sendOrFail } from './errors';

export function joinUrl(base: string, path: string): string {
  // "../x" climbs out of the base path (e.g. a model list kept beside /v1)
  if (path.startsWith('../')) return new URL(path, base.replace(/\/+$/, '') + '/').toString();
  return base.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '');
}

/**
 * Send a request to a provider (its connection's headers added). Not reaching it, or an error answer, throws a
 * ProviderFailure with the common error
 */
export function send(cfg: ProviderConfig, preset: ProviderPreset, transport: Transport, auth: AuthRef | undefined, path: string, init: RequestInit & { headers: Record<string, string> }): Promise<Response> {
  return sendOrFail(() => transport.fetch(joinUrl(cfg.baseUrl, path), { ...init, headers: { ...init.headers, ...cfg.headers } }, auth), preset.corsHint);
}
