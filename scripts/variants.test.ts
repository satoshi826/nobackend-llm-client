import { describe, expect, it } from 'vitest';
import { appCsp, fetchPagePolicy, separateOrigins, vaultCsp } from '../csp.config';
import { endpointsOf } from '../src/lib/providers/endpoints';
import { LOOPBACK_ORIGINS } from '../src/lib/providers/loopback';
import { DESKTOP_DOMAIN, DESKTOP_SCHEME, VARIANTS } from './variants';

const directive = (csp: string, name: string) => csp.split('; ').find((d) => d.startsWith(`${name} `))!.split(' ').slice(1);
const local = (sources: string[]) => sources.filter((s) => /^https?:\/\/(localhost|127\.0\.0\.1)\b/.test(s));

describe('the desktop build', () => {
  const env = VARIANTS.desktop;

  it('puts the key vault and the fetch page on origins of their own, on the shell scheme', () => {
    expect(separateOrigins(env)).toEqual({ vaultOrigin: `${DESKTOP_SCHEME}://vault.${DESKTOP_DOMAIN}`, fetchOrigin: `${DESKTOP_SCHEME}://fetch.${DESKTOP_DOMAIN}` });
  });

  it('offers model servers on this computer as the web build does: the one Local connection, none added at build time', () => {
    const local = endpointsOf(env).filter((e) => /^https?:\/\/(localhost|127\.0\.0\.1)\b/.test(e.baseUrl));
    expect(local.map((e) => [e.id, e.loopback, e.keyOptional])).toEqual([['local', true, true]]);
  });

  it('lets the app and the key vault reach the Local server at any port on this computer', () => {
    const { vaultOrigin, fetchOrigin } = separateOrigins(env);
    expect(local(directive(appCsp(env, vaultOrigin, fetchOrigin), 'connect-src'))).toEqual(LOOPBACK_ORIGINS);
    expect(local(directive(vaultCsp(env, [env.VITE_APP_ORIGIN]), 'connect-src'))).toEqual(LOOPBACK_ORIGINS);
  });

  it("lets the fetch page reach no site itself: only the shell's relay on its own origin, and Jina Reader", () => {
    expect(directive(fetchPagePolicy(env), 'connect-src')).toEqual(["'self'", 'https://r.jina.ai']);
    expect(directive(fetchPagePolicy(VARIANTS.web), 'connect-src')).toEqual(['https:']);
  });

  it('gives the web build the same reach on this computer', () => {
    expect(local(directive(appCsp(VARIANTS.web), 'connect-src'))).toEqual(LOOPBACK_ORIGINS);
  });
});
