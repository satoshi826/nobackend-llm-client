// The instructions every reply is sent with, before the app's own note (tool-registry.ts systemPromptFor): the
// user's for every chat (Settings → Chat). Read when a reply starts and never copied into the conversation, so a
// change reaches every chat at its next reply, and the same text goes with every turn until the user changes it: the
// start of what is sent stays the same (docs/principles.md §5).
import { computed } from '@preact/signals';
import type { Instructions } from './tool-registry';
import { textSettings } from './settings';

/** The instructions a reply sends now */
export const instructionsNow = (): Instructions => ({ user: textSettings.value.value.instructions.trim() });

/** The open conversation's instructions, as its next reply would send them (the context meter counts them) */
export const currentInstructions = computed(instructionsNow);
