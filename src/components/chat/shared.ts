// What another app shared to the installed app opens a new chat with it in the input box: its text, and its files
// attached as the user's own uploads (marked as from outside, as uploads are). Nothing is sent: the user sends it
import { takeShared } from '../../lib/shared';
import { currentConv, startNewChat } from '../../state/screen/open';
import { changeDraft } from '../../state/drafts';
import { registerRoute } from '../../state/screen/router';
import { leaveComposerMode, visibleComposerAddons } from '../extensions';

registerRoute({
  pattern: /^#\/share$/,
  open: async () => {
    const shared = await takeShared();
    startNewChat();
    if (!shared) return;
    const conv = currentConv.peek();
    // Image and video prompts take no files or text from elsewhere: back to chat, where they are attached
    await leaveComposerMode(conv);
    const { text, files } = shared;
    if (text) changeDraft(conv.id, (d) => ({ ...d, text: d.text ? `${d.text}\n\n${text}` : text }));
    if (files.length) visibleComposerAddons(conv).find((a) => a.onFiles)?.onFiles?.(files, conv);
  }
});
