// What differs between the kinds of build at run time. One implementation per kind (web.ts, desktop.ts); the build
// picks it with VITE_PLATFORM (scripts/variants.ts), and vite.config.ts points `#platform` at it. The core asks these,
// never which kind of build it runs in.
export interface Platform {
  /** Lets the app start without the network (the web: a Service Worker caches the app) */
  startOffline(): void;
  /** The app learns about newer builds itself (/version.json). Otherwise something outside updates it (the desktop shell) */
  checksForUpdates: boolean;
  /** A browser may delete the app's data unasked (the web); the desktop app's data stays until the app is removed */
  dataMayBeDeleted: boolean;
  /** Web notifications reach the system (a browser); not in the desktop app, whose webviews have none to rely on */
  notifications: boolean;
  /** The OS may pause or end the app while it is not in front (a browser on a phone); the desktop app keeps running */
  pausedInBackground: boolean;
}
