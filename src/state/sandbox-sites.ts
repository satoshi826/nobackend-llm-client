// What the sandbox reaches (Settings → Running code): the network chosen, and on Ask, the user's list
// of sites. The list is the user's own data (it tells what they use), so it is sealed with a passphrase
import { isSiteHost, LIBRARY_HOSTS, type SandboxNetwork, type SandboxReach, type SiteAnswer } from '../lib/sandbox/client';
import { defineFeatureSettings } from './feature-settings';
import { fieldsOf, stringsOf } from '../lib/parse';
import { saveSettings, settings } from './settings';

/** The user's list as stored; none stored: the libraries' hosts */
function sitesOf(v: unknown): { hosts: string[] } {
  const hosts = fieldsOf(v).hosts;
  return { hosts: Array.isArray(hosts) ? stringsOf(hosts) : [...LIBRARY_HOSTS] };
}
export const sandboxSites = defineFeatureSettings('sandboxSites', sitesOf, { sealed: true });

/**
 * What the sandbox reaches with `network` (the one chosen, by default; a model's: modelNetwork), with the sites given
 * allowed this once too
 */
export function sandboxReach(network: SandboxNetwork | 'webOff' = settings.value.sandboxNetwork, once: readonly string[] = []): SandboxReach {
  return network === 'allowlist' ? [...new Set([...sandboxSites.value.value.hosts, ...once])] : network;
}

/** Add sites to the list ("Always allow", or added in Settings) */
export async function allowSites(hosts: readonly string[]) {
  const had = sandboxSites.value.value.hosts;
  await sandboxSites.save({ hosts: [...had, ...hosts.filter((h) => isSiteHost(h) && !had.includes(h))] });
}

/**
 * Do as the user answered about sites the sandbox asked for: "always" adds them to the list, "all" lets it reach every
 * site from now on (no more asking). "once" is the asker's, which knows the run it is for
 */
export async function answerSites(a: SiteAnswer, hosts: readonly string[]) {
  if (a === 'always') await allowSites(hosts);
  else if (a === 'all') await saveSettings({ sandboxNetwork: 'web' });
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

// Sites allowed for the next run only (a bash line's code, preview_page), by conversation
const once = new Map<string, string[]>();
export const allowOnce = (key: string, hosts: readonly string[]) => void once.set(key, [...(once.get(key) ?? []), ...hosts]);
/** The sites allowed once for `key`, which this uses up */
export function takeOnce(key: string): string[] {
  const hosts = once.get(key) ?? [];
  once.delete(key);
  return hosts;
}
