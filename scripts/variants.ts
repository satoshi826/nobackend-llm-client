// The build values of each kind of build, in one place: every VITE_* a kind sets on top of the defaults (docs/self-hosting.md
// and docs/development.md list them). Builds, checks and scripts take a kind's values from here instead of keeping copies.
//   web     : the defaults (one origin; the key vault at /vault/, the fetch page at /fetch/)
//   desktop : desktop/ (Tauri). Each page on its own origin of the shell's scheme, and the fetch page fetching only
//             through the shell's relay (model servers on this computer are the Local connection, as on the web)
//   cli     : cli/ (nbl). The desktop's pages, on origins the CLI answers for in its browser, with no relay
import type { Env } from '../src/lib/providers/endpoints.ts';

/** The desktop shell's scheme and domain (desktop/src-tauri/src/main.rs): a page is <scheme>://<page>.<domain> */
export const DESKTOP_SCHEME = 'app';
export const DESKTOP_DOMAIN = 'nbl.localhost';
type Page = 'app' | 'vault' | 'fetch';
const desktopOrigin = (page: Page) => `${DESKTOP_SCHEME}://${page}.${DESKTOP_DOMAIN}`;
const cliOrigin = (page: Page) => `https://${page}.${DESKTOP_DOMAIN}`;

export const VARIANTS = {
  web: {},
  desktop: {
    VITE_PLATFORM: 'desktop',
    VITE_APP_ORIGIN: desktopOrigin('app'),
    VITE_VAULT_URL: `${desktopOrigin('vault')}/`,
    VITE_FETCH_URL: `${desktopOrigin('fetch')}/`,
    // desktop/src-tauri/src/relay.rs: names are checked by what they resolve to, which a browser's fetch cannot do
    VITE_FETCH_DIRECT_URL: `${desktopOrigin('fetch')}/__relay`
  },
  cli: {
    // The files are a folder reached through the same endpoints (cli/files.ts)
    VITE_PLATFORM: 'desktop',
    VITE_APP_ORIGIN: cliOrigin('app'),
    VITE_VAULT_URL: `${cliOrigin('vault')}/`,
    VITE_FETCH_URL: `${cliOrigin('fetch')}/`
  }
} satisfies Record<string, Env>;

export type Variant = keyof typeof VARIANTS;
