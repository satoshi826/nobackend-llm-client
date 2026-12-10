// The instructions every reply is sent with, before the app's own note (tool-registry.ts systemPromptFor): the
// user's for every chat (Settings → Chat), then the AGENTS.md at the top of the conversation's working folder. Read
// when a reply starts and never copied into the conversation, so a change reaches every chat at its next reply, and
// the same text goes with every turn until the user changes it: the start of what is sent stays the same
// (docs/principles.md §5). A model's change to an AGENTS.md asks the user every time (lib/file-access.ts).
import { computed, effect, signal } from '@preact/signals';
import { atPath, ensureCatalog, folderPath } from '../lib/db/catalog';
import { readText } from '../lib/db/files';
import type { Conversation } from '../lib/db/schema';
import { baseName } from '../lib/paths';
import { AGENTS_MD, userPath } from '../lib/model-path';
import type { Instructions } from './tool-registry';
import { textSettings } from './settings';
import { conversations, currentConv } from './conversations';
import { filesVersion } from './stored';
import { laterDataLoaded } from './lifecycle';

/** How much of an AGENTS.md is sent, in characters (about 32 KB of text) */
export const AGENTS_MD_MAX = 32_000;

/** The user's instructions for every chat */
export const userInstructions = (): string => textSettings.value.value.instructions.trim();

/**
 * The AGENTS.md at the top of the conversation's working folder, as it is sent: under a heading naming it, cut at
 * AGENTS_MD_MAX characters with a line saying so. '' when there is none (this exact name), or it is empty
 */
export async function folderInstructions(conv: Conversation): Promise<string> {
  // The folder as it is now (a reply may have made it); none read before a chat has one (a new chat, or while locked)
  const { workDirId } = conversations.value.find((c) => c.id === conv.id) ?? conv;
  if (!workDirId) return '';
  await ensureCatalog();
  const dir = folderPath(workDirId);
  const f = dir ? atPath(dir + AGENTS_MD) : undefined;
  // The catalog finds a path whatever its case: only this exact name is read
  if (f?.kind !== 'text' || baseName(f.path) !== AGENTS_MD) return '';
  const text = (await readText(f.id)).trim();
  if (!text) return '';
  const head = `## ${AGENTS_MD}\nFrom ${userPath(f.path)}: the user's instructions for chats in this working folder.\n\n`;
  if (text.length <= AGENTS_MD_MAX) return head + text;
  // Not between the two halves of a character outside the BMP
  const end = /[\uD800-\uDBFF]/.test(text.charAt(AGENTS_MD_MAX - 1)) ? AGENTS_MD_MAX - 1 : AGENTS_MD_MAX;
  return `${head}${text.slice(0, end)}\n\n[${AGENTS_MD} is cut here: only its first ${end} of ${text.length} characters are sent.]`;
}

/** The instructions a reply in this conversation sends now */
export async function instructionsFor(conv: Conversation): Promise<Instructions> {
  return { user: userInstructions(), folder: await folderInstructions(conv) };
}

/** The open conversation's instructions, as its next reply would send them (the context meter counts them) */
export const currentInstructions = signal<Instructions>({ user: '', folder: '' });

const openId = computed(() => currentConv.value.id);
/**
 * The AGENTS.md at the top of the open conversation's working folder as the catalog lists it: another entry once it is
 * written, renamed or gone
 */
const agentsMdEntry = computed(() => {
  void filesVersion.value;
  const dir = folderPath(currentConv.value.workDirId);
  return dir ? atPath(dir + AGENTS_MD) : undefined;
});

// Read again when the conversation, the user's instructions or that AGENTS.md changes (not with every change of the
// conversation or of another file); a read overtaken by a later one is dropped
let reads = 0;
effect(() => {
  void openId.value;
  void agentsMdEntry.value;
  const user = userInstructions();
  const conv = currentConv.peek();
  const n = ++reads;
  void laterDataLoaded()
    .then(() => folderInstructions(conv))
    .catch(() => '')
    .then((folder) => {
      const now = currentInstructions.peek();
      if (n === reads && (now.user !== user || now.folder !== folder)) currentInstructions.value = { user, folder };
    });
});
