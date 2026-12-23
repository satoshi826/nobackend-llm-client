import { render } from 'preact';
import './styles.css';
import { App } from './App';
import { preloadLazyComponents } from './components/lazy';
import { installSmoothScroll } from './components/smooth-scroll';
import { installTooltips } from './components/tooltip';
import { init } from './state/screen/app';
import { applyLanguage } from './state/settings';
import { showLook } from './state/screen/look';
import { watchForUpdates } from './state/version';
import { watchInstall } from './state/keep-data';
import { keepAliveWhileRunning } from './state/screen/keep-alive';
import { watchPageErrors } from './lib/error-log';
import { perfMode, startPerfCounting } from './perf/counter';
import { setDatabaseName } from './lib/db/schema';
import { platform } from '#platform';
import { SANDBOX_REFETCH } from './lib/fetcher/config';
import { refetchThrough } from './lib/sandbox/client';
import { fetchForPage } from './state/fetch-page';
// Features register themselves with the core (extension points) when imported
import './features';
// What needs the user while the app is not in front: the badge and notifications
import './state/screen/attention';
// What another app shares to the installed app opens a new chat with it (#/share)
import './components/chat/shared';

// Perf mode (scripts/perf, or `?perf`): count rendering work, and keep the generated data in a database of its own
if (perfMode) {
  setDatabaseName('nobackend-llm-client-perf');
  startPerfCounting();
}

// A GET that a page or code in the sandbox made and its site refused is fetched again through the fetch page, in a
// build with a relay
if (SANDBOX_REFETCH) refetchThrough(fetchForPage);
// The browser's offer to install the app comes early: the app keeps it for its own Install button
watchInstall();
// Uncaught errors are kept in memory for the diagnostics text (Settings → 情報)
watchPageErrors(window);
// The first screen is drawn once its language's text has loaded: the browser's language until the settings are read
void applyLanguage().finally(() => {
  const root = document.getElementById('app');
  if (!root) throw new Error('index.html has no #app to draw the app in');
  showLook();
  render(<App />, root);
});
// Nothing moves as the page opens: what fades in when the user switches something (styles.css .swap-in) waits for
// their first press or key
const touched = () => document.documentElement.setAttribute('data-touched', '');
addEventListener('pointerdown', touched, { once: true, capture: true });
addEventListener('keydown', touched, { once: true, capture: true });
// The wheel eases scrolling areas instead of jumping (components/smooth-scroll.ts)
installSmoothScroll();
// The app's own tooltips: names of icon buttons, full texts of cut-off ones (components/tooltip.ts)
installTooltips();
// The tools a measurement drives (seeding data, a simulated answer), as window.__perf
// Written out (not PERF_BUILD) so a release build drops the import, and the perf tools with it
if ((import.meta.env.DEV || import.meta.env.VITE_PERF === '1') && perfMode) void import('./perf').then((m) => m.exposePerfTools());
// Screens split into their own chunks are fetched in the background once the browser is idle
preloadLazyComponents();
void init();

// Learn about newer builds (told in the sidebar and Settings → 情報; applied on reload)
watchForUpdates();
// While an answer runs, near-silent audio keeps a phone's browser from pausing the app, when the user turned it on
keepAliveWhileRunning();

// Offline starts (the web: a Service Worker, which caches only the app itself), only in production builds, and not in
// perf mode: each run starts from a clean browser and caches nothing
if (import.meta.env.PROD && !perfMode) platform.startOffline();
