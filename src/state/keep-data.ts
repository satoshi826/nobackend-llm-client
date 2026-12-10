// Keeping the data: asking the browser to keep it (navigator.storage.persist()), and the offer to install the app,
// which is what makes browsers keep it. Everything the app stores is in this browser, and a browser may delete a
// site's data when space runs low (Safari: when the site is not opened for 7 days) unless it was asked to keep it.
//
// Chrome, Edge and Safari answer without asking the user, from how the site is used (installed, used often); Firefox
// asks the user. So the app asks once there is something to keep (a conversation, a file, a skill is saved), never on
// load, at most once a page load, and, while the browser says no, again a week later, or at once when the app runs
// installed (which those browsers count); never again after the user refused (Firefox).
import { effect, signal } from '@preact/signals';
import { saveSettings, settings } from './settings';
import { filesVersion } from './stored';

/** Whether the browser keeps the data: null until known, or where the browser cannot tell */
export const dataKept = signal<boolean | null>(null);

/** How long the app waits before asking the browser again, or offering to install again, while the data is not kept */
export const WEEK = 7 * 24 * 60 * 60 * 1000;
let askedThisLoad = false;

/** Opened as an installed app (from the home screen or the app list) */
const runsInstalled = () => typeof matchMedia !== 'undefined' && matchMedia('(display-mode: standalone)').matches;

/** Reads whether the browser keeps the data (asks nothing) */
export async function checkDataKept() {
  try {
    dataKept.value = (await navigator.storage?.persisted?.()) ?? null;
  } catch {
    dataKept.value = null;
  }
}

/** Asks the browser now (the button in Settings → Privacy, and keepData) */
export async function requestKeepData(): Promise<boolean> {
  askedThisLoad = true;
  let kept = false;
  try {
    kept = (await navigator.storage?.persist?.()) ?? false;
  } catch {
    /* not supported */
  }
  dataKept.value = kept;
  await saveSettings({ keepDataAskedAt: Date.now() });
  return kept;
}

/** Something worth keeping was saved, or (installed) the app was just installed: asks the browser when it is time */
export async function keepData(installed = false) {
  if (dataKept.value !== false || (askedThisLoad && !installed)) return;
  const last = settings.peek().keepDataAskedAt;
  if (!installed && !runsInstalled() && last && Date.now() - last < WEEK) return;
  if (await refused()) return;
  await requestKeepData();
}

/** The user said no to the browser's question (Firefox) */
async function refused() {
  try {
    return (await navigator.permissions.query({ name: 'persistent-storage' })).state === 'denied';
  } catch {
    return false;
  }
}

// Files written, uploaded or brought in, from wherever (filesVersion starts at 0 and only goes up on a change)
effect(() => {
  if (filesVersion.value) void keepData();
});

/** The browser's offer to install the app (Chrome, Edge, Samsung Internet), kept for the app's own Install button */
interface InstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
}
export const installPrompt = signal<InstallPromptEvent | null>(null);

/** Listens for the browser's install offer and for the app being installed; from startup, before the offer comes */
export function watchInstall() {
  addEventListener('beforeinstallprompt', (e) => {
    // The app offers it itself (components/chat/InstallNote.tsx, Settings → Privacy), not the browser's own banner
    e.preventDefault();
    installPrompt.value = e as InstallPromptEvent;
  });
  addEventListener('appinstalled', () => {
    installPrompt.value = null;
    void saveSettings({ installNoteAt: Date.now() });
    void keepData(true);
  });
}

/** Shows the browser's install dialog; the offer is then used up, whatever the user chose */
export async function installApp() {
  const e = installPrompt.value;
  if (!e) return;
  // While the press still counts as the user's: the browser shows the dialog only then
  const shown = e.prompt();
  installPrompt.value = null;
  await saveSettings({ installNoteAt: Date.now() });
  await shown;
}
