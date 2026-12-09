// A parameter list held against the request bodies its provider's code builds (the parameter lists' tests): what the
// bodies carry that the list does not offer or set, and what the list offers or sets that no body carried
import type { ParamList } from './types';

/** Every place in a body: objects are followed down, anything else (arrays included) ends a path */
function pathsOf(value: unknown, at = ''): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return at ? [at] : [];
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  if (!entries.length) return at ? [at] : [];
  return entries.flatMap(([k, v]) => pathsOf(v, at ? `${at}.${k}` : k));
}

const under = (path: string, entry: string) => path === entry || path.startsWith(entry + '.');

/**
 * unlisted: places the bodies carry that no offered or set entry covers (an entry covers what lies under it);
 * unsent: offered or set entries that none of the bodies carried
 */
export function checkParams(list: ParamList, bodies: unknown[]): { unlisted: string[]; unsent: string[] } {
  const sent = [...new Set(bodies.flatMap((b) => pathsOf(b)))];
  const used = Object.entries(list)
    .filter(([, u]) => !('out' in u))
    .map(([k]) => k);
  return {
    unlisted: sent.filter((p) => !used.some((k) => under(p, k))),
    unsent: used.filter((k) => !sent.some((p) => under(p, k)))
  };
}
