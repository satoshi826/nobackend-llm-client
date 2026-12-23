// What the screen does with a stored image or video (state/media.ts): downloading it, the prompt it was made from, and
// the chat work on it runs in
import type { FileEntry } from '../../lib/db/catalog';
import { getFile, readBytes } from '../../lib/db/files';
import type { MessageRecord } from '../../lib/db/schema';
import { baseName } from '../../lib/paths';
import { conversations } from '../conversations';
import type { MediaItem } from '../media';
import { currentId, messages, openConversation, startNewChat } from './open';

/** What a feature adds to the copy of a stored file the user downloads (an image's prompt and settings); the stored file stays as it is */
export type DownloadTransform = (file: FileEntry, blob: Blob) => Promise<Blob>;
const downloadTransforms: DownloadTransform[] = [];
export const registerDownloadTransform = (t: DownloadTransform) => {
  if (!downloadTransforms.includes(t)) downloadTransforms.push(t);
};

/** Download a stored file's bytes, as every feature's transform leaves them, under its name */
export async function downloadStored(id: string) {
  const file = await getFile(id);
  let blob = file && (await readBytes(id));
  if (!file || !blob) return;
  for (const t of downloadTransforms) blob = await t(file, blob);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = baseName(file.path);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The prompt a feature's answer was made from (an image or video answer's); undefined: none of that feature's */
export type PromptSource = (m: MessageRecord) => string | undefined;
const promptSources: PromptSource[] = [];
export const registerPromptSource = (s: PromptSource) => {
  if (!promptSources.includes(s)) promptSources.push(s);
};

/** The prompt an item was made from ('' when it was not made from one here) */
export function promptOf(item: MediaItem): string {
  const m = messages.value.find((x) => x.id === item.messageId);
  return (m && promptSources.map((s) => s(m)).find((p) => !!p)) || '';
}

/** The conversation an item was made in, while it exists */
function chatOf(item: MediaItem): string | undefined {
  const id = item.conversationId;
  return id && (currentId.value === id || conversations.value.some((c) => c.id === id)) ? id : undefined;
}

/** Go where work on an item runs: its chat (saved items outlive theirs, and brought-in ones have none: a new chat then) */
export async function openChatOf(item: MediaItem) {
  const chat = chatOf(item);
  if (chat && currentId.value === chat) return;
  if (chat) await openConversation(chat);
  else startNewChat();
}
