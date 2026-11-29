import { describe, expect, it } from 'vitest';
import { mayRetry } from './retry';

describe('mayRetry', () => {
  it('tries again after a server error, a busy site, a site out of reach or a broken connection', () => {
    for (const status of [500, 502, 503, 504, 408, 425, 429]) expect(mayRetry({ kind: 'status', host: 'a.example', status })).toBe(true);
    expect(mayRetry({ kind: 'unreachable', host: 'a.example', relay: false })).toBe(true);
    expect(mayRetry({ kind: 'unreachable', host: 'a.example', relay: true })).toBe(true);
    expect(mayRetry({ kind: 'broken', host: 'a.example' })).toBe(true);
  });

  it('does not after an answer or a limit that would repeat', () => {
    for (const status of [400, 401, 403, 404, 410, 451]) expect(mayRetry({ kind: 'status', host: 'a.example', status })).toBe(false);
    expect(mayRetry({ kind: 'too-big' })).toBe(false);
    expect(mayRetry({ kind: 'bad-redirect', host: 'a.example' })).toBe(false);
    expect(mayRetry({ kind: 'redirects', host: 'a.example' })).toBe(false);
  });
});
