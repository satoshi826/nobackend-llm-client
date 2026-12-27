// App startup: settings, models, keys, then the stored data (conversations and features' data).
// UI code imports from the specific state module (or a feature's index.ts), not from here.
import { inTime } from '../../lib/in-time';
import { messageOf } from '../../lib/parse';
import { effect, signal } from '@preact/signals';
import { placeDatabase } from '../../lib/db/place';
import { databaseName, db, onDatabaseStopped, type DatabaseStop } from '../../lib/db/schema';
import { writeHeldData } from '../lifecycle';
import { loadSettings } from '../settings';
import { loadFeatureSettings } from '../feature-settings';
import { checkLeftoverLocalKeys, connectKeys } from '../keys';
import { loadModels, refreshModelsNeedingKey } from '../models';
import { keyInfos } from '../keys';
import { loadConversations } from '../conversations';
import { followInAddress, startNewChat } from './open';
import { closeLayers, restoreRoute, routerReady } from './router';
import { loadFeatureData, loadLaterData } from '../lifecycle';
import { holdData, tabState } from '../tab';
import { stopAll } from '../runs';
import { dropTasks } from '../tasks';
import { checkDataKept } from '../keep-data';
import { newWorkerSettled } from '../worker-update';
import { checkStoredData, noteCleared, surveyStart, watchStoredData } from '../mirror';
import { stopFolderCopy, watchFolderCopy } from '../folder-copy';
import { watchFolderBackup } from '../folder-backup';


export const ready = signal(false);
/** Starting failed: the error's message (the app shows it, with a reload, instead of loading forever) */
export const startFailed = signal<string | null>(null);
/** Why the start takes long: the app is updated (worker-update.ts), the data is moved (lib/db/place.ts), or most likely another tab keeps it from being opened, as a frozen one does while the database is upgraded or deleted */
export const startSlow = signal<'updating' | 'moving' | 'held' | null>(null);
/** How long a step may take before the page says so */
const SLOW_MS = 5000;
let slow: ReturnType<typeof setTimeout> | undefined;
/** A step of the start begins: what is said when it takes long */
function step(why: 'updating' | 'moving' | 'held' | null) {
  clearTimeout(slow);
  startSlow.value = null;
  if (why) slow = setTimeout(() => (startSlow.value = why), SLOW_MS);
}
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
 * conversations' list, the shown conversation's messages) is written into a new database, then the page reloads
 */
export async function restoreHeldData() {
  // Its bucket went with the data
  await placeDatabase(databaseName());
  await db().open();
  await writeHeldData();
  location.reload();
}

export async function init() {
  // First of all: what the browser kept, before anything here makes it anew
  const survey = surveyStart();
  // Any step may wait for the data, but those that say otherwise
  step('held');
  try {
    if (!(await holdData(() => (stopAll(), dropTasks())))) {
      tabState.value = 'waiting';
      return;
    }
    await start(await survey);
  } catch (e) {
    console.error('Initialization failed', e);
    startFailed.value = messageOf(e);
  } finally {
    step(null);
  }
}

/**
 * The installed app opened again while it is open, from a shortcut or its icon (the manifest's launch_handler:
 * focus-existing): this window comes to the front and goes where it was asked. The desktop app and browsers without
 * the Launch Handler API have no launch queue
 */
function watchLaunches() {
  window.launchQueue?.setConsumer((launch) => {
    const hash = launch.targetURL ? new URL(launch.targetURL).hash : '';
    if (!hash) return;
    closeLayers();
    void restoreRoute(hash);
  });
}

/** The longest the first screen waits to know which keys there are */
const KEYS_MS = 3000;

async function start(survey: Awaited<ReturnType<typeof surveyStart>>) {
  // The first start of a new build: its worker's cache is written before the database is opened (worker-update.ts)
  step('updating');
  const waited = await newWorkerSettled(8000, { check: true });
  step('held');
  const placed = await placeDatabase(databaseName(), { onMove: () => step('moving'), mine: () => tabState.peek() === 'active' });
  step('held');
  // Another tab took the data over during a long move
  if (tabState.peek() !== 'active') return;
  // Before anything is written: whether the database lost what it held (state/mirror.ts)
  await checkStoredData(survey, placed, waited);
  watchStoredData();
  watchFolderCopy();
  watchFolderBackup();
  // The vault page loads in its frame while the stored data is read (it is awaited before the first screen,
  // which depends on whether keys are set, for a while)
  const keys = connectKeys();
  // Whether the browser keeps the data: asked of it only once there is something to keep (state/keep-data.ts)
  void checkDataKept();
  await loadSettings();
  await Promise.all([loadFeatureSettings(), loadModels()]);
  void checkLeftoverLocalKeys();
  // Once a reload on a layer's place is back on the screen's
  await routerReady;
  watchLaunches();
  await loadConversations();
  await loadFeatureData();
  // Read the address first: it follows the new chat, shown until what was open before the reload is
  const openHash = location.hash;
  // Made again with the settings and models read
  startNewChat();
  followInAddress();
  await restoreRoute(openHash);
  void loadLaterData();
  // A vault that takes long does not hold the app up: what needs a key follows it (components/KeyPanel.tsx KeysNotRead)
  await inTime(keys, KEYS_MS).catch(() => undefined);
  ready.value = true;
  // Once a key is set, fetch the model lists that require a key
  effect(() => {
    void keyInfos.value;
    refreshModelsNeedingKey();
  });
}
