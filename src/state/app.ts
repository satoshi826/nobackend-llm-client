// App startup: settings, models, keys, data lock, then the stored data (conversations and features' data).
// UI code imports from the specific state module (or a feature's index.ts), not from here.
import { messageOf } from '../lib/parse';
import { effect, signal } from '@preact/signals';
import { db, onDatabaseStopped, type DatabaseStop } from '../lib/db/schema';
import { setDataKey } from '../lib/db/sealed';
import { writeHeldData } from './lifecycle';
import { loadSettings } from './settings';
import { loadFeatureSettings } from './feature-settings';
import { checkLeftoverLocalKeys, connectKeys } from './keys';
import { loadModels, refreshModelsNeedingKey } from './models';
import { keyInfos, vaultState } from './keys';
import { saveSettings, settings } from './settings';
import { loadConversations, startNewChat } from './conversations';
import { closeLayers, restoreRoute, routerReady, setHash } from './router';
import { loadFeatureData, loadLaterData } from './lifecycle';
import { dataLock, initDataLock, setBusyCheck } from './lock';
import { isStreaming } from './runs';
import { holdData, tabState } from './tab';
import { checkDataKept } from './keep-data';
import { newWorkerSettled } from './worker-update';
import { checkStoredData, noteCleared, watchStoredData } from './mirror';
import { stopFolderCopy, watchFolderCopy } from './folder-copy';
import { watchFolderBackup } from './folder-backup';


export const ready = signal(false);
/** Starting failed: the error's message (the app shows it, with a reload, instead of loading forever) */
export const startFailed = signal<string | null>(null);
/** This tab stopped using the database (another tab replaced it, or the browser deleted it) and has to be reloaded */
export const dataStopped = signal<DatabaseStop | null>(null);
onDatabaseStopped((why) => {
  dataStopped.value = why;
  if (why === 'cleared') {
    noteCleared();
    stopFolderCopy();
  }
});

/**
 * After the browser deleted the data while the app was open: what this page still holds (settings, skills, the
 * conversations' list, the shown conversation's messages) is written into a new database, then the page reloads.
 * Written plain: the data key's wrapped copy was deleted with the data
 */
export async function restoreHeldData() {
  setDataKey(null);
  await db().open();
  await writeHeldData();
  location.reload();
}

export async function init() {
  try {
    if (!(await holdData())) {
      tabState.value = 'waiting';
      return;
    }
    await start();
  } catch (e) {
    console.error('Initialization failed', e);
    startFailed.value = messageOf(e);
  }
}

/**
 * The installed app opened again while it is open, from a shortcut or its icon (the manifest's launch_handler:
 * focus-existing): this window comes to the front and goes where it was asked; with the data not loaded yet (locked),
 * once it is. The desktop app and browsers without the Launch Handler API have no launch queue
 */
function watchLaunches(loaded: () => boolean) {
  window.launchQueue?.setConsumer((launch) => {
    const hash = launch.targetURL ? new URL(launch.targetURL).hash : '';
    if (!hash) return;
    if (!loaded()) return setHash(hash);
    closeLayers();
    void restoreRoute(hash);
  });
}

async function start() {
  // The first start of a new build: its worker's cache is written before the database is opened (worker-update.ts)
  const waited = await newWorkerSettled(8000, { check: true });
  // Before anything is written: whether the database lost what it held (state/mirror.ts)
  await checkStoredData(waited);
  watchStoredData();
  watchFolderCopy();
  watchFolderBackup();
  // The vault page loads in its frame while the stored data is read (it is awaited before the first screen,
  // which depends on whether keys are set)
  const keys = connectKeys();
  // Whether the browser keeps the data: asked of it only once there is something to keep (state/keep-data.ts)
  void checkDataKept();
  await loadSettings();
  await Promise.all([loadFeatureSettings(), loadModels()]);
  void checkLeftoverLocalKeys();
  // Once a reload on a layer's place is back on the screen's
  await routerReady;
  // If conversations are encrypted, do not load them until unlocked (show the lock screen)
  let loaded = false;
  const loadData = async () => {
    if (loaded) return;
    loaded = true;
    await loadConversations();
    await loadFeatureData();
    // Read the URL first: startNewChat() clears it, and a reload should reopen the conversation that was open (what
    // was shared or a shortcut asked for while locked waits there too)
    const openHash = location.hash;
    startNewChat();
    await restoreRoute(openHash);
    void loadLaterData();
  };
  watchLaunches(() => loaded);
  await initDataLock(loadData);
  setBusyCheck(() => isStreaming.value);
  if (dataLock.value === 'none') await loadData();
  await keys;
  ready.value = true;
  // Once a key is set or unlocked, fetch the model lists that require a key
  effect(() => {
    void keyInfos.value;
    refreshModelsNeedingKey();
  });
  // Once a passphrase is set (from the prompt or from settings), stop prompting for it
  effect(() => {
    if (vaultState.value.hasPassphrase && !settings.peek().passphrasePrompted) void saveSettings({ passphrasePrompted: true });
  });
}
