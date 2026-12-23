// The media feature's logic: the generate_image tool, the tasks that make videos, running an image or video request
// again, and how a model is told of what was made. Importing this module registers it; what runs the work is a chunk of
// its own (lazy.ts)
import { registerMessageTransform } from '../../lib/chat/request';
import { registerMessageCleaner } from '../../lib/db/message-cleaners';
import type { Conversation, MessageRecord } from '../../lib/db/schema';
import type { Part } from '../../lib/providers/types';
import { registerUserRequestHandler } from '../../state/tool-registry';
import { cleanMediaFields } from './backup';
import type { ImageModelInfo } from './image/providers/common';
import { AS_TAGS, imageToolOn } from './image/tool';
import { imageNote } from './image/transform';
import { loadRuntime } from './lazy';
import { imageProviderReady, videoProviderReady } from './state';

// What other features read (list_models): whether generate_image is offered, how to prompt a tag model, the image and
// video models as loaded, the user's choices among the image models, and the price of one listed without it
export { AS_TAGS, imageToolOn };
export const imageChoices = async (conv: Conversation) => (await loadRuntime()).imageChoices(conv);
export const loadImagePrice = async (m: ImageModelInfo) => (await loadRuntime()).loadPrice(m);
export const loadedImageModels = async () => (await loadRuntime()).loadedImageModels();
export const loadedVideoModels = async () => (await loadRuntime()).loadedVideoModels();
export { GENERATE_IMAGE } from './image/tool';
/** What a generate_image call that waits for the user will send */
export const imageCallInWords = async (conv: Conversation, input: unknown) => (await loadRuntime()).imageCallInWords(conv, input);
export type { ImageModelInfo };
export type { VideoModelInfo } from './video/providers/types';

// Regenerating or editing a request runs its job again: an image one with a new seed (upscaling and background removal
// take no prompt, so their text is not edited), a video one as it was
registerUserRequestHandler({
  id: 'images',
  matches: (m) => !!m.imageRequest,
  run: async (convId, userMsgId) => {
    await (await loadRuntime()).runImageJob(convId, userMsgId, { seed: undefined });
  },
  ready: (m) => !!m.imageRequest && imageProviderReady(m.imageRequest.providerId),
  edit: (orig, text) => (orig.imageRequest?.op === 'generate' ? { imageRequest: { ...orig.imageRequest, prompt: text } } : undefined)
});
registerUserRequestHandler({
  id: 'video',
  matches: (m) => !!m.videoRequest,
  run: async (convId, userMsgId) => (await loadRuntime()).startVideo(convId, userMsgId),
  ready: (m) => !!m.videoRequest && videoProviderReady(m.videoRequest.providerId),
  edit: (orig, text) => (orig.videoRequest ? { videoRequest: { ...orig.videoRequest, prompt: text } } : undefined)
});
registerMessageCleaner(cleanMediaFields);
registerMessageTransform(imageNote);
// What chat models see for a video answer: a short note instead of the video (for the model only: English, like the
// tool descriptions)
registerMessageTransform((m: MessageRecord, parts: Part[]): Part[] => {
  if (m.role !== 'assistant' || !m.video) return parts;
  // A task's is the same however it ended: what was sent once stays, and how it ended is told as a notice (state/notices.ts)
  if (m.task) return [{ type: 'text', text: `[The user started video task ${m.task.n} here, in video mode: ${JSON.stringify(m.video.params.prompt.slice(0, 200))}. It runs until a notice from the app says how it ended; the user sees its progress.]` }];
  if (m.status !== 'done') return [];
  const prompt = m.video.params.prompt.slice(0, 200);
  return [{ type: 'text', text: m.parts.some((p) => p.type === 'file') ? `[Made a video: ${prompt}]` : `[The video made here was deleted: ${prompt}]` }];
});
