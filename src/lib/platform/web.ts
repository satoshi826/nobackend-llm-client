// The web: a Service Worker caches the app for offline starts, and the page polls /version.json (state/version.ts)
import type { Platform } from './types';

export const platform: Platform = {
  startOffline() {
    if (!('serviceWorker' in navigator)) return;
    window.addEventListener('load', () => {
      // Under Trusted Types, register() needs a TrustedScriptURL. Use a dedicated policy that allows nothing but sw.js.
      const base = import.meta.env.BASE_URL;
      const sw = `${base}sw.js`;
      const tt = globalThis.trustedTypes;
      const swUrl = tt
        ? tt.createPolicy('app-sw', {
            createScriptURL: (u: string) => {
              if (u !== sw) throw new TypeError('Service Worker URL not allowed');
              return u;
            }
          }).createScriptURL(sw)
        : sw;
      navigator.serviceWorker.register(swUrl, { scope: base }).catch((e: unknown) => console.warn('Could not register the Service Worker', e));
    });
  },
  checksForUpdates: true,
  dataMayBeDeleted: true,
  notifications: true,
  pausedInBackground: true
};
