// Keeping the data: asking the browser to keep it (navigator.storage.persist()), and the offer to install the app,
// which is what makes browsers keep it. Everything the app stores is in this browser, and a browser may delete a
// site's data when space runs low (Safari: when the site is not opened for 7 days) unless it was asked to keep it.
//
// Chrome, Edge and Safari answer without asking the user, from how the site is used (installed, used often); Firefox
// asks the user. So the app asks once there is something to keep (a conversation, a file, a skill is saved), never on
// load, at most once a page load, and, while the browser says no, again a week later, or at once when the app runs
// installed (which those browsers count); never again after the user refused (Firefox).
//
// On the web, the data is at risk while the browser does not keep it, the files are not in a folder the user picked (where the
// data is copied too) and it is not an app on an iPhone's or iPad's Home Screen (Safari's own storage there). Until
// the user turns it off, Settings is marked then, and a note offers the ways to keep it to someone who has used the
// app a while (state of its own: components/chat/KeepNote.tsx), again 5 days after it was closed.
import { computed, effect, signal } from '@preact/signals';
import { onTableWrite } from '../lib/db/changes';
import { folderChoice } from '../lib/db/files';
import { db } from '../lib/db/schema';
import { platform } from '#platform';
import { registerDataLoader } from './lifecycle';
import { saveSettings, settings } from './settings';
import { filesVersion } from './stored';

/** Whether the browser keeps the data: null until known, or where the browser cannot tell */
export const dataKept = signal<boolean | null>(null);

/** How long the app waits before asking the browser again, or offering to install again, while the data is not kept */
export const WEEK = 7 * 24 * 60 * 60 * 1000;
let askedThisLoad = false;

/** Opened as an installed app (from the home screen or the app list; older Safari says so only on navigator) */
export const runsInstalled = () =>
  (typeof matchMedia !== 'undefined' && matchMedia('(display-mode: standalone)').matches) ||
  (typeof navigator !== 'undefined' && 'standalone' in navigator && navigator.standalone === true);

/** An iPhone or iPad (iPadOS reports a Mac with touch): Safari there deletes a site's data unasked, but a Home Screen app's */
export const appleMobile =
  typeof navigator !== 'undefined' && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

/** Whether the Files tab's files are kept in a folder the user picked (heard once the files are first listed) */
export const filesInFolder = signal(false);
folderChoice?.onAccess((a) => (filesInFolder.value = a !== 'none'));

/** Whether the data can be deleted unasked at all, so there are ways to keep it (not in the desktop app) */
export const dataMayBeDeleted = platform.dataMayBeDeleted;

/** Whether the browser may delete the data unasked (see the top of this file) */
export const dataAtRisk = computed(() => dataMayBeDeleted && !filesInFolder.value && !(appleMobile && runsInstalled()) && (dataKept.value === false || appleMobile));

/** Whether to tell the user so: the mark on Settings, the note */
export const warnDataAtRisk = computed(() => dataAtRisk.value && settings.value.dataRiskNotes);

/** How long the closed note waits before it comes back */
export const NOTE_AGAIN = 5 * 24 * 60 * 60 * 1000;

/** How many skills are stored: having made one is a sign of using the app a while */
export const skillsStored = signal(0);
const countSkills = async () => {
  skillsStored.value = await db().skills.count();
};
registerDataLoader(countSkills, { later: true });
onTableWrite((table) => {
  if (table === 'skills') void countSkills();
});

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
// The event's type where the browsers that send it say so (it is in no standard, so not in the DOM's types)
declare global {
  interface WindowEventMap {
    beforeinstallprompt: InstallPromptEvent;
  }
}
export const installPrompt = signal<InstallPromptEvent | null>(null);

/** Listens for the browser's install offer and for the app being installed; from startup, before the offer comes */
export function watchInstall() {
  addEventListener('beforeinstallprompt', (e) => {
    // The app offers it itself (components/chat/InstallNote.tsx, Settings → Privacy), not the browser's own banner
    e.preventDefault();
    installPrompt.value = e;
  });
  addEventListener('appinstalled', () => {
    installPrompt.value = null;
    void saveSettings({ keepNoteAt: Date.now() });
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
  await saveSettings({ keepNoteAt: Date.now() });
  await shown;
}
