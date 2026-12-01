// The build values of each kind of build, in one place: every VITE_* a kind sets on top of the defaults (the README
// lists them). Builds, checks and scripts take a kind's values from here instead of keeping copies.
//   web     : the defaults (one origin; the key vault at /vault/, the fetch page at /fetch/)
//   desktop : desktop/ (Tauri). Each page on its own origin of the shell's scheme, and the local model servers
import type { Env } from '../src/lib/providers/endpoints.ts';

/** The desktop shell's scheme and domain (desktop/src-tauri/src/main.rs): a page is <scheme>://<page>.<domain> */
export const DESKTOP_SCHEME = 'nbl';
export const DESKTOP_DOMAIN = 'nbl.localhost';
const desktopOrigin = (page: 'app' | 'vault' | 'fetch') => `${DESKTOP_SCHEME}://${page}.${DESKTOP_DOMAIN}`;

/** Model servers on this computer, at their default ports, used without a key */
const LOCAL_MODELS = [
  { id: 'ollama', label: 'Ollama', baseUrl: 'http://localhost:11434/v1', keyOptional: true },
  { id: 'lmstudio', label: 'LM Studio', baseUrl: 'http://localhost:1234/v1', keyOptional: true }
];

export const VARIANTS = {
  web: {},
  desktop: {
    VITE_PLATFORM: 'desktop',
    VITE_APP_ORIGIN: desktopOrigin('app'),
    VITE_VAULT_URL: `${desktopOrigin('vault')}/`,
    VITE_FETCH_URL: `${desktopOrigin('fetch')}/`,
    VITE_CUSTOM_PROVIDERS: JSON.stringify(LOCAL_MODELS)
  }
} satisfies Record<string, Env>;

export type Variant = keyof typeof VARIANTS;
