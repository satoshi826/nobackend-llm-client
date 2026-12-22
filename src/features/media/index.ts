// Making images and videos: image mode and video mode in the input box (one pattern for both), their answers, the
// generate_image tool, Settings → 画像, and what the viewer makes from an image. Importing this module registers it with
// the core through extension points; showing and deleting stored images and videos is the core's (components/media).
// The first screen gets only this registration and what the history shows (answers, tool cards); the rest is one chunk
// (lazy.ts), loaded when the browser is idle after startup or when first used.
import {
  registerAssistantExtra,
  registerComposerAddon,
  registerConnectionFeature,
  registerSettingsTab,
  registerTaskView,
  registerToolView,
  registerUserMessageExtra
} from '../../components/extensions';
import { SettingsPanelPlaceholder } from '../../components/placeholders';
import { registerMessageTransform } from '../../lib/chat/request';
import { registerDownloadTransform, registerPromptSource } from '../../state/media';
import { registerUserRequestHandler } from '../../state/tool-registry';
import { registerMessageCleaner } from '../../lib/db/message-cleaners';
import type { Conversation, MessageRecord } from '../../lib/db/schema';
import type { Part } from '../../lib/providers/types';
import { imageEntry, MediaAbove, MediaChips, mediaKeys, mediaMode } from './components/Composer';
import { ImageAnswer, ImageFooter, ReplyImages, UserMediaRequest, VideoAnswer, VideoFooter } from './components/Answer';
import { ImageToolDetail } from './components/ToolDetail';
import { registerMediaActions } from './actions';
import { cleanMediaFields } from './backup';
import { imageNote } from './image/transform';
import { AS_TAGS, GENERATE_IMAGE, imageToolOn } from './image/tool';
import { parseImageToolDetails } from './image/tool-details';
import { imageSettings } from './image/settings';
import type { ImageModelInfo } from './image/providers/common';
import { imageCount, t as ti } from './image/messages';
import { t as tv } from './video/messages';
import { IMAGE_PROVIDERS, imageProviderReady, VIDEO_PROVIDERS, VIDEO_TASK, videoProviderReady } from './state';
import { lazyPart, loadRuntime, runtime } from './lazy';
import { isOneOf } from '../../lib/parse';

// What other features read (list_models): whether generate_image is offered, how to prompt a tag model, the image and
// video models as loaded, the user's choices among the image models, and the price of one listed without it
export { AS_TAGS, imageToolOn };
export const imageChoices = async (conv: Conversation) => (await loadRuntime()).imageChoices(conv);
export const loadImagePrice = async (m: ImageModelInfo) => (await loadRuntime()).loadPrice(m);
export const loadedImageModels = async () => (await loadRuntime()).loadedImageModels();
export const loadedVideoModels = async () => (await loadRuntime()).loadedVideoModels();
export type { ImageModelInfo };
export type { VideoModelInfo } from './video/providers/types';

registerComposerAddon({
  id: 'media',
  alwaysShown: true,
  Button: MediaChips,
  Above: MediaAbove,
  onKeyDown: mediaKeys,
  mode: mediaMode,
  entry: imageEntry
});
registerAssistantExtra({ id: 'images', Component: ImageAnswer, owns: (m) => !!m.image, Footer: ImageFooter });
registerAssistantExtra({ id: 'video', Component: VideoAnswer, owns: (m) => !!m.video, Footer: VideoFooter });
// Images a chat model put in its reply (native image output; stored by state/media.ts)
registerAssistantExtra({ id: 'reply-images', Component: ReplyImages });
registerTaskView({
  kind: VIDEO_TASK,
  icon: 'video',
  label: () => tv('task.label'),
  doing: () => tv('answer.making'),
  summary: ({ video: v }) => (v ? tv('task.summary', { model: runtime.value?.videoModelOf(v.params.providerId, v.params.model)?.name ?? v.params.model, prompt: v.params.prompt }) : ''),
  stopNote: (x) => (x.video?.sent ? tv('task.stopNote') : undefined)
});
registerUserMessageExtra(UserMediaRequest);
registerToolView({
  names: [GENERATE_IMAGE],
  label: () => ti('tool.label'),
  icon: 'image',
  editableField: { key: 'prompt', label: () => ti('tool.promptField') },
  // The tool's provider loads the chunk as the request is made, so it is here by the time the call asks
  approvalNote: (p) => runtime.value?.imageToolNote(p) ?? '',
  doneStatus: (p) => imageCount(parseImageToolDetails(p.uiDetails).fileIds?.length ?? 0),
  Detail: ImageToolDetail
});
registerSettingsTab({ id: 'images', label: () => ti('settings.title'), icon: 'image', Component: lazyPart((m) => m.ImageSettings, SettingsPanelPlaceholder) });
registerConnectionFeature({ id: 'images', label: () => ti('settings.title'), icon: 'image', offeredBy: (id) => isOneOf(IMAGE_PROVIDERS, id) });
registerConnectionFeature({ id: 'video', label: () => tv('mode.button'), icon: 'video', offeredBy: (id) => isOneOf(VIDEO_PROVIDERS, id) });
registerMediaActions();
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
registerDownloadTransform(async (f, blob) => (f.kind === 'image' && f.messageId && imageSettings.value.value.downloadParameters ? (await loadRuntime()).withImageParameters(f, blob) : blob));
registerPromptSource((m) => m.image?.params.prompt || m.video?.params.prompt);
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
