// Addresses of the connections on the user's machine (endpoints.ts loopback), as set in Settings → Connections. Only
// a loopback address is kept or used: the key vault refuses any other with the key, and the CSP without one
import { computed } from '@preact/signals';
import { ENDPOINTS } from '../lib/providers/endpoints';
import { loopbackAddress, type AddressProblem } from '../lib/providers/loopback';
import { saveSettings, settings } from './settings';

const stored = computed(() => settings.value.addresses);

/** Where a connection on this machine is reached: the address set, while it is a loopback one, else its default */
export function addressOf(id: string): string {
  const typed = Object.hasOwn(stored.value, id) ? stored.value[id] : undefined;
  const set = typed === undefined ? undefined : loopbackAddress(typed);
  if (set && 'address' in set) return set.address;
  const e = ENDPOINTS[id];
  if (!e) throw new Error(`No connection ${id}`);
  return e.baseUrl;
}

/** Sets a connection's address as typed; what is wrong with it, when it is not a loopback address */
export async function setAddress(id: string, text: string): Promise<AddressProblem | null> {
  const r = loopbackAddress(text);
  if ('problem' in r) return r.problem;
  await saveSettings({ addresses: { ...settings.value.addresses, [id]: r.address } });
  return null;
}
