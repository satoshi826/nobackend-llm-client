// The question a run of run_javascript asks on its card once the script ended: which of the files it wrote to save
// in the working folder. Asked every time it wrote any, until the user lets them be saved without asking; an AGENTS.md
// is asked about every time
import { signal } from '@preact/signals';
import type { ScriptOutputFile, ScriptPrinted } from '../script';
import { saveSettings, settings } from '../../../state/settings';
import { SAVE_SCRIPT_FILES } from '../tools/names';

/** Whether the user let what run_javascript writes be saved without asking */
export const savesFreely = () => settings.value.toolPermissions[SAVE_SCRIPT_FILES] === 'allow';

/** Save what run_javascript writes without asking from now on (Settings → Running code turns it back) */
export const saveFreely = () => saveSettings({ toolPermissions: { ...settings.value.toolPermissions, [SAVE_SCRIPT_FILES]: 'allow' } });

export interface SaveQuestion {
  files: ScriptOutputFile[];
  /** What the run printed, shown while the user decides */
  printed: ScriptPrinted;
  /** The paths to save, or null for none */
  answer(paths: string[] | null): void;
}

/** Questions waiting for the user, by tool call */
export const saveQuestions = signal<Record<string, SaveQuestion>>({});

/** Ask on the card of `toolCallId`; a stop (the signal) answers null */
export function askToSave(toolCallId: string, files: ScriptOutputFile[], printed: ScriptPrinted, signal: AbortSignal): Promise<string[] | null> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(null);
    const answer = (paths: string[] | null) => {
      const { [toolCallId]: _, ...rest } = saveQuestions.value;
      saveQuestions.value = rest;
      signal.removeEventListener('abort', stop);
      resolve(paths);
    };
    const stop = () => answer(null);
    signal.addEventListener('abort', stop, { once: true });
    saveQuestions.value = { ...saveQuestions.value, [toolCallId]: { files, printed, answer } };
  });
}
