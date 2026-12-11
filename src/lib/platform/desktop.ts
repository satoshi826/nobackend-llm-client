// The desktop app (desktop/): the shell serves the app from the disk and updates it, so there is nothing to cache and
// nothing to poll
import type { Platform } from './types';

export const platform: Platform = {
  startOffline() {},
  checksForUpdates: false,
  dataMayBeDeleted: false,
  notifications: false,
  pausedInBackground: false
};
