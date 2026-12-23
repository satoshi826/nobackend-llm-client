// Sending a request to a provider: the address under its connection's base, with the connection's headers
import type { AuthRef, ProviderConfig, ProviderPreset, Transport } from './types';
import { ProviderFailure, sendOrFail } from './errors';

export function joinUrl(base: string, path: string): string {
  // "../x" climbs out of the base path (e.g. a model list kept beside /v1)
  if (path.startsWith('../')) return new URL(path, base.replace(/\/+$/, '') + '/').toString();
  return base.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '');
}

/**
 * Send a request to a provider (its connection's headers added). Not reaching it, or an error answer, throws a
 * ProviderFailure with the common error
 */
export async function send(cfg: ProviderConfig, preset: ProviderPreset, transport: Transport, auth: AuthRef | undefined, path: string, init: RequestInit & { headers: Record<string, string> }): Promise<Response> {
  try {
    return await sendOrFail(() => transport.fetch(joinUrl(cfg.baseUrl, path), { ...init, headers: { ...init.headers, ...cfg.headers } }, auth), preset.corsHint);
  } catch (e) {
    if (!preset.unreached || !(e instanceof ProviderFailure) || e.error.kind !== 'network-or-cors') throw e;
    // The common words stand when what says more cannot be loaded (the app itself is offline)
    throw new ProviderFailure({ ...e.error, ...(await preset.unreached(cfg.baseUrl).catch(() => undefined)) });
  }
}
