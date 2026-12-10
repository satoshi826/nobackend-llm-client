import type { FetchFailure } from '../src/lib/fetcher/protocol';

/**
 * Whether fetching again might work: a server error or a site busy (5xx, 408, 425, 429), a site out of reach, the
 * connection broken off. Any other failure (the site has no such file or refuses it, a file too big, a redirect that
 * cannot be followed) would only repeat
 */
export function mayRetry(f: FetchFailure): boolean {
  switch (f.kind) {
    case 'status':
      return f.status >= 500 || f.status === 408 || f.status === 425 || f.status === 429;
    case 'unreachable':
    case 'broken':
      return true;
    case 'too-big':
    case 'bad-redirect':
    case 'redirects':
      return false;
  }
}
