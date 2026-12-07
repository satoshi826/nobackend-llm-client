// What the sandbox reaches (Settings → Running code): the network chosen, and with allowed sites only, the user's list
// of sites. The list is the user's own data (it tells what they use), so it is sealed with a passphrase
import { isSiteHost, LIBRARY_HOSTS, type SandboxNetwork, type SandboxReach } from '../lib/sandbox/client';
import { defineFeatureSettings } from './feature-settings';
import { settings } from './settings';

export const sandboxSites = defineFeatureSettings('sandboxSites', { hosts: [...LIBRARY_HOSTS] as string[] }, { sealed: true });

/** What the sandbox reaches with `network` (the one chosen, by default), with the sites given allowed this once too */
export function sandboxReach(network: SandboxNetwork = settings.value.sandboxNetwork, once: readonly string[] = []): SandboxReach {
  return network === 'allowlist' ? [...new Set([...sandboxSites.value.value.hosts, ...once])] : network;
}

/** Add sites to the list ("Always allow", or added in Settings) */
export async function allowSites(hosts: readonly string[]) {
  const had = sandboxSites.value.value.hosts;
  await sandboxSites.save({ hosts: [...had, ...hosts.filter((h) => isSiteHost(h) && !had.includes(h))] });
}

export const removeSite = (host: string) => sandboxSites.save({ hosts: sandboxSites.value.value.hosts.filter((h) => h !== host) });

/** A site as the user typed it (a host, or an address on it): its host, or null when it names none */
export function siteOf(text: string): string | null {
  const s = text.trim().toLowerCase();
  if (!s) return null;
  try {
    const host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(s) ? s : `https://${s}`).host;
    return isSiteHost(host) ? host : null;
  } catch {
    return null;
  }
}

// Sites allowed for the next run only (run_javascript, preview_page), by conversation
const once = new Map<string, string[]>();
export const allowOnce = (key: string, hosts: readonly string[]) => void once.set(key, [...(once.get(key) ?? []), ...hosts]);
/** The sites allowed once for `key`, which this uses up */
export function takeOnce(key: string): string[] {
  const hosts = once.get(key) ?? [];
  once.delete(key);
  return hosts;
}
